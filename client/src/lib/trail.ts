import { hrefTo, type Place } from '../../../shared/model.ts'
import type { Cam } from '../engine/geom.ts'
import { api } from './api.ts'
import { say } from './notes.ts'
import { openDoc } from './docs.ts'
import { askFor } from './reach.ts'
import { homeId, jump, ready, space } from './session.ts'
import { Store } from './store.ts'
import { mod } from './world.ts'

/**
 * Where this person has been, for going back and forward. Unlike the browser's
 * own history it remembers the view, and jumps within one canvas count too.
 */
type Stop = { module: string; cam: Cam | null }
export const trail = new Store({ stops: [] as Stop[], at: -1 })
/** The stop we are on our way to, when retracing steps. */
let walking: number | null = null

const known = (module: string) => !!module && (module === homeId() || !!mod(module))
function push(s: Stop) {
  trail.set(({ stops, at }) => {
    const next = [...stops.slice(Math.max(0, at - 98), at + 1), s]
    return { stops: next, at: next.length - 1 }
  })
}
/** Remember the view, just before leaving it. */
export function stamp() {
  const cam = space.get().board!.bound
  trail.set((v) => ({ stops: v.stops.map((s, i) => (i === v.at ? { ...s, cam } : s)) }))
}
/** Called on arriving anywhere. */
export function arrived(module: string) {
  const { stops, at } = trail.get()
  const w = walking
  walking = null
  if (w !== null && stops[w]?.module === module) trail.set({ at: w })
  else if (stops[at]?.module !== module) push({ module, cam: null })
}
/** The browser's own back and forward buttons walk the same trail. */
export function retraced(module: string) {
  const { stops, at } = trail.get()
  walking = stops[at - 1]?.module === module ? at - 1 : stops[at + 1]?.module === module ? at + 1 : null
}

/** The nearest stop that way which can still be opened, or -1. */
export function stopOn(way: -1 | 1): number {
  const { stops, at } = trail.get()
  let i = at + way
  while (stops[i] && !known(stops[i].module)) i += way
  return stops[i] ? i : -1
}
export function walk(way: -1 | 1) {
  const b = space.get().board
  const i = stopOn(way)
  if (!b || b.diving || b.dragging || i < 0) return
  const { module, cam } = trail.get().stops[i]
  stamp()
  if (module === space.get().at) {
    trail.set({ at: i })
    b.flyTo(cam ?? b.home())
    return
  }
  walking = i
  void jump(module, cam)
}

/** Nothing to be seen where a link leads. Whoever may be let in can ask for it. */
const gone = (p: Place) => askFor(hrefTo(p))

/** Go to a module or an object, wherever it is by now. `first`: straight after opening Rift, so there is nothing to go back to. */
export async function visit(p: Place, moved = false, first = false): Promise<void> {
  const b = space.get().board
  if (!b || b.diving) return
  const to = p.module ?? homeId()
  if (!known(to)) return p.object && !moved ? chase(p) : gone(p)
  const far = space.get().at !== to
  if (!p.object) {
    if (far) return jump(to)
    stamp()
    push({ module: to, cam: null })
    return b.fit()
  }
  if (far) {
    void jump(to)
    await reach(to)
    if (space.get().at !== to || space.get().board !== b) return
  }
  await ready(b.scene, 4000)
  const o = b.scene.id === to ? b.scene.get(p.object) : undefined
  if (!o || (o.module && !mod(o.module))) return moved ? gone(p) : chase(p)
  if (!b.scene.presence(o)) return void say('That is hidden at the moment, by a group or by focus mode.')
  if (!far && !first) { stamp(); push({ module: to, cam: null }) }
  b.reveal(o.id)
  b.flash(o.id)
  if (o.type === 'doc') openDoc({ module: to, object: o.id })
}
/** Not where the link says: it may have moved to another module. */
async function chase(p: Place) {
  const now = await api.get<Place>(`/where?module=${encodeURIComponent(p.module ?? '')}&object=${encodeURIComponent(p.object!)}`).catch(() => null)
  return now ? visit(now, true) : gone(p)
}
const reach = (module: string) => new Promise<void>((done) => {
  if (space.get().at === module) return done()
  const off = space.on(() => { if (space.get().at === module || !space.get().board) { off(); done() } })
  setTimeout(() => { off(); done() }, 5000)
})
