import { useState } from 'react'
import type { Group, Obj } from '../../../shared/model.ts'
import type { Board } from '../engine/board.ts'
import { group, wrap } from '../lib/session.ts'
import { oops } from '../lib/notes.ts'
import { useStore } from '../lib/store.ts'
import { mod } from '../lib/world.ts'
import { Icon, type IconName } from './icons.tsx'
import { pickAll, Button, IconButton, Panel, Segments } from './kit.tsx'
import { sifted } from './Picker.tsx'
import { PickBar, usePicks } from './Pick.tsx'

const LOOKS: Partial<Record<Obj['type'], [IconName, string]>> = {
  rect: ['rect', 'Rectangle'], ellipse: ['ellipse', 'Ellipse'], diamond: ['diamond', 'Diamond'], draw: ['pencil', 'Drawing'], link: ['link', 'Connector'],
  text: ['text', 'Text'], note: ['note', 'Note'], image: ['image', 'Picture'], module: ['module', 'Module'],
  doc: ['doc', 'Riftdoc'], table: ['table', 'Table'], list: ['checklist', 'Checklist'], chart: ['chart', 'Chart'],
}
export const labelOf = (o: Obj) => (o.type === 'module' ? mod(o.module)?.title : o.text.trim().split('\n')[0].slice(0, 40)) || (o.type === 'draw' && o.closed ? 'Boundary' : LOOKS[o.type]![1])

type Look = 'all' | 'faded' | 'locked' | 'hidden'
const LOOK: { value: Look; label: string }[] = [{ value: 'all', label: 'All' }, { value: 'faded', label: 'Faded' }, { value: 'locked', label: 'Locked' }, { value: 'hidden', label: 'Hidden' }]

/** Groups are the second kind of layer: things that hide, lock or fade together. */
export function GroupsPanel({ board, close }: { board: Board; close: () => void }) {
  const sel = useStore(board.ui, (v) => v.sel)
  useStore(board.ui, (v) => v.tick)
  const [open, setOpen] = useState<string | null>(null)
  const s = board.scene
  const [find, setFind] = useState('')
  const [show, setShow] = useState<Look>('all')
  const all = [...s.groups.values()]
  // The one way to narrow the list that stopped making sense lets go by itself.
  const looks = LOOK.filter((l) => l.value === 'all' || all.some((g) => g[l.value as 'faded']))
  const look = looks.some((l) => l.value === show) ? show : 'all'
  const groups = sifted(all.filter((g) => look === 'all' || g[look]).map((g) => ({ g, label: g.name })), find).map((x) => x.g)
  const picks = usePicks(groups, (g) => g.id)
  const members = (g: Group) => s.all().filter((o) => o.group === g.id).reverse()
  const set = (g: Group, p: Partial<Group>) => s.setGroup({ ...g, ...p })
  const edit = board.canEdit
  /** Turn something on for every picked group, or off once they all have it. */
  const toggle = (icon: IconName, onIcon: IconName, k: 'faded' | 'locked' | 'hidden', label: string, undo: string) => {
    const on = picks.list.every((g) => g[k])
    return <IconButton icon={on ? onIcon : icon} label={on ? undo : label} on={on} size={17} onClick={() => s.setGroup(...picks.list.map((g) => ({ ...g, [k]: !on })))} />
  }
  const inPicked = () => picks.list.flatMap(members).map((o) => o.id)
  return (
    <Panel className="side right" from="right" label="Groups">
      <header><h2>Groups</h2><small>{groups.length < all.length ? `${groups.length} of ${all.length}` : all.length || ''}</small><IconButton icon="close" label="Close" size={16} onClick={close} /></header>
      {all.length > 1 && <label className="search"><Icon name="search" size={16} /><input placeholder="Find a group" aria-label="Find a group" value={find} onChange={(e) => setFind(e.target.value)} onKeyDown={(e) => { if (e.key === 'Escape' && find) { e.stopPropagation(); setFind('') } }} /></label>}
      {all.length > 5 && looks.length > 1 && <Segments label="Show" value={look} onChange={setShow} options={looks} />}
      {all.length > 0 && !groups.length && <p className="hint">No group by that name.</p>}
      {!all.length && <p className="hint">Select a few objects and group them. A group can be faded back, locked or hidden as one, or stand alone while the rest fades.</p>}
      {all.length > 1 && (
        <PickBar picks={picks}>
          <IconButton icon="select" label="Select on the canvas" size={17} onClick={() => board.select(inPicked().filter((id) => s.usable(s.get(id)!)))} />
          <IconButton icon="spot" label="Fade the rest" size={17} onClick={() => s.fadeRest({ ids: inPicked(), name: picks.list.length === 1 ? picks.list[0].name : `${picks.list.length} groups` })} />
          {edit && toggle('fade', 'fade', 'faded', 'Fade back', 'Bring forward')}
          {edit && toggle('unlock', 'lock', 'locked', 'Lock', 'Unlock')}
          {edit && toggle('eye', 'eyeOff', 'hidden', 'Hide', 'Show')}
          {edit && picks.list.length > 1 && <IconButton icon="groups" label="Make them one group" size={17} onClick={() => { const [first] = picks.list; s.group(first, inPicked()); picks.clear() }} />}
          {edit && <IconButton icon="minus" label="Ungroup" size={17} onClick={() => { s.ungroup(...picks.list.map((g) => g.id)); picks.clear() }} />}
        </PickBar>
      )}
      <ul className="list">
        {groups.map((g) => {
          const list = members(g)
          return (
            <li key={g.id} className={`${g.hidden ? 'off' : ''} ${all.length > 1 && picks.has(g) ? 'picked' : ''}`}>
              <div className="item">
                {all.length > 1 && picks.box(g, g.name)}
                <IconButton icon={open === g.id ? 'down' : 'right'} label={open === g.id ? 'Collapse' : 'Expand'} size={14} onClick={() => setOpen(open === g.id ? null : g.id)} />
                <input className="name" aria-label="Group name" defaultValue={g.name} key={g.name} readOnly={!edit} onMouseDown={pickAll} onFocus={() => board.select(list.filter(s.usable).map((o) => o.id))} onBlur={(e) => { const v = e.target.value.trim(); if (v && v !== g.name) set(g, { name: v }) }} onKeyDown={(e) => { if (e.key === 'Enter' || e.key === 'Escape') { e.stopPropagation(); e.currentTarget.blur() } }} />
                <small>{list.length}</small>
                <IconButton icon="spot" label={s.rest?.group === g.id ? 'Show the rest' : 'Fade the rest'} on={s.rest?.group === g.id} size={17} onClick={() => s.fadeRest(s.rest?.group === g.id ? null : { group: g.id, name: g.name })} />
                <IconButton icon="fade" label={g.faded ? 'Bring forward' : 'Fade back'} on={g.faded} size={17} disabled={!edit} onClick={() => set(g, { faded: !g.faded })} />
                <IconButton icon={g.locked ? 'lock' : 'unlock'} label={g.locked ? 'Unlock' : 'Lock'} on={g.locked} size={17} disabled={!edit} onClick={() => set(g, { locked: !g.locked })} />
                <IconButton icon={g.hidden ? 'eyeOff' : 'eye'} label={g.hidden ? 'Show' : 'Hide'} on={g.hidden} size={17} disabled={!edit} onClick={() => set(g, { hidden: !g.hidden })} />
              </div>
              {open === g.id && (
                <div className="kids">
                  {list.map((o) => (
                    <button type="button" key={o.id} className={sel.includes(o.id) ? 'on' : ''} disabled={!s.usable(o)} onClick={() => board.select([o.id])}><Icon name={LOOKS[o.type]![0]} size={15} />{labelOf(o)}</button>
                  ))}
                  {edit && (
                    <div className="row tight">
                      <Button kind="quiet" icon="module" onClick={() => void wrap(list).catch(oops)}>Make module</Button>
                      <Button kind="quiet" onClick={() => s.ungroup(g.id)}>Ungroup</Button>
                    </div>
                  )}
                </div>
              )}
            </li>
          )
        })}
      </ul>
      <div className="row tight">
        {edit && <Button icon="plus" disabled={!sel.length} onClick={group}>Group selection</Button>}
        <Button icon="spot" className={s.rest ? 'on' : ''} aria-pressed={!!s.rest} disabled={!sel.length && !s.rest} onClick={board.fadeRest}>{s.rest ? 'Show the rest' : 'Fade the rest'}</Button>
      </div>
    </Panel>
  )
}
