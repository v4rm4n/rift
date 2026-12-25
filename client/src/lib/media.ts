import { type Crop, assetAt, assetSrc } from '../../../shared/body.ts'
import { PICTURE_MAX, sayBytes, type Obj } from '../../../shared/model.ts'
import { decode } from '../engine/images.ts'
import type { Scene } from '../engine/scene.ts'
import { ApiError, api } from './api.ts'
import { say, working } from './notes.ts'
import { Store } from './store.ts'

/** Pictures, GIFs and videos: getting them in, and looking at them. */

export const MEDIA = 'image/*,video/mp4,video/webm,video/quicktime,.m4v,.mov'
export const isMedia = (f: File) => /^(image|video)\//.test(f.type) || /\.(mov|m4v|mp4|webm)$/i.test(f.name)

// ── In ───────────────────────────────────────────────────────────────────────

/** `picture` is the upload to show; for a video that is a still of it, and `film` is the video itself. */
export type Upload = { picture: string; film: string | null; w: number; h: number; name: string }

/** Bring files into a module one after the other. What doesn't work out is said and left out. */
export async function upload(module: string, files: File[]): Promise<Upload[]> {
  const done: Upload[] = []
  for (const f of files) {
    const name = f.name.replace(/\.\w+$/, '')
    try {
      done.push({ name, ...(f.type.startsWith('image/') ? await uploadPicture(module, f) : await uploadFilm(module, f)) })
    } catch (e) {
      if (!(e instanceof Stopped)) say(files.length > 1 ? `“${f.name}”: ${(e as Error).message}` : (e as Error).message, { bad: true })
    }
  }
  return done
}
class Stopped extends Error {}

async function uploadPicture(module: string, f: File): Promise<Omit<Upload, 'name'>> {
  const el = await decode(f).catch(() => null)
  if (!el) throw new Error(/hei[cf]/i.test(f.type + f.name) ? 'This browser can’t read HEIC photos. Save it as a JPEG first.' : `“${f.name}” couldn’t be read as a picture.`)
  const size = { w: el.naturalWidth || 300, h: el.naturalHeight || 200 }
  let file: Blob = f
  // Most are far below the limit, so it is only asked for when a picture might not be.
  if (f.size > 1_000_000) {
    const most = Math.min(PICTURE_MAX, (await api.get<{ picture: number | null }>(`/modules/${module}/room`)).picture ?? PICTURE_MAX)
    if (f.size > most) {
      if (/gif|svg/.test(f.type)) throw new Error(`${f.type.includes('gif') ? 'GIFs' : 'Pictures'} can be up to ${sayBytes(most)} here, and this one has ${sayBytes(f.size)}.${f.type.includes('gif') ? ' As a video it would be much smaller.' : ''}`)
      file = await shrink(el, most)
      say(`“${f.name}” had ${sayBytes(f.size)}, so it was made smaller to fit the ${sayBytes(most)} limit.`)
    }
  }
  const { id } = await api.post(`/modules/${module}/assets`, file)
  URL.revokeObjectURL(el.src)
  return { picture: id, film: null, ...size }
}
/** Smaller in steps, until it fits. */
async function shrink(el: HTMLImageElement, most: number): Promise<Blob> {
  for (const [side, quality] of [[4096, 0.9], [2560, 0.85], [1920, 0.8], [1280, 0.75], [800, 0.7]]) {
    const b = await still(el, el.naturalWidth, el.naturalHeight, side, quality)
    if (b.size <= most) return b
  }
  throw new Error('This picture is too large.')
}
/** WebP, or JPEG where the browser can’t write that. */
async function still(from: CanvasImageSource, w: number, h: number, side: number, quality: number): Promise<Blob> {
  const k = Math.min(1, side / Math.max(w, h))
  const c = document.createElement('canvas')
  c.width = Math.max(1, Math.round(w * k))
  c.height = Math.max(1, Math.round(h * k))
  c.getContext('2d')!.drawImage(from, 0, 0, c.width, c.height)
  const as = (type: string) => new Promise<Blob | null>((r) => c.toBlob(r, type, quality))
  const b = await as('image/webp')
  return b?.type === 'image/webp' ? b : (await as('image/jpeg'))!
}

async function uploadFilm(module: string, f: File): Promise<Omit<Upload, 'name'>> {
  await api.get(`/modules/${module}/room?film=${f.size}`)
  const { poster, w, h } = await peek(f)
  const { id: picture } = await api.post(`/modules/${module}/assets`, poster)
  const job = working(`Uploading “${f.name}”`)
  try {
    const type = /webm/i.test(f.type + f.name) ? 'video/webm' : 'video/mp4'
    const film = await new Promise<string>((done, fail) => {
      const x = new XMLHttpRequest()
      x.open('POST', `/api/modules/${module}/films`)
      x.setRequestHeader('content-type', type)
      x.responseType = 'json'
      x.upload.onprogress = (e) => { if (e.lengthComputable) job.at(e.loaded / e.total) }
      x.onload = () => (x.status === 200 ? done(x.response.id) : fail(new ApiError(x.status, x.response?.error ?? (x.status === 413 ? 'Something between you and Rift doesn’t let files this large through.' : 'The upload didn’t work. Try again.'))))
      x.onerror = () => fail(new ApiError(0, 'The upload was cut off. Check your connection and try again.'))
      x.onabort = () => fail(new Stopped())
      job.stop(() => x.abort())
      x.send(f)
    })
    return { picture, film, w, h }
  } finally { job.done() }
}

/** Open a video before it is uploaded: whether it plays here, how large it is, and a still from near its start. */
async function peek(f: File): Promise<{ poster: Blob; w: number; h: number }> {
  const v = document.createElement('video')
  v.muted = true
  v.playsInline = true
  v.preload = 'auto'
  const heard = (what: string) => new Promise<void>((done, fail) => {
    const no = () => fail(new Error(`This browser can’t play “${f.name}”, so others might not either. MP4 with H.264 works everywhere.`))
    v.addEventListener(what, () => done(), { once: true })
    v.addEventListener('error', no, { once: true })
    setTimeout(no, 20_000)
  })
  const url = URL.createObjectURL(f)
  try {
    const open = heard('loadeddata')
    v.src = url
    await open
    const [w, h] = [v.videoWidth, v.videoHeight]
    if (!w || !h) throw new Error(`“${f.name}” has no picture that this browser can show. MP4 with H.264 works everywhere.`)
    // The very first frame is often black.
    const moved = heard('seeked')
    v.currentTime = Number.isFinite(v.duration) ? Math.min(1, v.duration * 0.1) : 0.1
    await moved
    return { poster: await still(v, w, h, 1280, 0.8), w, h }
  } finally {
    v.removeAttribute('src')
    v.load()
    URL.revokeObjectURL(url)
  }
}

// ── The viewer ───────────────────────────────────────────────────────────────

/** One thing to look at. `cut` stores another part of the picture to show, where one may. */
export type Shown = { key: string; src: string; film: boolean; poster?: string; name: string; crop: Crop | null; cut?: (crop: Crop | null) => void }
export const viewer = new Store({ list: null as Shown[] | null, at: 0, cutting: false })
export const view = (list: Shown[], key: string, cutting = false) => viewer.set({ list, at: Math.max(0, list.findIndex((s) => s.key === key)), cutting })

/** What an object shows, and everything like it on the same canvas, in reading order. */
export function viewObject(scene: Scene, o: Obj, canEdit: boolean, cutting = false) {
  const all = scene.all().filter((x) => x.type === 'image' && scene.presence(x) > 0).sort((a, b) => (Math.abs(a.y - b.y) > Math.min(a.h, b.h) / 2 ? a.y - b.y : a.x - b.x))
  view(all.map((x): Shown => ({
    key: x.id, src: assetSrc(x.film ?? x.asset!), film: !!x.film, poster: assetSrc(x.asset!), name: x.text, crop: x.crop,
    ...(canEdit && !x.film && !scene.locked(x) && { cut: (crop) => { const now = scene.get(x.id); if (now) scene.patch({ [x.id]: { crop, ...boxFor(now, crop) } }) } }),
  })), o.id, cutting)
}
/** Where an object goes when it shows another part of its picture, so that what stays visible stays in place. */
export function boxFor(o: Pick<Obj, 'x' | 'y' | 'w' | 'h' | 'angle' | 'crop'>, to: Crop | null) {
  const [ax, ay, aw, ah] = o.crop ?? [0, 0, 1, 1]
  const [bx, by, bw, bh] = to ?? [0, 0, 1, 1]
  const [W, H] = [o.w / aw, o.h / ah]
  const [w, h] = [W * bw, H * bh]
  // From the middle of the old part to that of the new one, turned like the object.
  const [dx, dy] = [(bx + bw / 2 - ax - aw / 2) * W, (by + bh / 2 - ay - ah / 2) * H]
  const [cos, sin] = [Math.cos(o.angle), Math.sin(o.angle)]
  return { x: o.x + o.w / 2 + dx * cos - dy * sin - w / 2, y: o.y + o.h / 2 + dx * sin + dy * cos - h / 2, w, h }
}

/** A part of a picture after one of its handles went to `p`. `ratio` is width by height, both as parts of the whole, and 0 when free. */
export function pullCrop(from: Crop, [hx, hy]: [number, number], p: { x: number; y: number }, ratio: number, least: { w: number; h: number }): Crop {
  const [x, y, w, h] = from
  const keep = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v))
  // The other side stays where it is; without a side to hold, the middle does.
  const room = { w: hx < 0 ? x + w : hx > 0 ? 1 - x : 2 * Math.min(x + w / 2, 1 - x - w / 2), h: hy < 0 ? y + h : hy > 0 ? 1 - y : 2 * Math.min(y + h / 2, 1 - y - h / 2) }
  let nw = hx ? keep(hx < 0 ? x + w - p.x : p.x - x, least.w, room.w) : w
  let nh = hy ? keep(hy < 0 ? y + h - p.y : p.y - y, least.h, room.h) : h
  if (ratio) {
    nw = hx && hy ? Math.max(nw, nh * ratio) : hx ? nw : nh * ratio
    nw = keep(nw, Math.max(least.w, least.h * ratio), Math.min(room.w, room.h * ratio))
    nh = nw / ratio
  }
  return [hx < 0 ? x + w - nw : hx > 0 ? x : x + (w - nw) / 2, hy < 0 ? y + h - nh : hy > 0 ? y : y + (h - nh) / 2, nw, nh]
}

const ENDING: Record<string, string> = { 'image/jpeg': 'jpg', 'image/svg+xml': 'svg' }
/** What an upload is, without fetching it. */
export async function about(src: string): Promise<{ type: string; size: number } | null> {
  const r = await fetch(src, { method: 'HEAD' }).catch(() => null)
  return r?.ok ? { type: r.headers.get('content-type') ?? '', size: Number(r.headers.get('content-length')) } : null
}
export async function save(it: Shown) {
  if (!assetAt(it.src)) return void open(it.src, '_blank', 'noreferrer')
  const type = (await about(it.src))?.type ?? ''
  const a = document.createElement('a')
  a.href = it.src
  a.download = `${(it.name || (it.film ? 'Video' : 'Picture')).slice(0, 80).replace(/[\\/:*?"<>|\n]+/g, '-')}.${ENDING[type] ?? type.split('/')[1] ?? ''}`
  a.click()
}

// ── Playing ──────────────────────────────────────────────────────────────────

/** The video that plays in its place on the canvas. */
export const playing = new Store({ module: '', object: '' })
/** Where each video was left, so that it goes on from there in the viewer or after a break. */
export const places = new Map<string, number>()

export type Taste = { volume: number; muted: boolean; speed: number }
const KEPT = 'rift.player'
export const taste = (): Taste => {
  try { return { volume: 1, muted: false, speed: 1, ...JSON.parse(localStorage.getItem(KEPT) ?? '{}') } } catch { return { volume: 1, muted: false, speed: 1 } }
}
export const keepTaste = (t: Partial<Taste>) => { try { localStorage.setItem(KEPT, JSON.stringify({ ...taste(), ...t })) } catch { /* Private windows may refuse. */ } }
