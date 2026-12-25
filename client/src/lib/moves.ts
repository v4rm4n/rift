import { isCells } from '../engine/table.ts'
import { assetsOf, newId, type Group, type Obj } from '../../../shared/model.ts'
import { followObjects } from '../../../shared/body.ts'
import { loose, type Load } from '../engine/board.ts'
import { anchorAt, anchorPt, boundsOf, grow, meets, type Box } from '../engine/geom.ts'
import type { Delta, Patch, Scene } from '../engine/scene.ts'
import { api } from './api.ts'
import { ask, oops, say } from './notes.ts'
import { homeId, jump, place, ready, remember, sceneOf, space } from './session.ts'
import { loadTree, mod, pathTo } from './world.ts'

/**
 * Moving objects from one module's canvas to another's. The server checks rights at both
 * ends and takes along what lives outside the drawings (nested modules, comments, pictures);
 * then the objects leave one canvas and arrive on the other, and either one can undo it.
 */
type Move = {
  from: string; to: string
  /** Each object's id before and after. They only differ if the other canvas already had one by that id. */
  ids: Map<string, string>
  modules: string[]; assets: string[]
  leave: Delta; back: Delta; arrive: Delta; gone: Delta
}

const nameOf = (id: string) => (id === homeId() ? 'your home' : `“${mod(id)?.title ?? 'the module'}”`)

/** Why these can't go there, or null when they can. An empty reason needs no explaining. */
export function bars(load: Load, to: string): string | null {
  if (to === load.scene.id) return space.get().at === to ? '' : null
  return barred(load.ids.flatMap((id) => load.scene.get(id)?.module ?? []), to)
}
export function barred(modules: string[], to: string): string | null {
  const home = to === homeId()
  if (!home && !mod(to)?.canEdit) return `You can’t change ${nameOf(to)}, only look.`
  const inside = new Set(home ? [] : pathTo(to).map((m) => m.id))
  for (const id of modules) {
    const m = mod(id)
    if (!m) continue
    if (inside.has(m.id)) return 'A module can’t go inside itself.'
    if (!m.canDelete || (home && m.rank < 4)) return `“${m.title}” isn’t yours to move. Leave it out and try again.`
  }
  return null
}

/** A free spot for things dropped on a name: beside the module they came out of, or below everything. */
function spot(t: Scene, box: Box, from: string): Box {
  const via = from === homeId() ? undefined : pathTo(from).find((m) => (m.parentId ?? homeId()) === t.id)
  const card = via && t.all().find((o) => o.module === via.id)
  const all = boundsOf(t.all().filter((o) => t.presence(o) > 0), t.get)
  const at = { ...box, ...(card ? { x: card.x + card.w + 48, y: card.y } : all ? { x: all.x, y: all.y + all.h + 48 } : { x: -box.w / 2, y: -box.h / 2 }) }
  const taken = t.all().filter((o) => o.type !== 'link').map((o) => grow(o, 24))
  for (let hit; (hit = taken.find((b) => meets(b, at)));) at.y = hit.y + hit.h + 1
  return at
}

/** How addresses name a canvas: one's own home has no name. */
const moduleIn = (id: string) => (id === homeId() ? null : id)

function plan(load: Load, t: Scene, by: { dx: number; dy: number } | null): Move | null {
  const s = load.scene
  const was = s.together(load.ids.filter((id) => s.get(id)))
  if (!was.length) return null
  const list = loose(was, s.get)
  if (!by) {
    const box = boundsOf(list, (id) => list.find((o) => o.id === id))!
    const to = spot(t, box, s.id)
    by = { dx: to.x - box.x, dy: to.y - box.y }
  }
  const { dx, dy } = by
  const ids = new Map(was.map((o) => [o.id, !o.module && t.get(o.id) ? newId() : o.id]))
  // A group comes along when all of it does.
  const groups: Group[] = [...s.groups.values()].filter((g) => was.some((o) => o.group === g.id) && s.all().every((o) => o.group !== g.id || ids.has(o.id)))
  const whole = new Set(groups.map((g) => g.id))
  const keys = t.keys(t.topZ(), null, list.length)
  const end = (a: Obj['from']) => a && { ...a, id: ids.get(a.id)! }
  const placed = list.map((o, i): Obj => ({
    ...o, id: ids.get(o.id)!, z: keys[i], x: o.x + dx, y: o.y + dy, from: end(o.from), to: end(o.to), source: (o.source && ids.get(o.source)) ?? null, group: o.group && whole.has(o.group) ? o.group : null, holds: null,
    body: o.body && followObjects(o.body, moduleIn(s.id), moduleIn(t.id), ids),
  }))
  // Connectors that stay behind lead to the module their things went into, or keep pointing at the empty spot.
  const card = s.all().find((o) => o.module === t.id)
  const left = s.all().filter((o) => o.type === 'link' && !ids.has(o.id) && [o.from, o.to].some((a) => a && ids.has(a.id)))
  const rest = left.map((o): Obj => {
    const lead = (a: Obj['from']) => (!a || !ids.has(a.id) ? a : card ? anchorAt(card, anchorPt(s.get(a.id)!, a)) : null)
    const [from, to] = [lead(o.from), lead(o.to)]
    const pts = loose([o], s.get)[0]
    return { ...o, x: pts.x, y: pts.y, w: pts.w, h: pts.h, from, to }
  })
  // One that only led from the module to what went into it has nothing left to connect.
  const lost = rest.filter((o) => o.from && o.from.id === o.to?.id).map((o) => o.id)
  return {
    from: s.id, to: t.id, ids,
    modules: was.flatMap((o) => (o.module ? [o.module] : [])),
    assets: [...new Set(was.flatMap(assetsOf))],
    leave: { out: [...ids.keys(), ...lost], in: rest.filter((o) => !lost.includes(o.id)), ungroup: [...whole] },
    back: { in: [...was, ...left], groups },
    arrive: { in: placed, groups },
    gone: { out: placed.map((o) => o.id), ungroup: [...whole] },
  }
}

async function bring(m: Move, way: 'undo' | 'redo') {
  const [from, to] = way === 'redo' ? [m.from, m.to] : [m.to, m.from]
  const ids = Object.fromEntries([...m.ids].map(([a, b]) => (way === 'redo' ? [a, b] : [b, a])))
  await api.post(`/modules/${to}/bring`, { from, ids, modules: m.modules, assets: m.assets })
  if (m.modules.length) await loadTree()
}

let busy: Promise<void> = Promise.resolve()
/** One move at a time, so quick undos and redos can't overtake each other. */
function inTurn(from: Scene, to: Scene, fn: () => Promise<void>) {
  from.busy = to.busy = true
  busy = busy.then(async () => {
    try {
      await Promise.all([ready(from, 6000), ready(to, 6000)])
      if (!from.synced || !to.synced) throw new Error('Rift can’t reach the other module right now. Nothing was moved.')
      await fn()
    } catch (e) { oops(e) }
    to.live(null)
    from.lift(null)
    to.busy = false
    remember(from)
    remember(to)
  })
  return busy
}
const count = (m: Move) => (m.ids.size === 1 ? 'it' : `${m.ids.size} things`)

const names = (l: string[]) => (l.length > 4 ? `${l.slice(0, 3).join(', ')} and ${l.length - 3} others` : l.length > 1 ? `${l.slice(0, -1).join(', ')} and ${l.at(-1)}` : l[0])
/** Modules follow the visibility of where they are. When a move changes who can open one, say so first. */
async function agreed(modules: string[], to: string): Promise<boolean> {
  if (!modules.length) return true
  const { gain, lose, link } = await api.post<{ gain: string[]; lose: string[]; link: { gain: boolean; lose: boolean } }>(`/modules/${to}/bring/check`, { modules })
  const what = modules.length === 1 ? 'it' : 'them'
  const news = [
    (gain.length || link.gain) && `${names([...gain, ...(link.gain ? ['anyone with the public link'] : [])]).replace(/^a/, 'A')} will be able to open ${what}.`,
    lose.length && `${names(lose)} won’t be able to open ${what} any more.`,
    link.lose && `The public link that opens ${what} now won’t any more.`,
  ].filter(Boolean)
  if (!news.length) return true
  const title = `Move ${modules.length === 1 ? `“${mod(modules[0])?.title}”` : `${modules.length} modules`} to ${nameOf(to)}?`
  return (await ask({ title, body: news.join(' '), yes: 'Move' })) !== null
}

/** Put what is carried down in a module: moved by `by`, or on a free spot. */
export async function relocate(load: Load, to: string, by: { dx: number; dy: number } | null) {
  const s = load.scene
  const show = (t: Scene, ids: string[]) => { const b = space.get().board; if (b?.scene === t && !b.dragging) { b.tool('select'); b.select(ids) } }
  if (s.id === to) {
    // Carried around and brought back.
    const list = loose(load.ids.map((id) => s.get(id)).filter((o): o is Obj => !!o), s.get)
    s.lift(null)
    if (by) s.patch(Object.fromEntries(list.map((o) => [o.id, { x: o.x + by.dx, y: o.y + by.dy, ...(o.type === 'link' ? { w: o.w, h: o.h, from: o.from, to: o.to } : {}) }])))
    return show(s, load.ids)
  }
  const why = bars(load, to)
  if (why !== null) { s.lift(null); if (why) say(why, { bad: true }); return }
  s.lift(load.ids)
  try {
    if (!(await agreed(load.ids.flatMap((id) => s.get(id)?.module ?? []), to))) return s.lift(null)
  } catch (e) { s.lift(null); return oops(e) }
  const t = sceneOf(to)
  await inTurn(s, t, async () => {
    const m = plan(load, t, by)
    if (!m) return
    const { at, board } = space.get()
    // Show them where they were put while the server says yes.
    if (at === to && !board?.dragging) t.live(Object.fromEntries(m.arrive.in!.map((o) => [o.id, o])))
    await bring(m, 'redo')
    t.exchange(m.arrive, m)
    s.exchange(m.leave, m)
    show(t, m.gone.out!)
    if (space.get().at !== to) say(`Moved ${count(m)} to ${nameOf(to)}.`, { action: { label: 'Undo', run: () => void retrace(m, 'undo') } })
  })
}

/** Undo or redo a move, from whichever of the two canvases it is asked on. */
export async function retrace(m: Move, way: 'undo' | 'redo') {
  const [s, t] = [sceneOf(m.from), sceneOf(m.to)]
  await inTurn(s, t, async () => {
    // What others changed about them over there in the meantime isn't undone.
    const news: Record<string, Patch> = {}
    const back = new Map([...m.ids].map(([a, b]) => [b, a]))
    const own = ['x', 'y', 'w', 'h', 'z', 'group', 'from', 'to', 'holds', 'id']
    if (way === 'undo') for (const o of m.arrive.in!) {
      const now = t.get(o.id)
      const diff = Object.entries(now ?? {}).filter(([k, v]) => !own.includes(k) && JSON.stringify(v) !== JSON.stringify(o[k as keyof Obj]))
      const lost = now ? Object.keys(o).filter((k) => isCells(k) && !(k in now)).map((k) => [k, undefined]) : []
      if (diff.length + lost.length) news[back.get(o.id)!] = Object.fromEntries([...diff, ...lost]) as Patch
    }
    await bring(m, way)
    s.retrace(way, m, way === 'undo' ? m.back : m.leave)
    t.retrace(way, m, way === 'undo' ? m.gone : m.arrive)
    s.amend(news)
    const to = way === 'undo' ? m.from : m.to
    if (space.get().at !== to) say(`Moved ${count(m)} ${way === 'undo' ? 'back ' : ''}to ${nameOf(to)}.`, { action: { label: 'Go there', run: () => void jump(to) } })
  })
}

/** Move a module from wherever it is, for the tree. */
export async function sendModule(id: string, to: string) {
  const from = mod(id)?.parentId ?? homeId()
  if (from === to) return
  const why = barred([id], to)
  if (why) return say(why, { bad: true })
  const s = sceneOf(from)
  await ready(s, 6000)
  if (!s.synced) return say('Rift can’t reach that module right now. Nothing was moved.', { bad: true })
  if (!s.hasCard(id)) s.put(place(s, [id]))
  await relocate({ scene: s, ids: [`p:${id}`], grab: { x: 0, y: 0 } }, to, null)
}

/** Send a selection one level up, for the menu. */
export function moveUp(list: Obj[]) {
  const b = space.get().board!
  const to = mod(b.scene.id)?.parentId ?? homeId()
  const load = { scene: b.scene, ids: list.map((o) => o.id), grab: { x: 0, y: 0 } }
  b.select([])
  return relocate(load, to, null)
}
