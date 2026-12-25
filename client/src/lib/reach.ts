import { assetsOf, newId, placeOf, type Obj, type Out } from '../../../shared/model.ts'
import { loose } from '../engine/board.ts'
import { bare, noCells } from '../engine/table.ts'
import { api } from './api.ts'
import { docs, hrefOf, putBeside } from './docs.ts'
import { ask, oops, say } from './notes.ts'
import { lessonAt, practice } from './practice.ts'
import { homeId, ready, sceneOf, space } from './session.ts'
import { loadTree, mod, world } from './world.ts'

/** Links into places that not everyone can open: telling whoever adds one, asking to be let in, and copies instead of links. */

/** The module one has to be able to open to follow a link. */
const roomOf = (href: string) => {
  const p = placeOf(href)
  return p && (p.object?.startsWith('p:') ? p.object.slice(2) : p.module ?? homeId())
}

const heard = new Map<string, { at: number; out: Promise<Out | null> }>()
/** Who can open `at`, but not the module `to`. Null when there is nobody to speak of. */
export function shutOut(at: string, to: string | null): Promise<Out | null> {
  if (!to || to === at || at === homeId() || (to !== homeId() && !mod(to)) || world.get().me?.guest) return Promise.resolve(null)
  const key = `${at} ${to}`
  const was = heard.get(key)
  if (was && Date.now() - was.at < 20_000) return was.out
  const out = api.get<Out>(`/modules/${at}/shut-out?to=${to === homeId() ? '' : to}`).then((o) => (o.people.length || o.link ? o : null), () => null)
  heard.set(key, { at: Date.now(), out })
  return out
}
export const shutOutOf = (at: string, href: string) => shutOut(at, roomOf(href))

/** “Asha and 2 others” */
export function whoIsOut({ people, link }: Out): string {
  const guests = 'guests with the public link'
  if (!people.length) return `G${guests.slice(1)}`
  const all = [...people.slice(0, 2), ...(people.length > 2 ? [people.length === 3 ? people[2] : `${people.length - 2} others`] : []), ...(link ? [guests] : [])]
  return all.length === 1 ? all[0] : `${all.slice(0, -1).join(', ')} and ${all.at(-1)}`
}

/** Something that can be copied by itself. Whole modules hold more than one can see at a glance, so those are only ever linked. */
export function copiable(href: string): boolean {
  const p = placeOf(href)
  return !!p?.object && !p.object.startsWith('p:') && (!p.module || !!mod(p.module))
}

/** Say who can't follow links that were just added in module `at`. `swap` hears what a copy is called, if one is made instead. */
export async function warn(at: string, hrefs: string[], near: string, swap: (from: string, to: string) => void) {
  const outs = (await Promise.all(hrefs.map((h) => shutOutOf(at, h)))).filter((o): o is Out => !!o)
  if (!outs.length) return
  const all: Out = { people: [...new Set(outs.flatMap((o) => o.people))], link: outs.some((o) => o.link) }
  const [href] = hrefs
  say(`${whoIsOut(all)} can’t open ${hrefs.length > 1 ? 'some of these links' : 'what this leads to'}.`, {
    slow: true, action: hrefs.length === 1 && copiable(href) ? { label: 'Put a copy here', run: () => void copyHere(at, href, near, swap) } : undefined,
  })
}

/** Put a copy of what a link leads to beside whatever holds the link, and lead there instead. Only that one thing: its own links stay links. */
export async function copyHere(at: string, href: string, near: string, swap: (from: string, to: string) => void) {
  const p = placeOf(href)!
  const from = p.module ?? homeId()
  const [source, to] = [sceneOf(from), sceneOf(at)]
  source.kept++
  to.kept++
  try {
    await Promise.all([ready(source, 6000), ready(to, 6000)])
    const o = source.get(p.object!)
    if (!o || o.module || !to.synced) return say('That isn’t there any more.', { bad: true })
    const title = at === homeId() ? 'your home' : `“${mod(at)?.title || 'Untitled'}”`
    if ((await ask({
      title: 'Put a copy here?',
      body: `Everyone who can open ${title} can then see the copy, and those who can edit there can change it. The copy and the original go their own ways from now on.${o.type === 'doc' ? ' Links inside the doc stay links.' : ''}`,
      yes: 'Put a copy here',
    })) === null) return
    const assets = assetsOf(o)
    if (assets.length) await api.post(`/modules/${at}/assets/link`, { assets })
    // A chart brings its numbers when the table it reads from stays behind.
    const [one] = loose([o], source.get)
    const alone: Obj = { ...one, id: newId(), z: to.above(), group: null, holds: null, source: null, page: '', from: null, to: null }
    const made = putBeside(to, near, o.source ? bare({ ...alone, ...noCells({ ...alone, source: o.source }) }) : alone)
    swap(href, hrefOf(at, made.id))
    say('The copy is on the canvas, and the link leads to it now.')
  } catch (e) { oops(e) } finally { source.kept--; to.kept-- }
}

export const CANT = 'You can’t open this'
/** Ask to be let into wherever a link leads. `ref` is the link, or `task:` and the id of a linked task. */
export async function askFor(ref: string) {
  const { shares, me } = world.get()
  // A link into somebody's home has no module that could be shared.
  if (me?.guest || (!ref.startsWith('task:') && !placeOf(ref)?.module)) return say('That isn’t there any more, or it isn’t shared with you.', { bad: true })
  const told = shares.asked.find((a) => a.ref === ref)
  if (told) return say(told.declined ? 'You asked for this, and it was declined.' : 'You asked for this already. You’ll hear once it is decided.')
  const from = docs.get().open?.module ?? space.get().at
  const note = await ask({
    title: CANT, body: 'It isn’t shared with you, or it isn’t there any more. You can ask its owners to let you in. They see who asks, and which module the link is in if they can open that too.',
    yes: 'Ask for access', input: { label: 'A note, if you like', value: '', optional: true },
  })
  if (note === null) return
  if (lessonAt(practice.get().runs, from)) return say('In a real module, its owners would now decide and pick a role for you.')
  try {
    const { open } = await api.post<{ open: boolean }>('/knocks', { ref, from, note })
    await loadTree()
    say(open ? 'You can open that place, but what this leads to isn’t there any more.' : 'Asked. You’ll hear once it is decided.')
  } catch (e) { oops(e) }
}
