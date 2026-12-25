import { DEFAULTS, hrefTo, newId, newSeed, placeOf, titleOf, type DocPage, type Obj, type Place } from '../../../shared/model.ts'
import { wordsOf } from '../../../shared/body.ts'
import { freshName } from '../../../shared/names.ts'
import { grow, meets, type Pt } from '../engine/geom.ts'
import type { Scene } from '../engine/scene.ts'
import { settle } from '../engine/table.ts'
import { api } from './api.ts'
import { callPlace } from './links.ts'
import { oops, say } from './notes.ts'
import { homeId, ready, sceneOf, space } from './session.ts'
import { Store } from './store.ts'
import { childrenOf, mod, world } from './world.ts'

/** Riftdocs: which there are, which one is open and how, and what goes between a doc and its canvas. */
export type Mode = 'rich' | 'edit' | 'view'
export type Spot = { module: string; object: string }
const WIDE = 'rift-doc-width'
export const docs = new Store({
  pages: [] as DocPage[],
  open: null as Spot | null,
  /** Reading a module like a book: its docs, then those of what is nested in it. */
  book: null as string | null,
  mode: 'rich' as Mode,
  /** Covers the canvas, rather than sitting beside it. */
  full: false,
  /** The part of the window a doc takes beside the canvas. */
  wide: Math.min(0.75, Math.max(0.25, Number(localStorage.getItem(WIDE)) || 0.5)),
  /** The title of a fresh doc, ready to type over. */
  naming: null as string | null,
  /** A mention in the open doc that a notice led to. */
  seek: null as string | null,
})
export const setWide = (wide: number) => { docs.set({ wide: Math.min(0.75, Math.max(0.25, wide)) }); localStorage.setItem(WIDE, String(docs.get().wide)) }
/** Below this there is no room for both, so a doc always covers the canvas. */
export const BESIDE = 860

/** How addresses name a canvas: one's own home has no name. */
export const placeIn = (s: Spot): Place => ({ module: s.module === homeId() ? null : s.module, object: s.object })
export const hrefOf = (module: string, object: string) => hrefTo(object.startsWith('p:') ? { module: object.slice(2), object: null } : placeIn({ module, object }))
export const spotAt = (href: string): Spot | null => { const p = placeOf(href); return p?.object ? { module: p.module ?? homeId(), object: p.object } : null }
export const mayWrite = (module: string) => module === homeId() || !!mod(module)?.canEdit
const same = (a: Spot | null, b: Spot | null) => a?.module === b?.module && a?.object === b?.object
export const isDoc = (s: Spot) => {
  const b = space.get().board
  return b?.scene.id === s.module && b.scene.synced ? b.scene.get(s.object)?.type === 'doc' : docs.get().pages.some((p) => same(p, s))
}

export function openDoc(s: Spot, how: { mode?: Mode; book?: string | null; full?: boolean; naming?: boolean } = {}) {
  const now = docs.get()
  const mode = how.mode ?? (now.open || how.book ? now.mode : 'rich')
  // Its bars and panels would only be in the way while it is read or written.
  const b = space.get().board
  if (b?.scene.id === s.module && b.ui.get().sel.length === 1 && b.ui.get().sel[0] === s.object) b.select([])
  docs.set({ open: s, book: how.book === undefined ? now.book : how.book, mode, ...(how.full === undefined ? {} : { full: how.full }), naming: how.naming ? s.object : null })
}
export const closeDoc = () => docs.set({ open: null, book: null, full: false, naming: null })

// ── The list ─────────────────────────────────────────────────────────────────

export const loadPages = () => api.get<DocPage[]>('/docs').then((pages) => { if (JSON.stringify(pages) !== JSON.stringify(docs.get().pages)) docs.set({ pages }) }).catch(() => {})
let soon: ReturnType<typeof setTimeout> | undefined
/** Something was saved in a module; it may have been a doc. */
export function pagesChanged() { clearTimeout(soon); soon = setTimeout(loadPages, 700) }

const order = (a: DocPage, b: DocPage) => (a.page && b.page ? (a.page < b.page ? -1 : a.page > b.page ? 1 : 0) : a.page ? -1 : b.page ? 1 : 0) || a.made - b.made
/** The docs on one canvas, in order. The open canvas knows best what is on it. */
export function pagesOf(module: string): DocPage[] {
  const all = docs.get().pages.filter((p) => p.module === module)
  const s = space.get().board?.scene
  if (s?.id !== module || !s.synced) return all.sort(order)
  return s.all().filter((o) => o.type === 'doc').map((o): DocPage => ({
    module, object: o.id, title: o.text.trim(), words: wordsOf(o.body, 160, (h) => callPlace(h).name), page: o.page, made: all.find((p) => p.object === o.id)?.made ?? Infinity,
  })).sort(order)
}
export type Chapter = { module: string; title: string; depth: number; pages: DocPage[] }
/** A module as a book: its own docs first, then a chapter for each nested module that has any in it. */
export function bookOf(module: string): Chapter[] {
  const out: Chapter[] = [{ module, title: module === homeId() ? 'Home' : mod(module)?.title ?? '', depth: 0, pages: pagesOf(module) }]
  const go = (parent: string | null, depth: number) => {
    for (const m of childrenOf(parent)) {
      if (m.off) continue
      const at = out.length
      out.push({ module: m.id, title: m.title, depth, pages: pagesOf(m.id) })
      go(m.id, depth + 1)
      if (!out[at].pages.length && out.length === at + 1) out.pop()
    }
  }
  go(module === homeId() ? null : module, 1)
  return out
}
/** Drag a doc before or after another one of the same module. */
export async function movePage(module: string, object: string, to: number) {
  const s = sceneOf(module)
  await ready(s, 4000)
  if (!s.synced || !mayWrite(module)) return
  const list = pagesOf(module)
  const from = list.findIndex((p) => p.object === object)
  const rest = list.filter((p) => p.object !== object)
  const at = to > from ? to - 1 : to
  if (from < 0 || at === from) return
  if (rest.every((p) => p.page)) s.patch({ [object]: { page: s.keys(rest[at - 1]?.page ?? null, rest[at]?.page ?? null, 1)[0] } })
  else {
    // The first time, everyone gets a number.
    rest.splice(at, 0, list[from])
    const keys = s.keys(null, null, rest.length)
    s.patch(Object.fromEntries(rest.map((p, i) => [p.object, { page: keys[i] }])))
  }
  docs.set((v) => ({ pages: [...v.pages] }))
}

// ── Between a doc and its canvas ─────────────────────────────────────────────

/** Put something new on a doc's own canvas, beside the doc. */
export function putBeside(s: Scene, doc: string, o: Partial<Obj> & Pick<Obj, 'type'>): Obj {
  const d = s.get(doc)
  const n = settle({ ...DEFAULTS, id: newId(), seed: newSeed(), z: s.above(), fill: 'none', align: 'left', x: 0, y: 0, w: 1, h: 1, ...o } as Obj)
  const at = { x: d ? d.x + d.w + 40 : 0, y: d?.y ?? 0, w: n.w, h: n.h }
  const taken = s.all().filter((x) => x.type !== 'link' && s.presence(x) > 0).map((x) => grow(x, 20))
  for (let hit, i = 0; i < 200 && (hit = taken.find((b) => meets(b, at))); i++) at.y = hit.y + hit.h + 1
  s.put([{ ...n, x: at.x, y: at.y }])
  return s.get(n.id)!
}
/** What to call something in a link to it. */
export function nameAt(module: string, object: string | null): string {
  if (!object || object.startsWith('p:')) return mod(object ? object.slice(2) : module)?.title ?? (module === homeId() ? 'Home' : 'A module')
  const o = sceneOf(module).get(object)
  return o ? (o.type === 'module' ? mod(o.module)?.title ?? 'A module' : titleOf(o, 80)) : docs.get().pages.find((p) => p.module === module && p.object === object)?.title || 'Something in Rift'
}

/** The open doc takes things that are dragged onto it. It says where they would go, and takes them. */
export type Taken = { href: string }
export const door: { over?: (at: Pt | null) => void; take?: (list: Taken[], at: Pt, show: boolean) => void } = {}
export function intoDoc(module: string, ids: string[], at: Pt, show: boolean) {
  door.over?.(null)
  const s = sceneOf(module)
  const list = ids.map((id) => s.get(id)).filter((o): o is Obj => !!o && o.type !== 'link' && !same({ module, object: o.id }, docs.get().open))
  if (!list.length) return
  door.take?.(list.map((o) => ({ href: hrefOf(module, o.id) })), at, show)
}

/** A doc made from a file or from scratch, on the open canvas. */
/** A name for a new doc on this canvas. */
export const docName = (s: Scene) => freshName(s.all().filter((o) => o.type === 'doc').map((o) => o.text))
export async function addDoc(at: Pt | null = null, more: Partial<Obj> = {}, open = true) {
  const b = space.get().board
  if (!b?.canEdit) return
  const o = b.addDoc(at, { text: docName(b.scene), ...more })
  if (open) openDoc({ module: b.scene.id, object: o.id }, { mode: 'rich', book: null, naming: !more.body })
}
export async function readDocs(files: File[], at: Pt) {
  const { fromMarkdown } = await import('../doc/files.ts')
  for (const [i, f] of files.entries()) await fromMarkdown(await f.text(), f.name, { x: at.x + i * 400, y: at.y }).catch(oops)
}
export async function saveDoc(s: Spot) {
  const { toMarkdown } = await import('../doc/files.ts')
  await toMarkdown(s).catch(oops)
}

/** The open doc went away or moved to another canvas: follow it, or say so. */
export async function chaseDoc(s: Spot) {
  const now = await api.get<Place>(`/where?module=${encodeURIComponent(s.module === homeId() ? '' : s.module)}&object=${encodeURIComponent(s.object)}`).catch(() => null)
  if (!same(docs.get().open, s)) return
  const to = now?.object ? { module: now.module ?? homeId(), object: now.object } : null
  if (to && !same(to, s)) return docs.set({ open: to })
  if (!to) { closeDoc(); say('That doc isn’t there any more, or it isn’t shared with you.') }
}
/** Whoever is signed in has a list of their own. */
export function startDocs() {
  void loadPages()
  // Fetched once nothing else is going on, so that the first doc opens at once too.
  setTimeout(() => void import('../doc/DocPane.tsx').catch(() => {}), 2500)
  let seen = world.get().touched
  let tree = world.get().tree
  return world.on(() => {
    const v = world.get()
    if (v.touched !== seen) { seen = v.touched; pagesChanged() }
    if (v.tree !== tree) { tree = v.tree; pagesChanged() }
  })
}
