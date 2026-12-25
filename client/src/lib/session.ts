import { DEFAULTS, assetsOf, clean, newId, newSeed, placeOf, slim, type Group, type Obj, type RiftFile, type TreeModule } from '../../../shared/model.ts'
import { followObjects, wordsOf } from '../../../shared/body.ts'
import { freshName } from '../../../shared/names.ts'
import { Board, loose } from '../engine/board.ts'
import { anchorAt, anchorPt, boundsOf, grow, meets, mid, type Box, type Cam, type Pt } from '../engine/geom.ts'
import { drawScene } from '../engine/paint.ts'
import { Scene } from '../engine/scene.ts'
import { bare, holding, isGrid, noCells, readCells, writeCells } from '../engine/table.ts'
import { ground } from '../engine/theme.ts'
import { fitText } from '../engine/text.ts'
import { api } from './api.ts'
import { canComment, loadComments, talk, topicOf } from './comments.ts'
import { callPlace, followLink, leadsTo, readLink, setLink } from './links.ts'
import { door, intoDoc, openDoc, readDocs, startDocs } from './docs.ts'
import { bars, relocate, retrace } from './moves.ts'
import { go, nav } from './nav.ts'
import { isMedia, MEDIA, playing, upload, viewObject } from './media.ts'
import { ask, oops, say } from './notes.ts'
import { Store } from './store.ts'
import { arrive as arriveAt, askedFor, makeTasks } from './tasks.ts'
import { arrived, retraced, stamp, visit } from './trail.ts'
import { childrenOf, loadTree, mod, preview, setPreview, setTree, world } from './world.ts'

/**
 * The open canvas: which module is showing, moving between modules, and every
 * action that touches both the drawing and the server.
 */
export const space = new Store({
  board: null as Board | null,
  /** The open module, or the person's own home space. */
  at: '',
  home: true,
  menu: null as null | { at: Pt; target: Obj | null },
  /** A card whose title should be ready to type over. */
  naming: null as string | null,
  /** Objects being given a link. */
  linking: null as string[] | null,
  /** The chart whose numbers are being looked at. */
  sheet: null as string | null,
  panel: null as null | 'tree' | 'plan' | 'docs' | 'groups' | 'timeline' | 'comments',
})

const scenes = new Map<string, Scene>()
/** A canvas that is open already, or null. */
export const openScene = (id: string): Scene | null => { const s = scenes.get(id); return s && !s.gone ? s : null }
export const cams = new Map<string, Cam>()
const leaving = new Set<string>()
export const homeId = () => world.get().me?.home ?? ''
const board = () => space.get().board!
export const parentFor = (id: string) => (id === homeId() ? null : id)

export function sceneOf(id: string): Scene {
  let s = scenes.get(id)
  if (s && !s.gone) { scenes.delete(id); scenes.set(id, s); return s }
  s?.destroy()
  s = new Scene(id)
  scenes.set(id, s)
  // Keep a few modules open so stepping in and out is instant.
  for (const [k, old] of scenes) {
    if (scenes.size <= 6) break
    if (k === id || k === space.get().at || old === board()?.scene || old.busy || old.kept) continue
    old.destroy()
    scenes.delete(k)
  }
  return s
}
/** How wide the canvas is. A doc beside it takes some of the window. */
export const breadth = () => document.querySelector('.space')?.clientWidth || innerWidth
export const ready = (s: Scene, ms: number) => new Promise<void>((done) => {
  if (s.synced || s.gone) return done()
  const off = s.on(() => { if (s.synced || s.gone) { off(); done() } })
  setTimeout(() => { off(); done() }, ms)
})

// ── Opening, entering, leaving ───────────────────────────────────────────────

export function start(root: HTMLElement) {
  const want = placeOf(nav.get().path)
  const named = pathModule()
  const asked = askedFor()
  const at = (mod(named) && named) || homeId() || world.get().tree[0].id
  const b = new Board(root, sceneOf(at), {
    makeModule: (box) => void makeModule(box).catch(oops),
    open: (o, how) => enter(o, how),
    leave: (how) => void leave(how),
    removeObjects: (list) => void remove(list),
    pickImage: (p) => pickImage(p),
    copyObjects: (list, by) => duplicate(list, by),
    undo: () => step('undo'),
    redo: () => step('redo'),
    menu: (p, target) => space.set({ menu: { at: p, target } }),
    comment: (o) => comment(o),
    say,
    task: (list) => void makeTasks(list),
    follow: followLink,
    whither: leadsTo,
    link: (ids) => space.set({ linking: ids }),
    sheet: (o) => space.set({ sheet: o.id }),
    look: (o) => viewObject(board().scene, o, board().canEdit),
    // Too small to follow in its place, a video opens large.
    play: (o) => { const b = board().screenBox(o.id); if (!b || b.w < 240) viewObject(board().scene, o, board().canEdit); else playing.set({ module: board().scene.id, object: o.id }) },
    doc: { open: (o) => openDoc({ module: board().scene.id, object: o.id }), over: (p) => door.over?.(p), take: (ids, p, show) => intoDoc(board().scene.id, ids, p, show) },
    levels: {
      bars, refuse: (why) => { if (why) say(why, { bad: true }) },
      go: (to, card) => { if (card) enter(card, 'click'); else void jump(to) },
      drop: (load, to, by) => void relocate(load, to, by),
    },
  })
  space.set({ board: b })
  wanted()
  arrive(at, true)
  if (asked) void ready(b.scene, 4000).then(() => arriveAt(asked))
  b.jump(b.home())
  const first = b.cam
  void ready(b.scene, 4000).then(() => {
    if (space.get().at !== at || cams.has(at)) return
    // Never move the view under someone who has already started looking around or drawing.
    if (b.cam === first && !b.dragging && !b.scene.canUndo()) b.jump(b.home())
    settle()
    if (want?.object) void visit(want, false, true)
  })
  const offs = [
    talk.on(() => showWanted()),
    world.on(() => onWorld()),
    nav.on(() => onNav()),
    startDocs(),
  ]
  const clip = (e: Event) => onClipboard(e as ClipboardEvent)
  for (const t of ['copy', 'cut', 'paste']) document.addEventListener(t, clip)
  // The middle button moves the canvas. On Linux, browsers also paste the selected text with it.
  const middle = (e: MouseEvent) => {
    if (e.button !== 1 || (e.target as Element).closest?.('input, textarea')) return
    middleAt = performance.now()
    if (e.type === 'auxclick') e.preventDefault()
  }
  for (const t of ['pointerup', 'auxclick'] as const) addEventListener(t, middle, true)
  return () => {
    for (const f of offs) f()
    for (const t of ['copy', 'cut', 'paste']) document.removeEventListener(t, clip)
    for (const t of ['pointerup', 'auxclick'] as const) removeEventListener(t, middle, true)
    clearTimeout(settling)
    b.destroy()
    for (const s of scenes.values()) s.destroy()
    scenes.clear()
    cams.clear()
    space.set({ board: null, menu: null, naming: null, linking: null, sheet: null })
  }
}

const pathModule = () => /^\/m\/([\w-]+)(\/[co]\/[\w:-]+)?$/.exec(nav.get().path)?.[1] ?? null
/** An address may also name a conversation to open once we are there. */
function wanted() {
  const want = /\/c\/(\w+)$/.exec(nav.get().path)?.[1]
  if (want) talk.set({ want })
  return !!want
}
function showWanted() {
  const { want, threads, at } = talk.get()
  const b = space.get().board
  const t = want && at === space.get().at && threads.find((x) => x.id === want)
  if (!t || !b) return
  talk.set({ want: null, open: { thread: t.id } })
  if (!t.object || t.resolved) space.set({ panel: 'comments' })
  if (t.object) void ready(b.scene, 3000).then(() => b.reveal(t.object!))
}

function arrive(id: string, replace = false) {
  const home = id === homeId()
  space.set({ at: id, home, menu: null, naming: null, linking: null, sheet: null })
  arrived(id)
  board().canEdit = home || !!mod(id)?.canEdit
  if (!board().canEdit && !['select', 'hand'].includes(board().ui.get().tool)) board().tool('select')
  go(home ? '/' : `/m/${id}`, replace)
  void loadComments(id)
  settle()
}

let seenTree: TreeModule[] | null = null
function onWorld() {
  const { tree, treeLoaded } = world.get()
  const b = space.get().board
  if (!b || !treeLoaded) return
  if (tree === seenTree) { b.redraw(); return }
  seenTree = tree
  for (const id of leaving) if (!mod(id)) leaving.delete(id)
  for (const s of scenes.values()) s.readPlaces()
  const { at, home } = space.get()
  if (!home) {
    if (!mod(at)) {
      say('That module isn’t available to you any more.')
      void jump(homeId() || tree[0]?.id || '')
      return
    }
    const can = !!mod(at)?.canEdit
    if (b.canEdit !== can) { b.canEdit = can; b.tool('select') }
  }
  b.redraw()
  settle()
}
function onNav() {
  const asked = askedFor()
  if (asked) {
    go(space.get().home ? '/' : `/m/${space.get().at}`, true)
    return void arriveAt(asked)
  }
  const place = placeOf(nav.get().path)
  if (place?.object) {
    go(space.get().home ? '/' : `/m/${space.get().at}`, true)
    return void visit(place)
  }
  const id = pathModule() ?? (nav.get().path === '/' ? homeId() : null)
  if (wanted()) {
    if (id === space.get().at) { go(`/m/${id}`, true); void loadComments(id); return }
    // Settle on the plain address, then travel there.
    if (id && mod(id)) { go(space.get().home ? '/' : `/m/${space.get().at}`, true); void jump(id); return }
  }
  if (!id || id === space.get().at || board().diving) return
  retraced(id)
  const here = space.get().at
  const card = board().cardFor(id)
  if (card && mod(id)) return enter(card, 'click')
  if ((mod(here)?.parentId ?? homeId()) === id) return void leave('key')
  void jump(id)
}

const viewOf = (id: string): Cam => {
  const p = preview(id)
  const { w, h } = board().size()
  return cams.get(id) ?? (p?.objects.length ? board().framing(p.box) : { x: -w / 2, y: -h / 2, z: 1 })
}
export const remember = (s: Scene) => { if (s.synced) setPreview(s.id, s.all(), s.background, [...s.groups.values()]) }

export function enter(card: Obj, how: 'click' | 'zoom') {
  const b = board()
  const id = card.module!
  if (b.diving || !mod(id)) return
  stamp()
  if (how === 'click') cams.set(b.scene.id, b.cam)
  else cams.delete(b.scene.id)
  const inner = sceneOf(id)
  b.enter(card, inner, how === 'zoom' ? null : viewOf(id), () => arrive(id))
}

export async function leave(how: 'key' | 'zoom') {
  const b = board()
  const { at, home } = space.get()
  if (home || b.diving) return
  const parent = mod(at)?.parentId ?? homeId()
  if (!parent) return
  stamp()
  if (how === 'key') cams.set(at, b.cam)
  else cams.delete(at)
  remember(b.scene)
  const outer = sceneOf(parent)
  await ready(outer, 900)
  if (space.get().at !== at || b.diving) return
  const card = outer.all().find((o) => o.module === at)
  b.exit(card, outer, how === 'key' ? cams.get(parent) ?? null : null, () => arrive(parent))
}

/** Go straight to any module, near or far, to the view last seen there or a given one. */
export async function jump(id: string, view?: Cam | null) {
  const b = board()
  if (!id || b.diving) return
  const { at } = space.get()
  if (id === at) return b.fit()
  if (view) cams.set(id, view)
  const card = b.cardFor(id)
  if (card && b.scene.presence(card)) return enter(card, 'click')
  if ((mod(at)?.parentId ?? homeId()) === id) return leave('key')
  stamp()
  cams.set(at, b.cam)
  remember(b.scene)
  const s = sceneOf(id)
  await ready(s, 1200)
  b.switchTo(s, cams.get(id) ?? null)
  arrive(id)
}

/** Go to someone's cursor, in this module or another one. */
export async function follow(user: string, module: string) {
  const { at } = space.get()
  if (module !== at) await jump(module)
  // Their cursor arrives a moment after the module opens.
  for (let i = 0; i < 40; i++) {
    const b = space.get().board
    if (!b) return
    const p = !b.diving && space.get().at === module && [...b.scene.peers.values()].filter((x) => x.user.id === user && x.cursor).sort((x, y) => y.at - x.at)[0]
    if (p) return b.goTo(p.cursor!)
    await new Promise((r) => setTimeout(r, 75))
  }
}

// ── Keeping cards and modules in step ────────────────────────────────────────

let settling: ReturnType<typeof setTimeout> | undefined
/** Every module gets a card on its parent's canvas, even if it was shared, imported or restored. */
function settle() {
  clearTimeout(settling)
  settling = setTimeout(() => {
    const b = space.get().board
    const { at, home } = space.get()
    if (!b || b.diving || !b.scene.synced || b.scene.id !== at || !b.canEdit || !world.get().treeLoaded) return
    const missing = childrenOf(home ? null : at).filter((m) => !m.off && !b.scene.hasCard(m.id) && !leaving.has(m.id))
    if (!missing.length) return
    const first = !b.scene.all().length
    b.scene.put(place(b.scene, missing.map((m) => m.id)))
    if (first) b.fit()
  }, space.get().home ? 120 : 1500)
}
const CARD = { w: 340, h: 230 }
function card(module: string, box: Box, z: string, holds: string[] | null = null): Obj {
  return { ...DEFAULTS, id: `p:${module}`, type: 'module', module, seed: newSeed(), z, ...box, holds }
}
/** Lay new cards out on the first free spots of a loose grid. */
export function place(s: Scene, modules: string[]): Obj[] {
  const taken = s.all().filter((o) => o.type !== 'link').map((o) => grow({ x: o.x, y: o.y, w: o.w, h: o.h }, 24))
  const start = boundsOf(s.all(), s.get)
  const [x0, y0] = start ? [start.x, start.y] : [-570, -140]
  const keys = s.keys(s.topZ(), null, modules.length)
  return modules.map((m, i) => {
    for (let n = 0; ; n++) {
      const box = { x: x0 + (n % 3) * (CARD.w + 60), y: y0 + Math.floor(n / 3) * (CARD.h + 60), ...CARD }
      if (taken.some((t) => meets(t, box))) continue
      taken.push(box)
      return card(m, box, keys[i])
    }
  })
}

/** Show a module right away, before the refreshed tree arrives. */
function expect(id: string, title: string, color: string) {
  if (mod(id)) return
  const { at, home } = space.get()
  const parent = mod(at)
  const mine = home || parent?.rank === 4 || !world.get().me?.guest
  const m: TreeModule = {
    id, parentId: home ? null : at, title, color, rank: mine ? 4 : 2, canEdit: true, canDelete: true, canManage: mine, canSnapshot: mine, canDetach: false,
    private: false, place: null, linked: false, shared: !!parent?.shared, objects: 0, updatedAt: Date.now(), snapshot: false, origin: null, waiting: 0, off: false, owner: null,
  }
  setTree([...world.get().tree, m])
}

const HUE_CYCLE = ['blue', 'red', 'yellow', 'green', 'purple', 'orange', 'teal', 'pink']
const beside = () => childrenOf(space.get().home ? null : space.get().at)
const nextHue = () => HUE_CYCLE[beside().length % HUE_CYCLE.length]
const nextTitle = () => freshName(beside().map((m) => m.title))

export async function makeModule(box: Box) {
  const s = board().scene
  const [title, color] = [nextTitle(), nextHue()]
  const { id } = await api.post('/modules', { parentId: parentFor(s.id), title, color })
  expect(id, title, color)
  s.put([card(id, box, s.above())])
  board().select([`p:${id}`])
  space.set({ naming: id })
}
export function newModuleHere() {
  const c = board().centre()
  return makeModule({ x: c.x - CARD.w / 2, y: c.y - CARD.h / 2, ...CARD }).catch(oops)
}

/** Turn the selected objects into a module of their own. */
export async function wrap(list: Obj[]) {
  const b = board()
  const s = b.scene
  const stuck = list.filter((o) => o.module && !mod(o.module)?.canDelete)
  if (stuck.length) return say('Your selection includes a module that isn’t yours to move. Leave it out and try again.', { bad: true })
  const ids = new Set(list.map((o) => o.id))
  const text = list.length === 1 ? list[0].text.trim().split('\n')[0] : ''
  const box = boundsOf(list, s.get)!
  const objects = list
    .filter((o) => !mod(o.module)?.private)
    .map((o) => (o.type === 'link' && ((o.from && !ids.has(o.from.id)) || (o.to && !ids.has(o.to.id))) ? b.freed(o) : o.source && !ids.has(o.source) ? { ...holding(o, s.get), source: null } : o))
  const holds = list.flatMap((o) => (o.module ? [o.module] : []))
  const groups = [...s.groups.values()].filter((g) => list.some((o) => o.group === g.id))
  const color = nextHue()
  const title = text.slice(0, 60) || nextTitle()
  const { id } = await api.post('/modules', { parentId: parentFor(s.id), title, color, objects: objects.map(slim), groups, holds })
  expect(id, title, color)
  setPreview(id, objects, 'paper', groups)
  const c = mid(box)
  const size = { w: Math.max(260, box.w + 20), h: Math.max(180, box.h + 44) }
  const made = card(id, { x: c.x - size.w / 2, y: c.y - size.h / 2, ...size }, list.at(-1)!.z, holds.length ? holds : null)
  // Connectors that led to something inside now lead to the module.
  const end = (a: Obj['from']) => {
    const o = a && ids.has(a.id) && s.get(a.id)
    return a && o ? anchorAt(made, anchorPt(o, a)) : a
  }
  const led = s.all().filter((o) => o.type === 'link' && !ids.has(o.id) && [o.from, o.to].some((a) => a && ids.has(a.id)))
  s.replace([...ids], [made, ...led.map((o) => ({ ...o, from: end(o.from), to: end(o.to) }))])
  b.select([`p:${id}`])
  if (!text) space.set({ naming: id })
}

/** Start a conversation about an object, or go to the one it already has. */
export function comment(o: Obj) {
  const { at } = space.get()
  const about = topicOf(o, at)
  const there = talk.get().threads.find((t) => !t.resolved && t.module === about.module && t.object === about.object)
  if (there) talk.set({ open: { thread: there.id } })
  else if (canComment(about.module)) talk.set({ open: { about } })
  else say('Your role in this module is to look, not to comment.', { bad: true })
}

/** Take top-level modules off your own canvas, or put them back. Nobody else notices. */
export async function setOff(ids: string[], off: boolean) {
  const apply = () => setTree(world.get().tree.map((t) => (ids.includes(t.id) ? { ...t, off } : t)))
  const b = space.get().board
  if (b) { b.scene.relayer(apply); b.redraw() } else apply()
  try {
    for (const id of ids) await api.put(`/modules/${id}/shelf`, { off })
  } catch (e) { oops(e); await loadTree(); return }
  const [what, it] = ids.length === 1 ? [`“${mod(ids[0])?.title}” is`, 'it'] : [`${ids.length} modules are`, 'them']
  if (off) say(`${what} off your canvas. You can find ${it} under Modules and sharing.`, { action: { label: 'Undo', run: () => void setOff(ids, false) } })
  else say(`${what} back on your canvas.`)
}

export async function remove(list: Obj[]) {
  const s = board().scene
  const me = world.get().me!
  const plain = list.filter((o) => !o.module).map((o) => o.id)
  const trash: Obj[] = []
  const off: string[] = []
  for (const o of list.filter((x) => x.module)) {
    const m = mod(o.module)
    if (!m) { plain.push(o.id); continue }
    // On your own canvas, removing something others use too first of all means: not here.
    if (space.get().home && !me.guest && m.shared) {
      const how = m.canDelete ? await ask({
        title: `Remove “${m.title}”?`,
        body: 'Other people can open this module too. Taking it off your canvas changes nothing for them, and you can put it back any time. The trash takes it away from everyone.',
        yes: 'Take it off my canvas', other: 'Trash it for everyone',
      }) : ''
      if (how === '') off.push(m.id)
      else if (how !== null) trash.push(o)
      continue
    }
    if (m.canDelete) { trash.push(o); continue }
    if (m.canDetach) {
      if ((await ask({ title: `Move “${m.title}” out?`, body: 'It belongs to someone else, so it can’t be deleted. It goes back to its owners’ home, and you’ll no longer see it here.', yes: 'Move it out' })) === null) continue
      leaving.add(m.id)
      await api.post(`/modules/${m.id}/detach`).catch(oops)
    } else { say(`Only an owner of “${m.title}” can delete it.`, { bad: true }); continue }
    plain.push(o.id)
  }
  if (off.length) { board().select([]); void setOff(off, true) }
  if (!plain.length && !trash.length) return
  s.remove([...plain, ...trash.map((o) => o.id)])
  board().select([])
  for (const o of trash) {
    leaving.add(o.module!)
    await api.post(`/modules/${o.module}/trash`).catch(oops)
  }
  if (trash.length) {
    const what = trash.length === 1 ? `“${mod(trash[0].module)?.title ?? 'Module'}”` : `${trash.length} modules`
    say(`Moved ${what} to the trash.`, { action: { label: 'Undo', run: () => step('undo') } })
  }
}

/** Undo and redo also bring modules back from the trash, or return them to it. */
export function step(way: 'undo' | 'redo') {
  const s = board().scene
  const move = s.lastMove(way)
  if (move && !board().dragging) return void retrace(move, way)
  if (!board().canEdit || board().dragging || !(way === 'undo' ? s.canUndo() : s.canRedo())) return
  const cards = () => new Map(s.cards().map((o) => [o.module!, o]))
  const before = cards()
  s[way]()
  const after = cards()
  const back = [...after.values()].filter((o) => !before.has(o.module!))
  const held = new Set(back.flatMap((o) => o.holds ?? []))
  const gone = [...before.keys()].filter((id) => !after.has(id) && !held.has(id))
  if (!back.length && !gone.length) return
  void (async () => {
    for (const o of back) {
      leaving.delete(o.module!)
      await api.post(`/modules/${o.module}/attach`, { parentId: parentFor(s.id), holds: o.holds ?? [] }).catch(oops)
    }
    for (const id of gone) {
      leaving.add(id)
      if (mod(id)?.canDelete) await api.post(`/modules/${id}/trash`).catch(oops)
    }
    await loadTree()
  })()
}

// ── Copying ──────────────────────────────────────────────────────────────────

/** Fresh copies of objects: new ids, connectors re-attached to the copies, modules truly duplicated. */
async function copies(list: Obj[], groups: Group[], by: { dx: number; dy: number }, cut: boolean): Promise<{ objects: Obj[]; groups: Group[] }> {
  const s = board().scene
  const ids = new Map<string, string>()
  const mods = new Map<string, string>()
  for (const o of list) {
    if (!o.module) { ids.set(o.id, newId()); continue }
    const parentId = parentFor(s.id)
    const id = cut && !mod(o.module)
      ? await api.post(`/modules/${o.module}/attach`, { parentId }).then(() => { leaving.delete(o.module!); return o.module! })
      : (await api.post(`/modules/${o.module}/duplicate`, { parentId })).id
    mods.set(o.id, id)
    ids.set(o.id, `p:${id}`)
  }
  if (mods.size) await loadTree()
  const gs = new Map(groups.map((g) => [g.id, { ...g, id: newId() }]))
  const keys = s.keys(s.topZ(), null, list.length)
  const end = (a: Obj['from']) => (a && ids.has(a.id) ? { ...a, id: ids.get(a.id)! } : null)
  // A copied chart reads from the copied table, else from the one it always did, else from the numbers it brought.
  const source = (o: Obj) => o.source && (ids.get(o.source) ?? (s.get(o.source)?.type === 'table' ? o.source : null))
  return {
    groups: [...gs.values()],
    objects: list.map((o, i) => ({
      ...o, id: ids.get(o.id)!, z: keys[i], x: o.x + by.dx, y: o.y + by.dy, module: mods.get(o.id) ?? null, holds: null,
      from: end(o.from), to: end(o.to), group: (o.group && gs.get(o.group)?.id) || null, source: source(o),
      body: o.body && followObjects(o.body, parentFor(s.id), parentFor(s.id), ids),
    })).map((o) => (o.source ? bare({ ...o, ...noCells(o) }) : o)),
  }
}
async function duplicate(list: Obj[], by: { dx: number; dy: number }): Promise<string[]> {
  const b = board()
  try {
    const groups = [...b.scene.groups.values()].filter((g) => list.some((o) => o.group === g.id))
    // A connector to something that isn't copied keeps its place instead of its attachment.
    const c = await copies(loose(list, b.scene.get), groups, by, false)
    b.scene.replace([], c.objects.filter((o) => !mod(o.module)?.private), c.groups)
    return c.objects.map((o) => o.id)
  } catch (e) { oops(e); return [] }
}

const CLIP = 'application/x-rift'
type Clip = { from: string; cut: boolean; objects: Record<string, unknown>[]; groups: Group[] }

/** When the middle button last let go of the canvas. */
let middleAt = -1e9
function onClipboard(e: ClipboardEvent) {
  const b = space.get().board
  if (e.type === 'paste' && performance.now() - middleAt < 250) return e.preventDefault()
  if (!b || (e.target as HTMLElement | null)?.closest?.('input, textarea, [contenteditable], [role=dialog]')) return
  if (e.type === 'paste') {
    if (!b.canEdit || !e.clipboardData) return
    e.preventDefault()
    void paste(e.clipboardData).catch(oops)
    return
  }
  const list = b.chosen()
  if (!list.length || !e.clipboardData) return
  e.preventDefault()
  const cut = e.type === 'cut' && b.canEdit
  const clip: Clip = { from: b.scene.id, cut, objects: list.map((o) => slim(o.type === 'link' ? { ...b.freed(o), from: o.from, to: o.to } : holding(o, b.scene.get))), groups: [...b.scene.groups.values()].filter((g) => list.some((o) => o.group === g.id)) }
  e.clipboardData.setData(CLIP, JSON.stringify(clip))
  e.clipboardData.setData('text/plain', list.map((o) => (isGrid(o) ? writeCells(o) : o.type === 'doc' ? `${o.text}\n${wordsOf(o.body, 20_000, (h) => callPlace(h).name)}` : o.text)).filter(Boolean).join('\n') || 'Rift drawing')
  if (cut) void remove(list)
}

async function paste(d: DataTransfer) {
  const b = board()
  const files = [...d.files]
  if (files.length) return addFiles(files, b.centre())
  const raw = d.getData(CLIP)
  if (raw) {
    const clip = JSON.parse(raw) as Clip
    const list = clip.objects.map(clean).filter((o): o is Obj => !!o)
    const box = boundsOf(list, (id) => list.find((o) => o.id === id))
    if (!box) return
    const assets = list.flatMap(assetsOf)
    if (assets.length) await api.post(`/modules/${b.scene.id}/assets/link`, { assets })
    const [c, to] = [mid(box), b.centre()]
    const shift = clip.from === b.scene.id ? { dx: 28, dy: 28 } : { dx: to.x - c.x, dy: to.y - c.y }
    const out = await copies(list, clip.groups ?? [], shift, clip.cut)
    b.scene.replace([], out.objects.filter((o) => !mod(o.module)?.private), out.groups)
    b.tool('select')
    b.select(out.objects.map((o) => o.id))
    return
  }
  let text = d.getData('text/plain').trim()
  if (!text) return
  const cells = readCells(d.getData('text/plain'))
  if (cells && cells.length > 1) return b.addTable(cells.length, Math.max(...cells.map((r) => r.length)), cells)
  const s = b.ui.get().style
  const href = readLink(text, true)
  const sel = b.chosen()
  if (href && sel.length) {
    // An address pasted with something selected becomes its link.
    setLink(sel.map((o) => o.id), href)
    return say(`Linked to ${leadsTo(href)}.`, { action: { label: 'Undo', run: () => step('undo') } })
  }
  if (href) text = leadsTo(href)
  const long = text.length > 70 && !text.includes('\n')
  const o: Obj = { ...DEFAULTS, id: newId(), type: 'text', seed: newSeed(), z: b.scene.above(), ...b.centre(), w: long ? 420 : 10, h: 10, wrap: long, text: text.slice(0, 20_000), href, stroke: href ? 'blue' : s.stroke === 'none' ? 'ink' : s.stroke, font: s.font, size: s.size, align: 'left' }
  Object.assign(o, fitText(o))
  o.x -= o.w / 2
  o.y -= o.h / 2
  b.scene.put([o])
  b.tool('select')
  b.select([o.id])
}

// ── Pictures and files ───────────────────────────────────────────────────────

function pickImage(at: Pt) {
  const i = document.createElement('input')
  i.type = 'file'
  i.accept = MEDIA
  i.multiple = true
  i.onchange = () => void addFiles([...(i.files ?? [])], at).catch(oops)
  i.click()
}
export function pickRift() {
  const i = document.createElement('input')
  i.type = 'file'
  i.accept = '.rift'
  i.onchange = () => { if (i.files?.[0]) void importRift(i.files[0]).catch(oops) }
  i.click()
}

export async function addFiles(files: File[], at: Pt) {
  const b = board()
  if (!b.canEdit) return
  const drawn = files.filter((f) => f.name.endsWith('.rift'))
  for (const f of drawn) await importRift(f)
  const sheets = files.filter((f) => /\.[ct]sv$/i.test(f.name))
  for (const f of sheets) { const c = readCells(await f.text(), true); if (c) b.addTable(c.length, Math.max(...c.map((r) => r.length)), c) }
  const notes = files.filter((f) => /\.(md|markdown)$/i.test(f.name))
  if (notes.length) await readDocs(notes, at)
  const pics = files.filter(isMedia)
  if (!pics.length) { if (!drawn.length && !sheets.length && !notes.length) say('Rift can place pictures, GIFs, videos, Markdown docs, .csv tables and .rift files.', { bad: true }); return }
  const ids: string[] = []
  let x = at.x
  // A video can take a while. Whoever has gone elsewhere or picked up a tool by then isn't disturbed.
  const { scene } = b
  const { tool } = b.ui.get()
  scene.kept++
  try {
    for (const f of pics) for (const u of await upload(scene.id, [f])) {
      const k = Math.min(1, (u.film ? 560 : 460) / Math.max(u.w, u.h))
      const o: Obj = { ...DEFAULTS, id: newId(), type: 'image', text: u.name.slice(0, 200), asset: u.picture, film: u.film, seed: newSeed(), z: scene.above(), x: x - (u.w * k) / 2, y: at.y - (u.h * k) / 2, w: u.w * k, h: u.h * k }
      x += u.w * k + 24
      scene.put([o])
      ids.push(o.id)
    }
  } finally { scene.kept-- }
  if (!ids.length || board().scene !== scene || b.ui.get().tool !== tool) return
  b.tool('select')
  b.select(ids)
}

async function importRift(f: File) {
  let data: RiftFile
  try { data = JSON.parse(await f.text()) } catch { throw new Error(`“${f.name}” isn’t a .rift file.`) }
  const id = await bringIn(data)
  say(`Imported “${mod(id)?.title ?? f.name}”.`)
}
/** Put a module from a file on the open canvas, and go look at it. */
export async function bringIn(data: RiftFile): Promise<string> {
  const { id } = await api.post(`/import?parent=${encodeURIComponent(board().scene.id)}`, data)
  await loadTree()
  const s = board().scene
  if (!s.hasCard(id)) s.put(place(s, [id]))
  const o = s.get(`p:${id}`)
  if (o) { board().select([o.id]); board().flyTo(board().framing(o, 1, 160)) }
  return id
}

export function download(blob: Blob, name: string) {
  const a = document.createElement('a')
  a.href = URL.createObjectURL(blob)
  a.download = name.replace(/[\\/:*?"<>|]+/g, '-')
  a.click()
  setTimeout(() => URL.revokeObjectURL(a.href), 10_000)
}
export async function exportRift(id: string) {
  const file = await api.get<RiftFile>(`/modules/${id}/export`)
  download(new Blob([JSON.stringify(file)], { type: 'application/json' }), `${file.root.title}.rift`)
  if (file.left) say(`${file.left === 1 ? 'One video was' : `${file.left} videos were`} too large for the file. A still picture is there instead.`, { bad: true })
}
export async function exportPng() {
  const s = board().scene
  const list = s.all().filter((o) => s.presence(o) > 0)
  const b = boundsOf(list, s.get)
  if (!b) return say('There is nothing to export yet.')
  const box = grow(b, 40)
  const k = Math.min(2, 12_000 / Math.max(box.w, box.h))
  const c = new OffscreenCanvas(Math.ceil(box.w * k), Math.ceil(box.h * k))
  const g = c.getContext('2d')!
  g.fillStyle = ground(s.background)
  g.fillRect(0, 0, c.width, c.height)
  drawScene(g, { objects: list, find: s.get, alpha: s.presence }, { x: box.x, y: box.y, z: k }, { w: c.width, h: c.height }, new DOMMatrix())
  download(await c.convertToBlob({ type: 'image/png' }), `${mod(space.get().at)?.title ?? 'Home'}.png`)
}

// ── Groups, privacy, snapshots ───────────────────────────────────────────────

export function group() {
  const b = board()
  const list = b.chosen()
  if (!list.length) return
  b.scene.group({ id: newId(), name: freshName([...b.scene.groups.values()].map((g) => g.name)), hidden: false, locked: false, faded: false }, list.map((o) => o.id))
  space.set({ panel: 'groups' })
}

export async function setPrivate(id: string, on: boolean) {
  const m = mod(id)!
  if (on) {
    const { leaves } = await api.get(`/modules/${id}/sharing`)
    const yes = await ask(leaves
      ? { title: `Make “${m.title}” private?`, body: 'You added this module to someone else’s space, and the owners of a space can always see everything in it. Going private moves it out, to your home. They’ll be told it moved.', yes: 'Move it to my space' }
      : { title: `Make “${m.title}” private?`, body: 'Only the owners of this space, and people you add to the module directly, will see it. For everyone else it disappears without a trace.', yes: 'Make private' })
    if (yes === null) return
    if (leaves) leaving.add(id)
  }
  const { moved } = await api.put(`/modules/${id}/privacy`, { private: on })
  await loadTree()
  if (moved) say(`“${m.title}” is in your home now.`)
}

export async function takeSnapshot(id: string) {
  const title = mod(id)?.title
  const { id: made } = await api.post(`/modules/${id}/snapshot`)
  await loadTree()
  say(`Snapshot of “${title}” taken. It’s yours, in your home.`, { action: { label: 'Open it', run: () => void jump(made) } })
}

export async function rename(id: string, title: string) {
  const t = title.trim()
  if (!t || t === mod(id)?.title) return
  await api.patch(`/modules/${id}`, { title: t }).catch(oops)
  await loadTree()
}
export async function recolour(id: string, color: string) {
  await api.patch(`/modules/${id}`, { color }).catch(oops)
  await loadTree()
}
