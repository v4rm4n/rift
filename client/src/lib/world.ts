import { clean, type FocusGroup, type Me, type Obj, type Shares, type TreeModule } from '../../../shared/model.ts'
import { boundsOf, type Box } from '../engine/geom.ts'
import { settle } from '../engine/table.ts'
import { api } from './api.ts'
import { Store } from './store.ts'

/** What the signed-in person can see: themselves, the module tree, and the current focus. */
export const world = new Store({
  me: null as Me | null,
  ready: false,
  tree: [] as TreeModule[],
  byId: new Map<string, TreeModule>(),
  treeLoaded: false,
  /** Modules waiting for this person's answer, and whose shares skip the question. */
  shares: { requests: [], trust: [], asks: 0, knocks: [], asked: [] } as Shares,
  focus: null as null | { name: string; modules: Set<string>; shown: Set<string> },
  focusGroups: [] as FocusGroup[],
  /** The module whose saved drawing changed last. */
  touched: { id: '', at: 0 },
  link: 'connecting' as 'connecting' | 'connected' | 'disconnected',
})

export const mod = (id: string | null | undefined) => (id ? world.get().byId.get(id) : undefined)
export const childrenOf = (id: string | null) => world.get().tree.filter((t) => t.parentId === id)
/** From the top level down to the module itself. */
export function pathTo(id: string): TreeModule[] {
  const out: TreeModule[] = []
  for (let m = mod(id); m && out.length < 1000; m = mod(m.parentId)) out.unshift(m)
  return out
}
export function depthBelow(id: string, limit = 3): number {
  if (!limit) return 0
  let d = 0
  for (const c of childrenOf(id)) d = Math.max(d, 1 + depthBelow(c.id, limit - 1))
  return d
}

/** Replace the tree, keeping the lookup by id in step. */
export function setTree(tree: TreeModule[], more: Partial<{ shares: Shares; treeLoaded: boolean }> = {}) {
  world.set({ ...more, tree, byId: new Map(tree.map((t) => [t.id, t])) })
}

let turn = 0
let latest: Promise<void> = Promise.resolve()
/** Done once the tree is at least as new as this call, also when a later one overtakes it. */
export const loadTree = (): Promise<void> => (latest = fetchTree())
async function fetchTree(): Promise<void> {
  const mine = ++turn
  const guest = world.get().me?.guest
  const [tree, shares] = await Promise.all([api.get<TreeModule[]>('/tree'), guest ? world.get().shares : api.get<Shares>('/shares')])
  if (mine !== turn) return latest
  setTree(tree, { shares, treeLoaded: true })
  const f = world.get().focus
  if (f) setFocus(f.name, [...f.modules])
}

/** Focus mode shows the chosen modules, the way down to them, and what is inside them. */
export function setFocus(name: string, ids: string[]) {
  const modules = new Set(ids.filter((id) => mod(id)))
  if (!modules.size) return world.set({ focus: null })
  const shown = new Set<string>()
  for (const id of modules) for (const m of pathTo(id)) shown.add(m.id)
  const below = (id: string) => { for (const c of childrenOf(id)) if (!shown.has(c.id)) { shown.add(c.id); below(c.id) } }
  for (const id of modules) below(id)
  world.set({ focus: { name, modules, shown } })
}

// ── Miniatures ───────────────────────────────────────────────────────────────

export type Preview = { objects: Obj[]; background: string; faded: Set<string>; box: Box; stamp: number }
const EMPTY: Box = { x: -400, y: -260, w: 800, h: 520 }
const previews = new Map<string, Preview>()
const wanted = new Map<string, number>()
const stale = new Map<string, number>()
let busy = 0
const queue: string[] = []
const watchers = new Set<() => void>()
export const onPreview = (fn: () => void) => { watchers.add(fn); return () => { watchers.delete(fn) } }

export function preview(id: string): Preview | undefined {
  const p = previews.get(id)
  if ((!p || (stale.get(id) ?? 0) > p.stamp) && !wanted.has(id)) {
    wanted.set(id, Date.now())
    queue.push(id)
    void pump()
  }
  return p
}
async function pump() {
  while (busy < 4 && queue.length) {
    const id = queue.pop()!
    busy++
    const stamp = Date.now()
    api.get(`/modules/${id}/preview`)
      .then((r) => setPreview(id, r.objects.map(clean).filter((o: Obj | null) => !!o).map(settle), r.background, r.groups, stamp))
      .catch(() => { if (!previews.has(id)) previews.set(id, { objects: [], background: 'paper', faded: new Set(), box: EMPTY, stamp }) })
      .finally(() => { busy--; wanted.delete(id); void pump(); for (const w of watchers) w() })
  }
}
export function setPreview(id: string, objects: Obj[], background: string, groups: { id: string; hidden: boolean; faded: boolean }[], stamp = Date.now()) {
  const hidden = new Set(groups.filter((g) => g.hidden).map((g) => g.id))
  const list = objects.filter((o) => !o.group || !hidden.has(o.group)).sort((a, b) => (a.z < b.z ? -1 : a.z > b.z ? 1 : 0))
  const by = new Map(list.map((o) => [o.id, o]))
  const visible = list.filter((o) => o.type !== 'module' || mod(o.module))
  previews.set(id, {
    objects: visible, background, stamp,
    faded: new Set(groups.filter((g) => g.faded).map((g) => g.id)),
    box: boundsOf(visible, (x) => by.get(x)) ?? EMPTY,
  })
}
export function touchPreview(id: string) {
  stale.set(id, Date.now())
  world.set({ touched: { id, at: Date.now() } })
  if (previews.has(id)) for (const w of watchers) w()
}
