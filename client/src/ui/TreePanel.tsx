import { Fragment, useEffect, useMemo, useRef, useState } from 'react'
import { hrefTo, type TreeModule } from '../../../shared/model.ts'
import { freshName } from '../../../shared/names.ts'
import { paint } from '../engine/theme.ts'
import { api } from '../lib/api.ts'
import { door } from '../lib/docs.ts'
import { oops } from '../lib/notes.ts'
import { barred, sendModule } from '../lib/moves.ts'
import { homeId, jump, setOff, space } from '../lib/session.ts'
import { useStore } from '../lib/store.ts'
import { plan, sumOf } from '../lib/tasks.ts'
import { setFocus, world } from '../lib/world.ts'
import { Icon } from './icons.tsx'
import { pickAll, Button, IconButton, Panel } from './kit.tsx'
import { PickBar, usePicks } from './Pick.tsx'
import { sifted } from './Picker.tsx'
import { trashPicked } from './Shares.tsx'

/** Drag a row onto another one, or onto the path or the logo, to move the module there. */
function dragRow(e: React.PointerEvent<HTMLElement>, m: TreeModule) {
  if (e.button || e.pointerType === 'touch') return
  const from = { x: e.clientX, y: e.clientY }
  let chip: HTMLElement | null = null
  let over: HTMLElement | null = null
  let page = false
  const aim = (el: HTMLElement | null, no = false) => {
    if (over) delete over.dataset.aim
    over = el
    if (el) el.dataset.aim = no ? 'no' : 'yes'
  }
  const move = (p: PointerEvent) => {
    if (!chip) {
      if (Math.hypot(p.clientX - from.x, p.clientY - from.y) < 6) return
      chip = Object.assign(document.createElement('div'), { className: 'panel dragged', textContent: m.title })
      document.body.append(chip)
    }
    page = !!door.take && !!document.elementFromPoint(p.clientX, p.clientY)?.closest('[data-doc]')
    door.over?.(page ? { x: p.clientX, y: p.clientY } : null)
    chip.style.visibility = page ? 'hidden' : ''
    chip.style.translate = `${p.clientX + 12}px ${p.clientY + 10}px`
    const el = document.elementFromPoint(p.clientX, p.clientY)?.closest<HTMLElement>('[data-level]') ?? null
    const to = el?.dataset.level
    if (!to || to === m.id || to === (m.parentId ?? homeId())) return aim(null)
    aim(el, barred([m.id], to) !== null)
  }
  const done = (p: Event) => {
    ac.abort()
    if (!chip) return
    chip.remove()
    // The click that follows a drag isn't a click on the row.
    addEventListener('click', (c) => { c.stopPropagation(); c.preventDefault() }, { capture: true, once: true, signal: AbortSignal.timeout(60) })
    const to = p.type === 'pointerup' ? over?.dataset.level : undefined
    aim(null)
    door.over?.(null)
    if (page && p instanceof PointerEvent && p.type === 'pointerup') door.take?.([{ href: hrefTo({ module: m.id, object: null }) }], { x: p.clientX, y: p.clientY }, p.shiftKey)
    else if (to) void sendModule(m.id, to)
  }
  const ac = new AbortController()
  addEventListener('pointermove', move, { signal: ac.signal })
  addEventListener('pointerup', done, { signal: ac.signal })
  addEventListener('pointercancel', done, { signal: ac.signal })
  addEventListener('keydown', (k) => { if (k.key === 'Escape') { k.stopPropagation(); done(k) } }, { signal: ac.signal, capture: true })
}

/** How much of the plan in a module is done, everything nested in it included. */
function Done({ id }: { id: string }) {
  const s = useStore(plan, () => sumOf(id))
  return s ? <small className={`tally ${s.done === s.all ? 'all' : ''}`} data-tip={`${s.done} of ${s.all} done`}>{s.done}/{s.all}</small> : null
}

/**
 * Every module laid out flat. Ticking modules builds a focus group: the canvas
 * then shows only those, the way down to them, and what is inside them.
 */
export function TreePanel({ close }: { close: () => void }) {
  const { tree, focus, focusGroups, me } = useStore(world, (v) => v)
  const at = useStore(space, (v) => v.at)
  const [find, setFind] = useState('')
  const [shut, setShut] = useState<Set<string>>(new Set())
  const [name, setName] = useState('')
  const [seek, setSeek] = useState('')
  const saved = sifted(focusGroups.map((g) => ({ g, label: g.name })), focusGroups.length > 5 ? seek : '').map((x) => x.g)

  const { list: rows, on } = useMemo(() => {
    const kids = new Map<string | null, TreeModule[]>()
    for (const t of tree) kids.set(t.parentId, [...(kids.get(t.parentId) ?? []), t])
    const q = find.trim().toLowerCase()
    const out: { m: TreeModule; rails: boolean[]; last: boolean; kids: number }[] = []
    const go = (parent: string | null, rails: boolean[]) => {
      const list = kids.get(parent) ?? []
      list.forEach((m, i) => {
        const last = i === list.length - 1
        const n = kids.get(m.id)?.length ?? 0
        if (!q || m.title.toLowerCase().includes(q)) out.push({ m, rails: q ? [] : rails, last, kids: n })
        if (q || !shut.has(m.id)) go(m.id, [...rails, !last])
      })
    }
    const top = kids.get(null) ?? []
    kids.set(null, top.filter((t) => !t.off))
    go(null, [])
    const on = out.length
    kids.set(null, top.filter((t) => t.off))
    go(null, [])
    return { list: out, on }
  }, [tree, find, shut])

  // Open where you are.
  const list = useRef<HTMLDivElement>(null)
  useEffect(() => { list.current?.querySelector('.here')?.scrollIntoView({ block: 'center' }) }, [at])

  const flip = (set: Set<string>, id: string) => { const n = new Set(set); if (!n.delete(id)) n.add(id); return n }
  const picks = usePicks(rows.map((r) => r.m), (m) => m.id, undefined, focus?.modules)
  const { ids: picked, setIds: setPicked } = picks
  const tops = picks.list.filter((m) => !m.parentId)
  useEffect(() => {
    // While focused, ticking changes the focus as you go.
    const f = world.get().focus
    if (f && !(f.modules.size === picked.size && [...picked].every((id) => f.modules.has(id)))) setFocus('Focus', [...picked])
  }, [picked])
  const suggest = () => setName(freshName(world.get().focusGroups.map((g) => g.name)))
  useEffect(() => { if (picked.size) suggest() }, [picked.size > 0])
  const save = async () => {
    await api.post('/focus', { name, modules: [...picked] })
    world.set({ focusGroups: await api.get('/focus') })
    setFocus(name, [...picked])
    suggest()
  }

  return (
    <Panel className="side tree" label="Module tree">
      <header><h2>Tree</h2><small>{tree.length}</small><IconButton icon="close" label="Close" size={16} onClick={close} /></header>
      <label className="search"><Icon name="search" size={16} /><input placeholder="Find a module" aria-label="Find a module" value={find} onChange={(e) => setFind(e.target.value)} /></label>
      {rows.length > 1 && !me?.guest && (
        <PickBar picks={picks}>
          {tops.length > 0 && <IconButton icon={tops.every((m) => m.off) ? 'eye' : 'eyeOff'} label={tops.every((m) => m.off) ? 'Put on my canvas' : 'Take off my canvas'} size={17} onClick={() => { const back = tops.every((m) => m.off); void setOff(tops.filter((m) => m.off === back).map((m) => m.id), !back) }} />}
          {picks.list.some((m) => m.canDelete) && <IconButton icon="trash" label="Move to trash" size={17} onClick={() => void trashPicked(picks)} />}
        </PickBar>
      )}
      <div ref={list} className="rows" role="tree">
        {rows.map(({ m, rails, last, kids }, i) => (
          <Fragment key={m.id}>
          {i === on && <h3 className="apart">Off your canvas</h3>}
          <div role="treeitem" aria-selected={m.id === at} aria-level={rails.length + 1} data-level={m.id} className={`node ${m.id === at ? 'here' : ''} ${focus && !focus.shown.has(m.id) ? 'dim' : ''}`}>
            {rails.map((r, i) => <i key={i} className={`rail ${i === rails.length - 1 ? (last ? 'end' : 'tee') : r ? 'on' : ''}`} />)}
            {kids > 0 && !find
              ? <button type="button" className="twist" aria-label={shut.has(m.id) ? 'Expand' : 'Collapse'} onClick={() => setShut(flip(shut, m.id))}><Icon name={shut.has(m.id) ? 'right' : 'down'} size={12} /></button>
              : <span className="twist" />}
            <button type="button" className="open" onPointerDown={(e) => dragRow(e, m)} onClick={() => void jump(m.id)}>
              <b style={{ background: paint(m.color) }} />
              <span>{m.title}</span>
              {m.private && <Icon name="lock" size={13} />}
              {m.linked && <Icon name="globe" size={13} />}
              {m.snapshot && <Icon name="camera" size={13} />}
              {m.waiting > 0 && <em>{m.waiting}</em>}
              <Done id={m.id} />
            </button>
            {picks.box(m, m.title)}
          </div>
          </Fragment>
        ))}
        {!rows.length && <p className="hint">{find ? 'No module by that name.' : 'No modules yet. Press M and drag on the canvas to make one.'}</p>}
      </div>
      <footer>
        {picked.size > 0 && !focus && <Button kind="main" icon="focus" onClick={() => setFocus('Focus', [...picked])}>Focus on {picked.size}</Button>}
        {focus && <Button icon="close" onClick={() => { world.set({ focus: null }); setPicked(new Set()) }}>Show everything</Button>}
        {picked.size > 0 && !me?.guest && (
          <form className="row tight" onSubmit={(e) => { e.preventDefault(); if (name.trim()) void save().catch(oops) }}>
            <input placeholder="Name this focus group" aria-label="Focus group name" maxLength={60} value={name} onMouseDown={pickAll} onChange={(e) => setName(e.target.value)} />
            <Button type="submit" disabled={!name.trim()}>Save</Button>
          </form>
        )}
        {focusGroups.length > 5 && <label className="search"><Icon name="search" size={16} /><input placeholder={`Find one of ${focusGroups.length} focus groups`} aria-label="Find a focus group" value={seek} onChange={(e) => setSeek(e.target.value)} onKeyDown={(e) => { if (e.key === 'Escape' && seek) { e.stopPropagation(); setSeek('') } }} /></label>}
        {focusGroups.length > 0 && (
          <div className="chips many">
            {saved.map((g) => (
              <span key={g.id} className={`chip ${focus?.name === g.name ? 'on' : ''}`}>
                <button type="button" onClick={() => { setFocus(g.name, g.modules); setPicked(new Set(g.modules)) }}>{g.name}</button>
                <button type="button" aria-label={`Delete ${g.name}`} onClick={() => void api.del(`/focus/${g.id}`).then(() => world.set({ focusGroups: focusGroups.filter((x) => x.id !== g.id) })).catch(oops)}><Icon name="close" size={11} /></button>
              </span>
            ))}
            {!saved.length && <p className="hint">No focus group by that name.</p>}
          </div>
        )}
        {!picked.size && !focus && !focusGroups.length && <p className="hint">Tick modules to focus on just those, or to tidy up several at once.</p>}
      </footer>
    </Panel>
  )
}
