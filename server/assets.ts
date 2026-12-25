import { statfs } from 'node:fs/promises'
import { Readable } from 'node:stream'
import type { FastifyInstance } from 'fastify'
import { PICTURE_MAX, VIDEO_MAX, newId, sayBytes } from '../shared/model.ts'
import { need } from './access.ts'
import type { Who } from './auth.ts'
import { row, rows, type Sql } from './db.ts'
import { body, refuse } from './http.ts'
import { mostAt, roomFor } from './limits.ts'

/** Videos are stored in pieces of this size, all but the last. */
const PART = 1024 * 1024
/** The database needs room to work in, so uploads stop before the disk is full. */
const SPARE = 2e9

/** Decide the type from the bytes themselves, never from what the sender claims. */
export function sniff(b: Buffer): string | null {
  const h = b.subarray(0, 12).toString('latin1')
  if (h.startsWith('\x89PNG')) return 'image/png'
  if (h.startsWith('\xff\xd8\xff')) return 'image/jpeg'
  if (h.startsWith('GIF8')) return 'image/gif'
  if (h.startsWith('RIFF') && h.slice(8) === 'WEBP') return 'image/webp'
  if (h.slice(4, 8) === 'ftyp') {
    if (h.slice(8) === 'avif') return 'image/avif'
    // The same box holds photos (HEIC) and sound. QuickTime files are close enough to MP4 for browsers to play them as such.
    return /^(avis|he[iv][cxms]|mif1|msf1|M4[AB] |crx )/.test(h.slice(8)) ? null : 'video/mp4'
  }
  if (h.startsWith('\x1a\x45\xdf\xa3')) return b.subarray(0, 80).includes('webm') ? 'video/webm' : null
  if (/^\s*(<\?xml[^>]*>\s*)?(<!--[\s\S]*?-->\s*)*(<!DOCTYPE svg[^>]*>\s*)?<svg[\s>]/i.test(b.subarray(0, 4096).toString())) return 'image/svg+xml'
  return null
}
export const isFilm = (mime: string | null) => !!mime?.startsWith('video/')

/** Refuse uploads while the disk is nearly full. A full disk would stop the database, and Rift with it. */
async function diskRoom(size: number) {
  const s = await statfs('.').catch(() => null)
  if (s && s.bavail * s.bsize < size + SPARE) refuse(507, 'Rift’s disk is nearly full, so nothing can be uploaded right now. Please tell an admin.')
}

/** Cut what arrives into pieces of the same size. */
async function* pieces(from: AsyncIterable<Buffer>): AsyncGenerator<Buffer> {
  let some: Buffer[] = []
  let n = 0
  for await (let b of from) {
    while (n + b.length >= PART) {
      yield Buffer.concat([...some, b.subarray(0, PART - n)])
      b = b.subarray(PART - n)
      some = []
      n = 0
    }
    if (b.length) { some.push(b); n += b.length }
  }
  if (n) yield Buffer.concat(some)
}

/** Store a video as it comes in. `moduleId` may show it from then on. */
async function saveFilm(from: AsyncIterable<Buffer>, moduleId: string | null, size: number): Promise<string> {
  const id = newId(24)
  let n = 0
  let got = 0
  try {
    for await (const data of pieces(from)) {
      if (!n) {
        const mime = sniff(data)
        if (!isFilm(mime)) refuse(415, 'Rift can place MP4, WebM and MOV videos.')
        await rows('INSERT INTO asset(id, mime, size) VALUES ($1, $2, 0)', [id, mime])
        if (moduleId) await rows('INSERT INTO asset_use(asset_id, module_id) VALUES ($1, $2)', [id, moduleId])
      }
      await rows('INSERT INTO asset_part VALUES ($1, $2, $3)', [id, n++, data])
      got += data.length
    }
    if (!got || got !== size) refuse(400, 'The upload was cut short. Try again.')
    await rows('UPDATE asset SET size = $2 WHERE id = $1', [id, got])
    return id
  } catch (e) {
    await rows('DELETE FROM asset WHERE id = $1', [id]).catch(() => {})
    throw e
  }
}

/** Store a picture, or a video that is in memory anyway, as when it comes out of a .rift file. */
export async function saveAsset(data: Buffer, films = false): Promise<string> {
  const mime = sniff(data)
  if (films && isFilm(mime)) {
    await diskRoom(data.length)
    return saveFilm(Readable.from([data]), null, data.length)
  }
  if (!mime || isFilm(mime)) return refuse(415, 'Rift can place PNG, JPEG, GIF, WebP, AVIF and SVG pictures, and MP4, WebM and MOV videos.')
  if (data.length > PICTURE_MAX) refuse(413, `Pictures can be up to ${sayBytes(PICTURE_MAX)}.`)
  await diskRoom(data.length)
  const id = newId(24)
  await rows('INSERT INTO asset(id, mime, size, data) VALUES ($1, $2, $3, $4)', [id, mime, data.length, data])
  return id
}

type Asset = { mime: string; size: number; data: Buffer | null }
/** All of an asset at once. Look at its size first. */
export const wholeAsset = async (id: string, a: Asset): Promise<Buffer> =>
  a.data ?? Buffer.concat((await rows<{ data: Buffer }>('SELECT data FROM asset_part WHERE asset_id = $1 ORDER BY n', [id])).map((p) => p.data))

/** The bytes from `start` up to and including `end`, a piece at a time and no faster than they are taken. */
async function* stretch(id: string, start: number, end: number): AsyncGenerator<Buffer> {
  for (let at = start; at <= end;) {
    const n = Math.floor(at / PART)
    const skip = at - n * PART
    const p = await row<{ data: Buffer }>('SELECT substring(data FROM $3 FOR $4) AS data FROM asset_part WHERE asset_id = $1 AND n = $2', [id, n, skip + 1, Math.min(PART - skip, end - at + 1)])
    if (!p?.data.length) return
    yield p.data
    at += p.data.length
  }
}

/** The part of something of this size that a Range header asks for: null when it doesn't, false when there is no such part. */
export function rangeOf(header: string | undefined, size: number): { start: number; end: number } | null | false {
  const m = /^bytes=(\d*)-(\d*)$/.exec(header ?? '')
  if (!m || (!m[1] && !m[2])) return null
  const start = m[1] ? +m[1] : Math.max(0, size - +m[2])
  const end = m[1] && m[2] ? Math.min(+m[2], size - 1) : size - 1
  return start <= end && start < size ? { start, end } : false
}

const canSee = async (who: Who, assetId: string) => {
  for (const u of await rows('SELECT module_id FROM asset_use WHERE asset_id = $1', [assetId])) {
    if (await need(who.id, u.module_id, 1).then(() => true, () => false)) return true
  }
  return false
}

/** Let another module use uploads this person can already see. */
export async function linkAssets(who: Who, ids: string[], moduleId: string, on?: Sql) {
  for (const id of new Set(ids.slice(0, 5000))) {
    if (await canSee(who, id)) await rows('INSERT INTO asset_use(asset_id, module_id) VALUES ($1, $2) ON CONFLICT (asset_id, module_id) DO UPDATE SET idle_since = NULL', [id, moduleId], on)
  }
}

async function filmRoom(who: Who, moduleId: string, size: number) {
  if (size > VIDEO_MAX) refuse(413, `Videos can be up to ${sayBytes(VIDEO_MAX)}.`)
  await roomFor(who, moduleId, { bytes: size, video: size })
  await diskRoom(size)
}

export function assetRoutes(app: FastifyInstance) {
  app.addContentTypeParser(/^(image\/|application\/octet-stream)/, { parseAs: 'buffer', bodyLimit: PICTURE_MAX }, (_req, body, done) => done(null, body))
  // Videos are passed on as they arrive.
  app.addContentTypeParser(/^video\//, (_req, payload, done) => done(null, payload))

  /** What fits into a module. Asked with the size of a video, so that nobody waits for an upload that is then refused. */
  app.get<{ Params: { id: string }; Querystring: { film?: string } }>('/api/modules/:id/room', async (req) => {
    await need(req.who.id, req.params.id, 2, 'canEdit')
    const film = Number(req.query.film)
    if (film > 0) await filmRoom(req.who, req.params.id, film)
    return mostAt(req.params.id)
  })

  app.post<{ Params: { id: string } }>('/api/modules/:id/assets', { bodyLimit: PICTURE_MAX }, async (req) => {
    await need(req.who.id, req.params.id, 2, 'canEdit')
    if (!Buffer.isBuffer(req.body)) refuse(415, 'Send the picture itself.')
    const { length } = req.body as Buffer
    await roomFor(req.who, req.params.id, { bytes: length, picture: length })
    const id = await saveAsset(req.body as Buffer)
    await rows('INSERT INTO asset_use(asset_id, module_id) VALUES ($1, $2)', [id, req.params.id])
    return { id }
  })

  app.post<{ Params: { id: string } }>('/api/modules/:id/films', { bodyLimit: VIDEO_MAX }, async (req) => {
    await need(req.who.id, req.params.id, 2, 'canEdit')
    const size = Number(req.headers['content-length'])
    if (!(req.body instanceof Readable)) refuse(415, 'Send the video itself.')
    if (!(size > 0)) refuse(411, 'Say how large the video is.')
    await filmRoom(req.who, req.params.id, size)
    return { id: await saveFilm(req.body as Readable, req.params.id, size) }
  })

  app.post<{ Params: { id: string }; Body: any }>('/api/modules/:id/assets/link', async (req) => {
    await need(req.who.id, req.params.id, 2, 'canEdit')
    const ids = Array.isArray(body(req).assets) ? body(req).assets.filter((x: unknown) => typeof x === 'string') : []
    await linkAssets(req.who, ids, req.params.id)
    return {}
  })

  app.get<{ Params: { id: string } }>('/api/assets/:id', async (req, reply) => {
    const { id } = req.params
    const a = (await canSee(req.who, id)) && (await row<Asset>('SELECT mime, size, data FROM asset WHERE id = $1 AND size > 0', [id]))
    if (!a) return refuse(404, 'No such upload.')
    reply
      .header('content-type', a.mime)
      .header('cache-control', 'private, max-age=31536000, immutable')
      .header('x-content-type-options', 'nosniff')
      // An SVG opened on its own must not run scripts on Rift's address.
      .header('content-security-policy', "default-src 'none'; style-src 'unsafe-inline'; media-src 'self'; sandbox")
    if (a.data) return reply.send(a.data)
    // Players jump around in a video by asking for parts of it.
    const part = rangeOf(req.headers.range, a.size)
    reply.header('accept-ranges', 'bytes')
    if (part === false) return reply.code(416).header('content-range', `bytes */${a.size}`).send()
    const { start, end } = part ?? { start: 0, end: a.size - 1 }
    if (part) reply.code(206).header('content-range', `bytes ${start}-${end}/${a.size}`)
    reply.header('content-length', end - start + 1)
    return reply.send(Readable.from(req.method === 'HEAD' ? [] : stretch(id, start, end), { objectMode: false, highWaterMark: PART }))
  })
}
