import type { Board } from '../engine/board.ts'
import type { Scene } from '../engine/scene.ts'
import { docs, hrefOf, nameAt } from '../lib/docs.ts'
import { leadsTo, readLink, setLink } from '../lib/links.ts'
import { hrefTo, placeOf } from '../../../shared/model.ts'
import { homeId } from '../lib/session.ts'
import { useStore } from '../lib/store.ts'
import { pathTo, world } from '../lib/world.ts'
import { Finder, type Hit } from './Finder.tsx'
import { labelOf } from './GroupsPanel.tsx'
import { Button } from './kit.tsx'
import { byName } from './Picker.tsx'
import { matching } from './QuickOpen.tsx'
import { LeftOut } from './Shut.tsx'

/** Everything a link can lead to: what is on a canvas first, then modules. Or an address, as it is typed. */
export function targets(s: Scene, to: (href: string) => () => void, skip: string[] = []): (q: string) => Hit[] {
  const { tree } = world.get()
  const here = s.id === homeId() ? null : s.id
  const places: Hit[] = [
    ...[...tree].sort((a, b) => +(b.parentId === here) - +(a.parentId === here) || byName((t: typeof a) => t.title)(a, b)).map((t): Hit => ({ key: t.id, icon: 'module', label: t.title, hint: pathTo(t.id).slice(0, -1).map((p) => p.title).join(' / '), run: to(hrefTo({ module: t.id, object: null })) })),
    ...s.all().filter((o) => !o.module && (o.text.trim() || o.type === 'doc') && !skip.includes(o.id) && s.presence(o) > 0)
      .map((o): Hit => ({ key: o.id, icon: o.type === 'doc' ? 'doc' : 'spot', label: labelOf(o), hint: 'On this canvas', run: to(hrefTo({ module: here, object: o.id })) })),
    ...docs.get().pages.filter((p) => p.module !== s.id && p.title && !skip.includes(p.object))
      .map((p): Hit => ({ key: p.object, icon: 'doc', label: p.title, hint: nameAt(p.module, null), run: to(hrefOf(p.module, p.object)) })),
  ]
  return (q) => {
    const href = readLink(q)
    return href ? [{ key: 'to', icon: placeOf(href) ? 'spot' : 'globe', label: leadsTo(href), hint: 'Link to this', run: to(href) }] : matching(places, q)
  }
}

/** Give objects a link: type or paste an address, or pick a module or something on this canvas. */
export function LinkDialog({ board, ids, close }: { board: Board; ids: string[]; close: () => void }) {
  useStore(world, (v) => v.tree)
  const s = board.scene
  const now = ids.map((id) => s.get(id)?.href).find(Boolean) ?? null
  const hits = targets(s, (href) => () => setLink(ids, href), ids)
  return (
    <Finder title="Link to" placeholder="Paste an address, or find a module or object" icon="chain" value={now && !placeOf(now) ? now : ''} hits={hits}
      empty="No address, module or object like that." close={close}>
      {now && (
        <div className="row leads">
          <span>Leads to <b>{leadsTo(now)}</b></span>
          <Button kind="quiet" icon="trash" onClick={() => { setLink(ids, null); close() }}>Remove link</Button>
        </div>
      )}
      {now && <LeftOut at={s.id} href={now} near={ids[0]} swap={(from, to) => setLink(ids.filter((id) => s.get(id)?.href === from), to)} />}
    </Finder>
  )
}
