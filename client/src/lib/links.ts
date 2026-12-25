import { cleanHref, hrefTo, placeOf, titleOf, type Obj, type Place } from '../../../shared/model.ts'
import { copy } from './copy.ts'
import { docs, isDoc, openDoc, spotAt } from './docs.ts'
import { homeId, openScene, space } from './session.ts'
import { pathIn, SITE } from './site.ts'
import { warn } from './reach.ts'
import { visit } from './trail.ts'
import { mod, preview } from './world.ts'

/** Links on objects: reading what someone typed, saying where one leads, and going there. */

/** An address as typed or pasted. `sure` takes only what is written out in full, not just "example.com". */
export function readLink(raw: string, sure = false): string | null {
  const text = raw.trim()
  if (!text || /\s/.test(text)) return null
  if (/^(https?:\/\/|mailto:)./i.test(text)) {
    const u = URL.parse(text)
    const p = placeOf(pathIn(u) ?? '')
    return p ? hrefTo(p) : cleanHref(text)
  }
  if (sure) return null
  if (/^[^@/]+@[^@/]+\.[^@/.]+$/.test(text)) return cleanHref(`mailto:${text}`)
  if (/^(localhost(:\d+)?|\d+(\.\d+){3}(:\d+)?)(\/.*)?$/.test(text)) return cleanHref(`http://${text}`)
  return /^([\w-]+\.)+[a-z]{2,}(:\d+)?([/?#].*)?$/i.test(text) ? cleanHref(`https://${text}`) : null
}

const nameOf = (o: Obj | undefined) => o && (o.type === 'module' ? mod(o.module)?.title : o.text.trim().split('\n')[0])
const cut = (t: string, n: number) => (t.length > n ? `${t.slice(0, n - 1)}…` : t)
/** Where a link leads, in words. Never names a place this person can't open. */
export function leadsTo(href: string): string {
  const p = placeOf(href)
  if (!p) return cut(href.replace(/^(https?:\/\/(www\.)?|mailto:)/, '').replace(/\/$/, ''), 46)
  const id = p.module ?? homeId()
  const home = id === homeId()
  if (!home && !mod(id)) return 'A place you can’t open'
  const place = home ? 'Home' : mod(id)!.title
  if (!p.object) return cut(place, 46)
  const s = space.get().board?.scene
  const name = nameOf(s?.id === id ? s.get(p.object) : home ? undefined : preview(id)?.objects.find((o) => o.id === p.object))
  if (s?.id === id) return name ? cut(name, 46) : 'Something on this canvas'
  return name ? `${cut(name, 28)}, in ${cut(place, 24)}` : `Something in ${cut(place, 30)}`
}

/**
 * What a place is called, for whoever is here. `shut`: they can't open it, so all they hear is
 * that there is something. `wait`: the canvas it is on hasn't arrived yet.
 */
export function callPlace(href: string): { name: string; state: 'open' | 'shut' | 'wait' } {
  const p = placeOf(href)
  const shut = { name: 'Something you can’t open', state: 'shut' as const }
  if (!p) return shut
  const id = p.module ?? homeId()
  const home = id === homeId()
  const card = p.object?.startsWith('p:') ? p.object.slice(2) : p.object ? null : id
  if (card) { const t = card === homeId() ? 'Home' : mod(card)?.title; return t === undefined ? shut : { name: t || 'Untitled', state: 'open' } }
  if (!home && !mod(id)) return shut
  const s = openScene(id)
  const seen = s?.synced ? s.all() : home ? undefined : preview(id)?.objects
  const o = seen?.find((x) => x.id === p.object)
  if (o) return o.module && !mod(o.module) ? shut : { name: (o.module ? mod(o.module)!.title : titleOf(o, 80)) || 'Untitled', state: 'open' }
  const doc = docs.get().pages.find((d) => d.module === id && d.object === p.object)
  if (doc) return { name: doc.title || 'Untitled', state: 'open' }
  if (!seen) return { name: '…', state: 'wait' }
  // Without a module it is in the home of whoever wrote it, which may be somebody else's.
  return p.module ? { name: `Something in ${cut(mod(id)!.title, 30)}`, state: 'open' } : shut
}

export function followLink(href: string) {
  const p = placeOf(href)
  if (p) {
    const s = spotAt(href)
    // A doc opens where the reader is. The canvas only has to come into view for other things.
    if (s && docs.get().open && isDoc(s)) return openDoc(s)
    if (docs.get().full && callPlace(href).state !== 'shut') docs.set({ full: false })
    return void visit(p)
  }
  const a = Object.assign(document.createElement('a'), { href, rel: 'noopener noreferrer' })
  if (!href.startsWith('mailto:')) a.target = '_blank'
  a.click()
}

/** A module card stands for its module, so that is where its link goes. */
export function copyLinkTo(o: Obj) {
  const at = space.get().board!.scene.id
  const p: Place = o.module ? { module: o.module, object: null } : { module: at === homeId() ? null : at, object: o.id }
  void copy(SITE + hrefTo(p), p.module ? 'Link copied. Paste it on another object to connect the two.' : 'Link copied. It leads into your home, so it only works for you.')
}

export function setLink(ids: string[], href: string | null) {
  const b = space.get().board!
  const { scene } = b
  const lead = (list: string[], href: string | null) => scene.patch(Object.fromEntries(list.map((id) => [id, { href }])))
  ids = ids.filter((id) => scene.get(id))
  lead(ids, href)
  if (href && ids.length) void warn(scene.id, [href], ids[0], (from, to) => lead(ids.filter((id) => scene.get(id)?.href === from), to))
}
