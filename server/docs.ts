import type { IncomingMessage } from 'node:http'
import type { Duplex } from 'node:stream'
import { Hocuspocus } from '@hocuspocus/server'
import { WebSocketServer } from 'ws'
import * as Y from 'yjs'
import { clean, cleanGroup, type Feed, type Group, type Obj, type Whereabouts } from '../shared/model.ts'
import { fromY, toY } from '../shared/live.ts'
import { unshape } from '../shared/shapes.ts'
import { access, type Standing } from './access.ts'
import { identify, mustRenew, type Who } from './auth.ts'
import { row, rows } from './db.ts'
import { sameOrigin, toHeaders } from './http.ts'
import { log, metrics } from './metrics.ts'

/**
 * Live documents. Each module is one Yjs document named by its id. Each person
 * also holds an empty read-only `feed:<id>` document that the server uses to
 * tell them when their tree or a module preview changed.
 */

type Ctx = { who: Who }
export type Content = { objects: Obj[]; groups: Group[]; background: string }

export function contentOf(doc: Y.Doc): Content {
  const objects: Obj[] = []
  for (const [id, m] of doc.getMap<Y.Map<unknown>>('objects')) {
    if (!(m instanceof Y.Map)) continue
    const o = clean(fromY(m, id))
    if (o) objects.push(o)
  }
  objects.sort((a, b) => (a.z < b.z ? -1 : a.z > b.z ? 1 : a.id < b.id ? -1 : 1))
  const groups = [...doc.getMap('groups').values()].map(cleanGroup).filter((g): g is Group => !!g)
  const bg = doc.getMap('meta').get('background')
  return { objects, groups, background: typeof bg === 'string' ? bg : 'paper' }
}

/** Only the Riftdocs, without reading everything else. */
const docsOf = (doc: Y.Doc): Obj[] => [...doc.getMap<Y.Map<unknown>>('objects')].flatMap(([id, m]) => (m instanceof Y.Map && m.get('type') === 'doc' ? clean(fromY(m, id)) ?? [] : []))

/** Custom shapes from beta 8 become ordinary objects. Says whether there were any. */
function settle(doc: Y.Doc): boolean {
  const map = doc.getMap<Y.Map<unknown>>('objects')
  if (![...map.values()].some((m) => m instanceof Y.Map && m.get('type') === 'shape')) return false
  const groups = doc.getMap('groups')
  const was = [...map].filter(([, m]) => m instanceof Y.Map).map(([id, m]): Record<string, unknown> => fromY(m, id))
  const now = unshape(was, [...groups.values()] as Record<string, any>[])
  const same = new Set(was)
  doc.transact(() => {
    for (const o of was) if (o.type === 'shape') map.delete(o.id as string)
    for (const raw of now.objects) {
      if (same.has(raw)) continue
      const o = clean(raw)
      if (o) map.set(o.id, toY(o))
    }
    for (const g of now.groups as Record<string, any>[]) if (!groups.has(g.id)) groups.set(g.id, g)
  })
  return true
}

export function docFrom(c: Content): Uint8Array {
  const doc = new Y.Doc()
  doc.transact(() => {
    const map = doc.getMap('objects')
    for (const o of c.objects) map.set(o.id, toY(o))
    for (const g of c.groups) doc.getMap('groups').set(g.id, g)
    if (c.background !== 'paper') doc.getMap('meta').set('background', c.background)
  })
  return Y.encodeStateAsUpdate(doc)
}

export async function readModule(id: string): Promise<Content> {
  const live = hub.documents.get(id)
  if (live && !live.isLoading) return contentOf(live)
  const r = await row('SELECT doc FROM module WHERE id = $1', [id])
  const doc = new Y.Doc()
  if (r?.doc) Y.applyUpdate(doc, r.doc)
  settle(doc)
  return contentOf(doc)
}

const lastEdit = new Map<string, number>()
function logEdit(moduleId: string, who: Who | undefined) {
  if (!who) return
  const key = `${moduleId} ${who.id}`
  if (Date.now() - (lastEdit.get(key) ?? 0) < 10 * 60_000) return
  if (lastEdit.size > 5000) lastEdit.clear()
  lastEdit.set(key, Date.now())
  log('edit', who.id, moduleId)
}

/** What else wants to know when a drawing was saved, or when who can open what may have changed. */
export const watch: { saved?: (module: string, read: () => Content, by: Who | undefined) => Promise<void>; pages?: (module: string, objects: Obj[]) => Promise<void>; access?: () => void } = {}

export const hub = new Hocuspocus<Ctx>({
  quiet: true,
  debounce: 1500,
  maxDebounce: 8000,
  authenticationTimeout: 10_000,

  async onAuthenticate({ documentName, context, connectionConfig }) {
    const { who } = context
    if (documentName === `feed:${who.id}`) {
      connectionConfig.readOnly = true
      return
    }
    const a = await access(who.id, documentName)
    // Not an error worth a line in the server's log, which is why it has no message.
    if (!a.rank || a.trashed) throw { reason: 'permission-denied' }
    connectionConfig.readOnly = !a.canEdit
  },

  async onLoadDocument({ documentName, document }) {
    if (documentName.startsWith('feed:')) return
    const r = await row('SELECT doc FROM module WHERE id = $1', [documentName])
    if (r?.doc) Y.applyUpdate(document, r.doc)
    if (settle(document)) await rows('UPDATE module SET doc = $2 WHERE id = $1', [documentName, Buffer.from(Y.encodeStateAsUpdate(document))])
  },

  async onStoreDocument({ documentName, document, lastContext }) {
    if (documentName.startsWith('feed:')) return
    const state = Buffer.from(Y.encodeStateAsUpdate(document))
    await rows('UPDATE module SET doc = $2, objects = $3, updated_at = now() WHERE id = $1', [
      documentName, state, document.getMap('objects').size,
    ])
    logEdit(documentName, lastContext?.who)
    await watch.pages?.(documentName, docsOf(document)).catch((e) => metrics.error('docs', e))
    void touched(documentName)
    void watch.saved?.(documentName, () => contentOf(document), lastContext?.who).catch((e) => metrics.error('tasks', e))
  },

  // People can only ever appear as themselves.
  async beforeHandleAwareness({ states, context }) {
    if (!context) return
    const { id, name, color, guest } = context.who
    for (const s of states.values()) s.user = { id, name, color, guest }
  },
})

function feeds() {
  return [...hub.documents.entries()].filter(([n]) => n.startsWith('feed:')).map(([n, d]) => ({ id: n.slice(5), doc: d }))
}
const send = (doc: { broadcastStateless(s: string): void }, msg: Feed) => doc.broadcastStateless(JSON.stringify(msg))

/** Tell everyone who is here and can see a module. Only those with a role on it, or above it, are looked at. */
async function tell(id: string, msg: Feed) {
  const some = new Set((await rows<{ s: string }>(
    `WITH RECURSIVE up AS (SELECT id, parent_id FROM module WHERE id = $1 UNION ALL SELECT m.id, m.parent_id FROM module m JOIN up ON m.id = up.parent_id)
     SELECT user_id AS s FROM member WHERE module_id IN (SELECT id FROM up) UNION SELECT subject FROM link_grant WHERE module_id IN (SELECT id FROM up)`, [id])).map((r) => r.s))
  for (const f of feeds()) if (some.has(f.id) && (await access(f.id, id)).rank) send(f.doc, msg)
}

/** A module's drawing changed: refresh its miniature for everyone who can see it. */
const touched = (id: string) => tell(id, { t: 'touch', id, at: Date.now() })

/** Tasks in a module changed. */
export const tasked = (id: string) => tell(id, { t: 'tasks', id })

/** Comments in a module changed. */
export const commented = (id: string) => tell(id, { t: 'comments', id })

let treeTimer: NodeJS.Timeout | null = null
/** Modules were added, renamed, moved or removed. With a crowd online, several changes are told as one. */
export function treeChanged() {
  treeTimer ??= setTimeout(() => {
    treeTimer = null
    for (const f of feeds()) send(f.doc, { t: 'tree' })
  }, Math.min(3000, Math.max(40, (online().length - 20) * 10)))
}

/** Re-check every open connection after roles, links, privacy or accounts change. */
export async function accessChanged() {
  for (const [name, doc] of hub.documents) {
    if (name.startsWith('feed:')) continue
    const known = new Map<string, Standing>()
    for (const c of doc.getConnections()) {
      const id = (c.context as Ctx).who.id
      const a = known.get(id) ?? (await access(id, name))
      known.set(id, a)
      // Closing makes the app ask again, and it comes back with its new rights, if any.
      if (!a.rank || a.trashed || c.readOnly === a.canEdit) {
        c.readOnly = true
        c.close({ code: 4403, reason: 'Access changed' })
      }
    }
  }
  treeChanged()
  watch.access?.()
}

/** Change a module's live document from the server. Everyone in it sees the change at once. */
export async function edit(moduleId: string, who: Who | null, fn: (objects: Y.Map<Y.Map<unknown>>, doc: Y.Doc) => void) {
  const c = await hub.openDirectConnection(moduleId, who ? { who } : undefined)
  try {
    await c.transact((d) => fn(d.getMap('objects'), d))
  } finally {
    await c.disconnect()
  }
}
export { toY }

/** Tell people something they'd otherwise miss. It waits for them if they are away. */
export async function notify(userIds: string[], text: string, moduleId: string | null = null, link: string | null = null) {
  for (const u of new Set(userIds)) {
    await rows('INSERT INTO notice(user_id, text, module_id, link) VALUES ($1, $2, $3, $4)', [u, text, moduleId, link])
    const feed = hub.documents.get(`feed:${u}`)
    if (feed) send(feed, { t: 'notice' })
  }
}

type Socket = import('ws').WebSocket & { who?: Who; alive?: boolean }
const wss = new WebSocketServer({ noServer: true, maxPayload: 16 * 1024 * 1024 })

/** Drop every live connection of one person, e.g. when their account is turned off. */
export function disconnect(subject: string) {
  const feed = hub.documents.get(`feed:${subject}`)
  if (feed) send(feed, { t: 'bye' })
  setTimeout(() => {
    for (const s of wss.clients as Set<Socket>) if (s.who?.id === subject) s.close(4401, 'Signed out')
  }, 50)
}

export function online() {
  const people = new Map<string, { id: string; name: string; guest: boolean; modules: Set<string> }>()
  for (const s of wss.clients as Set<Socket>) {
    if (s.who) people.set(s.who.id, { id: s.who.id, name: s.who.name, guest: s.who.guest, modules: new Set() })
  }
  for (const [name, doc] of hub.documents) {
    if (name.startsWith('feed:') || name.startsWith('home_')) continue
    for (const c of doc.getConnections()) people.get((c.context as Ctx).who.id)?.modules.add(name)
  }
  return [...people.values()]
}

/** Which module each person has open right now. Apps also stay connected to modules they just left. */
export function whereabouts(): Whereabouts[] {
  const people = new Map<string, Whereabouts>()
  for (const [name, doc] of hub.documents) {
    if (name.startsWith('feed:') || name.startsWith('home_')) continue
    for (const s of doc.awareness.getStates().values()) if (s.here && s.user) people.set(s.user.id, { ...s.user, module: name })
  }
  return [...people.values()]
}
metrics.watchOnline(() => online().length)

setInterval(() => {
  for (const s of wss.clients as Set<Socket>) {
    if (s.alive === false) { s.terminate(); continue }
    s.alive = false
    s.ping()
  }
}, 30_000).unref()

export async function upgrade(req: IncomingMessage, socket: Duplex, head: Buffer) {
  const deny = (line: string) => socket.end(`HTTP/1.1 ${line}\r\nConnection: close\r\n\r\n`)
  socket.on('error', () => {})
  if (req.url?.split('?')[0] !== '/sync') return deny('404 Not Found')
  if (!sameOrigin(req.headers.origin, req.headers.host)) return deny('403 Forbidden')
  const headers = toHeaders(req)
  const who = await identify(headers).catch(() => null)
  if (!who || mustRenew(who.id)) return deny('401 Unauthorized')
  wss.handleUpgrade(req, socket, head, (ws: Socket) => {
    ws.who = who
    const conn = hub.handleConnection(ws, new Request('http://rift/sync', { headers }), { who })
    ws.on('message', (data: Buffer) => { metrics.message(); conn.handleMessage(new Uint8Array(data)) })
    ws.on('pong', () => { ws.alive = true; conn.touch() })
    ws.on('close', (code, reason) => conn.handleClose({ code, reason: reason.toString() }))
    ws.on('error', (e) => metrics.error('sync', e))
  })
}

export async function closeDocs() {
  for (const s of wss.clients) s.close(1012, 'Restarting')
  await hub.destroy()
}
