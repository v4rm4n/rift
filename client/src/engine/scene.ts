import type { HocuspocusProvider } from '@hocuspocus/provider'
import { generateKeyBetween, generateNKeysBetween } from 'fractional-indexing'
import * as Y from 'yjs'
import { clean, cleanGroup, slim, type Group, type Identity, type Obj } from '../../../shared/model.ts'
import { bodyOf, fragmentOf, fromY, toY } from '../../../shared/live.ts'
import { api } from '../lib/api.ts'
import { openDoc } from '../lib/sync.ts'
import { childrenOf, mod, preview, setPreview, world } from '../lib/world.ts'
import { lerp } from './geom.ts'
import { bare, cellsOf, noCells, settle } from './table.ts'

const MINE = Symbol('mine')
export type Patch = Partial<Obj>
type Shown = { x: number; y: number; w: number; h: number; angle: number; o: number; s: number }
export type Peer = { client: number; user: Identity; cursor: { x: number; y: number } | null; sel: string[]; at: number }
/** What a move changes on one of the two canvases. */
export type Delta = { out?: string[]; in?: Obj[]; groups?: Group[]; ungroup?: string[] }
/** The doc someone has open, and the ends of the selection in it as Yjs positions. */
export type Caret = { doc: string; anchor: unknown; head: unknown }
/** Fresh laser points: how many there have been in all, then x, y and kind for the latest. */
export type Beam = { n: number; pts: number[] }

/** Set fields that changed, and take away the ones that are now undefined. */
function assign(m: Y.Map<unknown>, p: Patch) {
  for (const [k, v] of Object.entries(p)) {
    if (k === 'body') { if (JSON.stringify(v) !== JSON.stringify(m.get(k) instanceof Y.XmlFragment ? bodyOf(m.get(k) as Y.XmlFragment) : null)) m.set(k, fragmentOf(p.body)); continue }
    if (v === undefined) { if (m.has(k)) m.delete(k) } else if (m.get(k) !== v) m.set(k, v)
  }
}

/**
 * One module's canvas: the live document, whatever people are dragging right now,
 * and the easing that makes every change glide into place.
 */
export class Scene {
  readonly id: string
  doc = new Y.Doc()
  private provider: HocuspocusProvider | null = null
  private undoer!: Y.UndoManager
  synced = false
  gone = false

  private base = new Map<string, Obj>()
  /** Cards of private modules (and their connectors), which live outside the shared document. */
  private placed = new Map<string, { o: Obj; module: string }>()
  private mine = new Map<string, Obj | Patch>()
  private theirs = new Map<number, Record<string, Obj | Patch>>()
  private now = new Map<string, Obj>()
  private list: Obj[] = []
  private listOld = true

  groups = new Map<string, Group>()
  background = 'paper'
  peers = new Map<number, Peer>()

  private shown = new Map<string, Shown>()
  private ghosts = new Map<string, Obj>()

  private subs = new Set<() => void>()
  private version = 0

  constructor(id: string, live = true) {
    this.id = id
    this.watch()
    if (live) this.connect()
    else this.synced = true
  }

  // ── Connection ─────────────────────────────────────────────────────────────

  private connect() {
    this.provider = openDoc(this.id, this.doc, {
      synced: () => {
        if (this.synced) return
        this.synced = true
        this.shown.clear()
        this.readPlaces()
        this.tell(true)
        this.changed()
      },
      denied: () => { this.gone = true; this.changed() },
      closed: () => this.reopen(),
    })
    this.provider.awareness?.on('change', () => this.readPeers())
  }

  /** Our rights changed. Start clean, because edits the server refused must not linger. */
  private reopen() {
    if (this.gone) return
    this.provider?.destroy()
    this.doc.destroy()
    this.doc = new Y.Doc()
    this.theirs.clear()
    this.peers.clear()
    this.synced = false
    const before = [...this.base.keys()]
    this.watch()
    this.connect()
    const settle = this.on(() => {
      if (!this.synced) return
      settle()
      this.base.clear()
      this.readAll()
      for (const id of before) this.refresh(id, true)
    })
  }

  private watch() {
    const objects = this.doc.getMap<Y.Map<unknown>>('objects')
    const groups = this.doc.getMap('groups')
    this.undoer = new Y.UndoManager([objects, groups], { trackedOrigins: new Set([MINE]), captureTimeout: 0 })
    objects.observeDeep((events) => {
      const ids = new Set<string>()
      for (const e of events) {
        // Someone is writing in a doc. Its miniature follows a moment later, not at every key.
        if (e.path[1] === 'body') this.reread(e.path[0] as string)
        else if (e.path.length) ids.add(e.path[0] as string)
        else for (const k of e.changes.keys.keys()) ids.add(k)
      }
      if (ids.size || !events.length) this.reload(ids)
    })
    groups.observe(() => this.readGroups())
    this.doc.getMap('meta').observe(() => {
      const bg = this.doc.getMap('meta').get('background')
      this.background = typeof bg === 'string' ? bg : 'paper'
      this.changed()
    })
  }
  private reload(ids: Iterable<string>) {
    const objects = this.doc.getMap<Y.Map<unknown>>('objects')
    for (const id of ids) {
      const m = objects.get(id)
      const o = m instanceof Y.Map ? clean(fromY(m, id)) : null
      if (o) this.base.set(id, o)
      else this.base.delete(id)
      this.refresh(id, this.synced)
    }
    this.changed()
  }
  private written = new Set<string>()
  private rereading: ReturnType<typeof setTimeout> | undefined
  private reread(id: string) {
    this.written.add(id)
    this.rereading ??= setTimeout(() => {
      this.rereading = undefined
      const ids = [...this.written]
      this.written.clear()
      this.reload(ids)
    }, 250)
  }
  /** The live text of a doc. It is another one after the doc was deleted and brought back, or merged. */
  textOf(id: string): Y.XmlFragment | null {
    const f = this.doc.getMap<Y.Map<unknown>>('objects').get(id)?.get('body')
    return f instanceof Y.XmlFragment ? f : null
  }
  private readAll() {
    for (const [id, m] of this.doc.getMap<Y.Map<unknown>>('objects')) {
      const o = m instanceof Y.Map ? clean(fromY(m, id)) : null
      if (o) { this.base.set(id, o); this.refresh(id, false) }
    }
    this.changed()
  }
  private readGroups() {
    this.relayer(() => {
      this.groups = new Map([...this.doc.getMap('groups').values()].map(cleanGroup).filter((g): g is Group => !!g).map((g) => [g.id, g]))
    })
    this.changed()
  }

  on(fn: () => void) { this.subs.add(fn); return () => { this.subs.delete(fn) } }
  changed() { this.version++; for (const s of [...this.subs]) s() }
  /** Goes up with every change; lets components re-render cheaply. */
  stamp = () => this.version

  destroy() {
    clearTimeout(this.rereading)
    if (this.written.size) this.reload(this.written)
    if (this.synced && this.id) setPreview(this.id, this.all(), this.background, [...this.groups.values()])
    this.provider?.destroy()
    this.doc.destroy()
    this.subs.clear()
  }

  // ── Reading ────────────────────────────────────────────────────────────────

  get = (id: string): Obj | undefined => this.now.get(id)
  /** As it was last written down, without what is being typed or dragged. */
  saved = (id: string): Obj | undefined => { const o = this.base.get(id); return o && settle(o) }
  /** Bottom to top. Until the document arrives, the miniature stands in for it. */
  all(): Obj[] {
    if (!this.synced && !this.now.size) return preview(this.id)?.objects ?? []
    if (this.listOld) {
      this.list = [...this.now.values()].sort((a, b) => (a.z < b.z ? -1 : a.z > b.z ? 1 : a.id < b.id ? -1 : 1))
      this.listOld = false
    }
    return this.list
  }
  topZ = () => this.all().at(-1)?.z ?? null

  /** Recompute one object from the document plus anything being dragged. */
  private refresh(id: string, glide: boolean) {
    const before = this.now.get(id)
    let o: Obj | undefined = this.placed.get(id)?.o ?? this.base.get(id)
    for (const live of this.theirs.values()) if (live[id]) o = o ? { ...o, ...live[id] } : 'type' in live[id] ? (live[id] as Obj) : undefined
    const local = this.mine.get(id)
    if (local) o = o ? { ...o, ...local } : 'type' in local ? (local as Obj) : undefined
    if (o) o = settle(o)
    if (o === before) return
    if (o) this.now.set(id, o)
    else this.now.delete(id)
    this.listOld = true
    if (!glide || local) { this.shown.delete(id); this.ghosts.delete(id); return }
    if (o && before) {
      if (o.x !== before.x || o.y !== before.y || o.w !== before.w || o.h !== before.h || o.angle !== before.angle) this.ease(id, before)
    } else if (o) {
      this.ghosts.delete(id)
      this.shown.set(id, { ...o, o: 0, s: 0.9 })
    } else if (before) {
      this.ghosts.set(id, before)
      this.shown.set(id, { ...(this.shown.get(id) ?? before), o: this.shown.get(id)?.o ?? (this.lifted?.has(id) ? 0 : 1), s: 1 })
    }
  }
  private ease(id: string, from: Obj) {
    if (!this.shown.has(id)) this.shown.set(id, { x: from.x, y: from.y, w: from.w, h: from.h, angle: from.angle, o: this.presence(from), s: 1 })
  }

  // ── Easing ─────────────────────────────────────────────────────────────────

  /** 1 normally, 0 when hidden, in between when its group is faded. */
  presence(o: Obj): number {
    if (this.away(o)) return 0
    const g = o.group ? this.groups.get(o.group) : undefined
    if (g?.hidden) return 0
    return this.rest ? (this.lit(o) ? 1 : 0.05) : g?.faded ? 0.2 : 1
  }
  /** Cards of modules this person can't see, has off their canvas or left out of focus, and connectors to them. */
  private away(o: Obj): boolean {
    if (this.lifted?.has(o.id)) return true
    if (o.type === 'link') return [o.from, o.to].some((a) => { const c = a && this.now.get(a.id); return c?.type === 'module' && this.away(c) })
    if (o.type !== 'module') return false
    // A module off the canvas keeps its card, so it comes back to the same spot.
    const m = mod(o.module)
    const f = world.get().focus
    return !m || m.off || (!!f && !f.shown.has(m.id))
  }

  /** Objects being carried to another module. They are only gone from here once they are dropped there. */
  private lifted: Set<string> | null = null
  /** Part of a move, so it has to stay open. */
  busy = false
  /** How many open docs, and things shown in docs, need this canvas. */
  kept = 0
  lift(ids: string[] | null) { this.busy = !!ids; this.relayer(() => { this.lifted = ids && new Set(ids) }); this.changed() }
  /** These objects and the connectors that run between them, bottom to top. */
  together(ids: string[]): Obj[] {
    if (this.written.size) { this.reload([...this.written]); this.written.clear() }
    const set = new Set(ids)
    return this.all().filter((o) => set.has(o.id) || (o.type === 'link' && !!o.from && !!o.to && set.has(o.from.id) && set.has(o.to.id)))
  }

  /** What stays lit while the rest is faded: only for this person, and only until they leave the module. */
  rest: { group: string | null; ids: Set<string>; name: string } | null = null
  lit(o: Obj): boolean {
    const r = this.rest
    if (!r || (r.group && o.group === r.group) || r.ids.has(o.id)) return true
    return o.type === 'link' && !!o.from && !!o.to && [o.from, o.to].every((a) => { const x = this.now.get(a!.id); return !!x && x.type !== 'link' && this.lit(x) })
  }
  fadeRest(r: { group?: string; ids?: string[]; name: string } | null) {
    this.relayer(() => { this.rest = r && { group: r.group ?? null, ids: new Set(r.ids), name: r.name } })
    this.changed()
  }
  locked = (o: Obj) => (o.group ? !!this.groups.get(o.group)?.locked : false)
  usable = (o: Obj) => this.presence(o) > 0 && this.lit(o) && !this.locked(o)

  /** Run a change that affects visibility, and fade whatever it affects. */
  relayer(fn: () => void) {
    const before = new Map([...this.now].map(([id, o]) => [id, this.presence(o)]))
    fn()
    for (const [id, o] of this.now) {
      const was = before.get(id)!
      if (was !== this.presence(o) && !this.shown.has(id)) this.shown.set(id, { x: o.x, y: o.y, w: o.w, h: o.h, angle: o.angle, o: was, s: 1 })
    }
  }

  /** Advance easing. Returns true while something is still moving. */
  step(dt: number, calm: boolean): boolean {
    const k = calm ? 1 : 1 - Math.exp(-dt / 55)
    for (const [id, s] of this.shown) {
      const ghost = this.ghosts.get(id)
      const o = this.now.get(id) ?? ghost
      if (!o) { this.shown.delete(id); continue }
      const [to, size] = ghost ? [0, 0.94] : [this.presence(o), 1]
      s.x = lerp(s.x, o.x, k); s.y = lerp(s.y, o.y, k); s.w = lerp(s.w, o.w, k); s.h = lerp(s.h, o.h, k)
      s.angle = lerp(s.angle, o.angle, k); s.o = lerp(s.o, to, k); s.s = lerp(s.s, size, k)
      const left = Math.abs(s.x - o.x) + Math.abs(s.y - o.y) + Math.abs(s.w - o.w) + Math.abs(s.h - o.h)
      if (left < 0.4 && Math.abs(s.o - to) < 0.02 && Math.abs(s.angle - o.angle) < 0.002) { this.shown.delete(id); this.ghosts.delete(id) }
    }
    return this.shown.size > 0
  }
  /** An object as it should be drawn this frame. */
  drawn = (id: string): Obj | undefined => {
    const o = this.now.get(id) ?? this.ghosts.get(id)
    if (!o && !this.synced) return preview(this.id)?.objects.find((x) => x.id === id)
    const s = o && this.shown.get(id)
    if (!s || !o) return o
    if (s.x === o.x && s.y === o.y && s.w === o.w && s.h === o.h && s.angle === o.angle) return o
    // While only moving, reuse the drawing made at the final size.
    const same = Math.abs(s.w - o.w) < 0.01 && Math.abs(s.h - o.h) < 0.01
    return { ...o, x: s.x, y: s.y, w: same ? o.w : s.w, h: same ? o.h : s.h, angle: s.angle }
  }
  *frame(): Generator<Obj> {
    if (!this.shown.size) { yield* this.all(); return }
    for (const o of this.ghosts.values()) yield this.drawn(o.id)!
    for (const o of this.all()) yield this.drawn(o.id) ?? o
  }
  alpha = (o: Obj) => this.shown.get(o.id)?.o ?? this.presence(o)
  scale = (o: Obj) => this.shown.get(o.id)?.s ?? 1

  // ── Changing ───────────────────────────────────────────────────────────────

  /** Show something in progress (to everyone) without writing it to the document. */
  live(changes: Record<string, Obj | Patch> | null) {
    const ids = new Set([...this.mine.keys(), ...Object.keys(changes ?? {})])
    this.mine = new Map(Object.entries(changes ?? {}))
    for (const id of ids) this.refresh(id, false)
    this.tell()
    this.changed()
  }

  private write(fn: (objects: Y.Map<Y.Map<unknown>>) => void) {
    const ids = [...this.mine.keys()]
    this.mine.clear()
    this.undoer.stopCapturing()
    this.doc.transact(() => fn(this.doc.getMap('objects')), MINE)
    for (const id of ids) this.refresh(id, false)
    this.tell(true)
    this.changed()
  }

  /** Which private module an object belongs with, if any. */
  private owner(o: Obj): string | null {
    const secret = (id: string | null | undefined) => {
      const m = id ? mod(id) : undefined
      return m?.private && m.parentId === this.id ? m.id : null
    }
    if (o.type === 'module') return secret(o.module)
    if (o.type !== 'link') return null
    for (const a of [o.from, o.to]) if (a?.id.startsWith('p:')) { const s = secret(a.id.slice(2)); if (s) return s }
    return null
  }

  put(list: Obj[]) {
    for (const o of list) this.rest?.ids.add(o.id)
    const priv = list.filter((o) => this.owner(o))
    const open = list.filter((o) => !this.owner(o))
    for (const o of priv) this.placed.set(o.id, { o, module: this.owner(o)! })
    this.write((objects) => {
      for (const o of open) objects.set(o.id, toY(o))
      for (const o of priv) if (objects.has(o.id)) objects.delete(o.id)
    })
    if (priv.length) this.savePlaces(priv.map((o) => this.owner(o)!), priv.map((o) => o.id))
  }
  patch(changes: Record<string, Patch>) {
    const dirty: string[] = []
    const moved: Obj[] = []
    this.write((objects) => {
      for (const [id, p] of Object.entries(changes)) {
        const s = this.placed.get(id)
        if (s) {
          s.o = bare({ ...s.o, ...p })
          dirty.push(s.module)
          continue
        }
        const m = objects.get(id)
        if (!(m instanceof Y.Map)) continue
        assign(m, p)
        const o = clean(fromY(m, id))
        if (o && this.owner(o)) moved.push(o) // a connector just got attached to a private card
      }
    })
    if (moved.length) this.put(moved)
    if (dirty.length) this.savePlaces(dirty, Object.keys(changes))
  }
  remove(ids: string[]) {
    const dirty = ids.flatMap((id) => { const s = this.placed.get(id); this.placed.delete(id); return s ? [s.module] : [] })
    this.write((objects) => { this.keepData(ids, objects); for (const id of ids) objects.delete(id) })
    if (dirty.length) this.savePlaces(dirty, ids)
  }
  /** Charts whose table goes away keep its numbers, and undo gives them the table back. */
  private keepData(going: string[], objects: Y.Map<Y.Map<unknown>>) {
    for (const o of this.base.values()) {
      const t = o.source && !going.includes(o.id) && going.includes(o.source) ? this.base.get(o.source) : undefined
      const m = t?.type === 'table' && objects.get(o.id)
      if (m) assign(m, { ...noCells(o), ...cellsOf(t), source: null })
    }
  }
  /** Take some objects away and put others in their place, as one undo step. */
  replace(ids: string[], list: Obj[], groups: Group[] = []) {
    for (const o of list) this.rest?.ids.add(o.id)
    this.write((objects) => {
      this.keepData(ids, objects)
      for (const id of ids) objects.delete(id)
      for (const g of groups) this.doc.getMap('groups').set(g.id, g)
      for (const o of list) objects.set(o.id, toY(o))
    })
  }
  /** Objects leave for another module or arrive from one: one undo step that knows its `move`, or without one, as if someone else did it. */
  exchange(d: Delta, move: object | null) {
    for (const o of d.in ?? []) this.rest?.ids.add(o.id)
    const priv = (d.in ?? []).filter((o) => this.owner(o))
    const change = () => {
      const [objects, groups] = [this.doc.getMap<Y.Map<unknown>>('objects'), this.doc.getMap('groups')]
      this.keepData(d.out ?? [], objects)
      for (const id of d.out ?? []) objects.delete(id)
      for (const id of d.ungroup ?? []) groups.delete(id)
      for (const g of d.groups ?? []) groups.set(g.id, g)
      for (const o of d.in ?? []) if (!priv.includes(o)) objects.set(o.id, toY(o))
    }
    const last = this.undoer.undoStack.at(-1)
    if (move) this.write(change)
    else this.doc.transact(change)
    const now = this.undoer.undoStack.at(-1)
    if (move && now !== last) now?.meta.set('move', move)
    this.settlePrivate(d.out ?? [], priv)
  }
  private settlePrivate(out: string[], priv: Obj[]) {
    // A private module that left took its place with it. Connectors to one that stays are saved with that one.
    const here = new Set(childrenOf(this.id).map((m) => m.id))
    const held = out.filter((id) => this.placed.has(id))
    const stay = held.filter((id) => here.has(this.placed.get(id)!.module))
    for (const id of held) if (!stay.includes(id)) { this.placed.delete(id); this.refresh(id, true) }
    if (stay.length) this.remove(stay)
    if (priv.length) this.put(priv)
  }
  /** The move that undo or redo would run into next, if that is what comes next. */
  lastMove = (way: 'undo' | 'redo') => this.undoer[way === 'undo' ? 'undoStack' : 'redoStack'].at(-1)?.meta.get('move')
  /** Take a move back, or make it again: as this canvas' own undo when it was the last thing here, else as `d`. */
  retrace(way: 'undo' | 'redo', move: object, d: Delta) {
    const { undoStack, redoStack } = this.undoer
    if (this.lastMove(way) !== move) {
      for (const stack of [undoStack, redoStack]) { const i = stack.findIndex((x) => x.meta.get('move') === move); if (i >= 0) stack.splice(i, 1) }
      return this.exchange(d, null)
    }
    this.undoer[way]()
    ;(way === 'undo' ? redoStack : undoStack).at(-1)?.meta.set('move', move)
    this.settlePrivate(d.out ?? [], (d.in ?? []).filter((o) => this.owner(o)))
    this.changed()
  }
  /** Bring in what others changed, without making it ours to undo. */
  amend(changes: Record<string, Patch>) {
    this.doc.transact(() => {
      const objects = this.doc.getMap<Y.Map<unknown>>('objects')
      for (const [id, p] of Object.entries(changes)) { const m = objects.get(id); if (m) assign(m, p) }
    })
  }
  setBackground(c: string) { this.doc.transact(() => this.doc.getMap('meta').set('background', c), MINE) }
  setGroup(...list: Group[]) {
    this.undoer.stopCapturing()
    this.doc.transact(() => { for (const g of list) this.doc.getMap('groups').set(g.id, g) }, MINE)
  }
  group(g: Group, ids: string[]) {
    const moving = new Set(ids)
    const left = new Set([...this.base.values()].filter((o) => !moving.has(o.id)).map((o) => o.group))
    this.write((objects) => {
      const groups = this.doc.getMap('groups')
      for (const id of ids) {
        const was = this.base.get(id)?.group
        if (was && !left.has(was)) groups.delete(was) // everything in it moves to the new group
      }
      groups.set(g.id, g)
      for (const id of ids) objects.get(id)?.set('group', g.id)
    })
  }
  ungroup(...gids: string[]) {
    this.write((objects) => {
      for (const o of this.base.values()) if (o.group && gids.includes(o.group)) objects.get(o.id)?.set('group', null)
      for (const id of gids) this.doc.getMap('groups').delete(id)
    })
  }

  canUndo = () => this.undoer.undoStack.length > 0
  canRedo = () => this.undoer.redoStack.length > 0
  /** What is here now is where undo stops. */
  forget = () => this.undoer.clear()
  undo = () => { this.undoer.undo(); this.changed() }
  redo = () => { this.undoer.redo(); this.changed() }
  cards = () => [...this.base.values()].filter((o) => o.type === 'module')
  hasCard = (module: string) => this.placed.has(`p:${module}`) || [...this.base.values()].some((o) => o.module === module)

  /** Stacking keys for `n` objects between two neighbours. */
  keys = (lo: string | null, hi: string | null, n: number) => generateNKeysBetween(lo, hi, n)
  above = () => generateKeyBetween(this.topZ(), null)

  // ── Private cards ──────────────────────────────────────────────────────────

  private saving = new Map<string, ReturnType<typeof setTimeout>>()
  private savePlaces(modules: string[], ids: string[]) {
    for (const id of ids) this.refresh(id, false)
    this.changed()
    for (const m of new Set(modules)) {
      clearTimeout(this.saving.get(m))
      this.saving.set(m, setTimeout(() => {
        const objects = [...this.placed.values()].filter((p) => p.module === m).map((p) => slim(p.o))
        void api.put(`/modules/${m}/place`, { objects }).catch(() => {}).finally(() => this.saving.delete(m))
      }, 250))
    }
  }
  /** Take private cards from the tree, which only lists what this person may see. */
  readPlaces() {
    const before = new Set(this.placed.keys())
    for (const m of childrenOf(this.id)) {
      if (this.saving.has(m.id)) { for (const [id, p] of this.placed) if (p.module === m.id) before.delete(id); continue }
      for (const raw of m.place ?? []) {
        const o = clean(raw)
        if (!o) continue
        before.delete(o.id)
        const known = this.placed.get(o.id)
        if (known && JSON.stringify(slim(known.o)) === JSON.stringify(slim(o))) continue
        this.placed.set(o.id, { o, module: m.id })
        this.refresh(o.id, true)
      }
    }
    for (const id of before) { this.placed.delete(id); this.refresh(id, true) }
    this.changed()
  }

  // ── Other people ───────────────────────────────────────────────────────────

  private cursor: { x: number; y: number } | null = null
  private sel: string[] = []
  private timer: ReturnType<typeof setTimeout> | null = null
  private last = 0
  /** On screen, rather than kept ready in the background. */
  private open = false
  show(on: boolean) { this.open = on; if (!on) { this.cursor = null; this.sel = []; this.beam = null; this.rest = null }; this.beams.clear(); if (on && this.provider) this.readPeers(); this.tell(true) }
  private beam: Beam | null = null
  private shone = 0
  /** Called with laser points other people drew, or null once they put it away. */
  onBeam: ((client: number, color: string, pts: number[] | null) => void) | null = null
  shine(pts: number[] | null) {
    // Awareness only carries the latest state, so each message repeats a few points in case one is skipped.
    this.shone += (pts?.length ?? 0) / 3
    this.beam = pts && { n: this.shone, pts: [...(this.beam?.pts ?? []), ...pts].slice(-90) }
    this.tell()
  }
  point(p: { x: number; y: number } | null) { this.cursor = p && { x: Math.round(p.x * 10) / 10, y: Math.round(p.y * 10) / 10 }; this.tell() }
  select(ids: string[]) { this.sel = ids.slice(0, 200); this.tell() }

  /** Where this person is writing: a doc, and the selection in its text. */
  private caret: Caret | null = null
  writing(c: Caret | null) { if (JSON.stringify(c) === JSON.stringify(this.caret)) return; this.caret = c; this.tell() }
  /** Who else has a doc open, and where in it they are. */
  carets(doc: string): { client: number; user: Identity; anchor: unknown; head: unknown }[] {
    const states = this.provider?.awareness?.getStates() as Map<number, any> | undefined
    return [...states ?? []].flatMap(([client, s]) => (client !== this.doc.clientID && s?.user && s.caret?.doc === doc ? [{ client, user: s.user, anchor: s.caret.anchor, head: s.caret.head }] : []))
  }
  private tell(now = false) {
    if (!this.provider) return
    const go = () => {
      this.timer = null
      this.last = performance.now()
      const live = this.mine.size && this.mine.size <= 150
        ? Object.fromEntries([...this.mine].filter(([id]) => !this.placed.has(id)).map(([id, o]) => [id, 'type' in o ? slim(o as Obj) : o])) : null
      this.provider?.awareness?.setLocalState({ here: this.open, cursor: this.cursor, sel: this.sel, beam: this.beam, live, caret: this.caret })
    }
    if (now) { if (this.timer) clearTimeout(this.timer); return go() }
    this.timer ??= setTimeout(go, Math.max(0, 45 - (performance.now() - this.last)))
  }

  private beams = new Map<number, number>()
  private readPeers() {
    const states = this.provider!.awareness!.getStates() as Map<number, any>
    const me = this.doc.clientID
    const before = this.theirs
    this.theirs = new Map()
    for (const id of this.peers.keys()) if (!states.get(id)?.here) this.peers.delete(id)
    for (const id of this.beams.keys()) if (!states.get(id)?.beam) { this.beams.delete(id); this.onBeam?.(id, '', null) }
    for (const [client, s] of states) {
      if (client === me || !s?.user) continue
      if (s.here) this.peers.set(client, { client, user: s.user, cursor: s.cursor ?? null, sel: Array.isArray(s.sel) ? s.sel : [], at: performance.now() })
      if (typeof s.beam?.n === 'number' && Array.isArray(s.beam.pts)) {
        const fresh = Math.min(s.beam.n - (this.beams.get(client) ?? s.beam.n - 1), s.beam.pts.length / 3)
        this.beams.set(client, s.beam.n)
        const pts = fresh > 0 ? s.beam.pts.slice(-fresh * 3) : []
        if (pts.length && pts.every(Number.isFinite)) this.onBeam?.(client, s.user.color, pts)
      }
      if (s.live && typeof s.live === 'object') {
        this.theirs.set(client, Object.fromEntries(Object.entries<any>(s.live).flatMap(([id, o]) => {
          // Whole new objects are checked like any other; patches are merged and checked together.
          if (o?.type) { const c = clean(o); return c ? [[id, c]] : [] }
          const b = this.base.get(id)
          const c = b && clean({ ...b, ...o, id })
          return c ? [[id, Object.fromEntries(Object.keys(o).filter((k) => k in c).map((k) => [k, (c as any)[k]]))]] : []
        })))
      }
    }
    const ids = new Set([...before.values(), ...this.theirs.values()].flatMap((l) => Object.keys(l)))
    for (const id of ids) {
      const had = this.now.has(id)
      this.refresh(id, had && this.now.has(id))
    }
    this.changed()
  }
}
