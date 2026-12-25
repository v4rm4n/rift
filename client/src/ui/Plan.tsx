import { m } from 'motion/react'
import { useEffect, useMemo, useRef, useState } from 'react'
import { freshName } from '../../../shared/names.ts'
import { DEFAULTS, NO_FILTER, newId, newSeed, PLAN, daysBetween, SPRINTS, STATES, TASK, type PlanRecord, type Sprint, type Task, type TaskFilter, type Thread } from '../../../shared/model.ts'
import { fitText } from '../engine/text.ts'
import { api } from '../lib/api.ts'
import { dayOf, endOf, shortDay, spanName, startOf, today, within } from '../lib/days.ts'
import { ask, oops } from '../lib/notes.ts'
import { homeId, jump, space } from '../lib/session.ts'
import { useStore } from '../lib/store.ts'
import { binRecord, mayTidy, newPlan, placeName, ranFor, toggleLink } from '../lib/plans.ts'
import { called, canWork, chosenAt, inPlan, isMe, loadViews, matches, parted, plan, planOf, plansAbout, plansOver, reorder, runOf, setDue, share, sumOf, takeIn, task, tiesOf, type Part } from '../lib/tasks.ts'
import { visit } from '../lib/trail.ts'
import { mod, pathTo, world } from '../lib/world.ts'
import { Calendar, type Dated, type View } from './Calendar.tsx'
import { canComment, loadComments, startThread, talk, type Topic } from '../lib/comments.ts'
import { Settle, Talk, useThreads, Write } from './Comments.tsx'
import { toReview } from '../lib/git.ts'
import { Asked } from './Git.tsx'
import { Icon } from './icons.tsx'
import { ago, Avatar, Button, IconButton, Panel, Segments, spring } from './kit.tsx'
import { PickBar, usePicks } from './Pick.tsx'
import { Picker } from './Picker.tsx'
import { planChoices, PlanHere, PlansTab } from './Plans.tsx'
import { nameOf, Ring, TaskRow } from './PlanBits.tsx'
import { Lines, sentences, TaskCard } from './TaskCard.tsx'

/** Drag a task to another spot in the list, or onto a day. */
function grabber(order: () => string[]) {
  return (e: React.PointerEvent<HTMLElement>, t: Task) => {
    if (e.button || e.pointerType === 'touch') return
    const from = { x: e.clientX, y: e.clientY }
    let chip: HTMLElement | null = null
    let over: HTMLElement | null = null
    let below = false
    const aim = (el: HTMLElement | null) => { if (over !== el && over) delete over.dataset.aim; over = el; if (el) el.dataset.aim = el.dataset.day ? 'yes' : below ? 'below' : 'above' }
    const ac = new AbortController()
    const move = (p: PointerEvent) => {
      if (!chip) {
        if (Math.hypot(p.clientX - from.x, p.clientY - from.y) < 6) return
        chip = Object.assign(document.createElement('div'), { className: 'panel dragged', textContent: called(t) })
        document.body.append(chip)
      }
      chip.style.translate = `${p.clientX + 12}px ${p.clientY + 10}px`
      const el = document.elementFromPoint(p.clientX, p.clientY)?.closest<HTMLElement>('[data-day], [data-own] [data-task]') ?? null
      if (el && !el.dataset.day) { const r = el.getBoundingClientRect(); below = p.clientY > r.top + r.height / 2 }
      aim(el?.dataset.task === t.id ? null : el)
    }
    const done = (p: Event) => {
      ac.abort()
      if (!chip) return
      chip.remove()
      addEventListener('click', (c) => { c.stopPropagation(); c.preventDefault() }, { capture: true, once: true, signal: AbortSignal.timeout(60) })
      const { day, task: near } = p.type === 'pointerup' ? { ...over?.dataset } : {}
      const after = below
      aim(null)
      if (day && canWork(t)) void setDue(t, day)
      else if (near) {
        const ids = order().filter((id) => id !== t.id)
        ids.splice(ids.indexOf(near) + +after, 0, t.id)
        void reorder(ids)
      }
    }
    addEventListener('pointermove', move, { signal: ac.signal })
    for (const n of ['pointerup', 'pointercancel']) addEventListener(n, done, { signal: ac.signal })
    addEventListener('keydown', (k) => { if (k.key === 'Escape') { k.stopPropagation(); done(k) } }, { signal: ac.signal, capture: true })
  }
}

/** Tasks as the calendar shows them. */
const dated = (tasks: Task[]): Dated[] => tasks.flatMap((t) => (t.due ? [{ id: t.id, day: t.due, title: called(t), share: t.state === 'done' ? 1 : Math.min(0.9, share(t)) }] : []))
/** A single day shows only itself. A time further off comes first, and the rest stays below it, to be dragged there. */
function listed(tasks: Task[], own: boolean, { span, at }: View): Part[] {
  if (span === 'day') return parted(tasks.filter((t) => t.due === at), own)
  if (within(span, at, today())) return parted(tasks, own)
  const there = (t: Task) => !!t.due && within(span, at, t.due)
  const lead = tasks.filter(there).sort((a, b) => a.due!.localeCompare(b.due!))
  return [...(lead.length ? [{ key: 'there', label: spanName(span, at), tasks: lead }] : []), ...parted(tasks.filter((t) => !there(t)), own)]
}
/** One's own queue, with what others wait for on top. */
const queue = (tasks: Task[], view: View): Part[] => { const eyes = toReview(tasks); return [...(eyes.length ? [{ key: 'eyes', label: 'To review', tasks: eyes }] : []), ...listed(mineOnly(tasks), true, view)] }
const setView = (view: View) => plan.set({ view })

function Lists({ parts, own, pick }: { parts: Part[]; own: boolean; pick?: (t: Task) => void }) {
  const { open, linking } = useStore(plan, (v) => v)
  const from = task(linking?.id)
  const tied = new Set(from ? tiesOf(from).map((w) => w.id) : [])
  // While picking tasks to link, a row is picked as well.
  if (from) pick = (t) => void toggleLink(t)
  const [shown, setShown] = useState(false)
  const now = useRef(parts)
  now.current = parts
  const grab = useMemo(() => grabber(() => now.current.filter((p) => p.key !== 'done' && p.key !== 'eyes').flatMap((p) => p.tasks.map((t) => t.id))), [])
  return (
    <div className="parts">
      {parts.map((p) => {
        const shut = p.key === 'done' && !shown && parts.length > 1
        return (
          <section key={p.key} className={p.key} data-own={own && p.key !== 'done' && p.key !== 'eyes' ? '' : undefined}>
            <h3>{p.key === 'done' && parts.length > 1 ? <button type="button" aria-expanded={!shut} onClick={() => setShown(!shown)}><Icon name={shut ? 'right' : 'down'} size={11} />{p.label}</button> : p.label}<small>{p.tasks.length}</small></h3>
            {!shut && <ul>{p.tasks.slice(0, p.key === 'done' ? 60 : 400).map((t) => (
              <TaskRow key={t.id} t={t} own={own && p.key !== 'eyes'} on={from ? tied.has(t.id) : !!pick && open === t.id} pick={pick} grab={grab}>
                {p.key === 'eyes' && <Asked t={t} />}
                {p.key === 'fresh' && <IconButton icon="check" label="Take it in" size={15} onClick={() => void takeIn(t)} />}
              </TaskRow>
            ))}</ul>}
          </section>
        )
      })}
    </div>
  )
}

/** Everyone with something to do here, and how much is left. */
function People({ tasks, who, pick }: { tasks: Task[]; who: string; pick: (id: string) => void }) {
  const by = new Map<string, { who: NonNullable<Task['who']>; done: number; all: number }>()
  for (const t of tasks) if (t.who) { const x = by.get(t.who.id) ?? { who: t.who, done: 0, all: 0 }; x.all++; x.done += +(t.state === 'done'); by.set(t.who.id, x) }
  if (!by.size) return null
  return (
    <div className="people-in" role="group" aria-label="People">
      {[...by.values()].sort((a, b) => a.who.name.localeCompare(b.who.name)).map(({ who: p, done, all }) => (
        <button type="button" key={p.id} className={who === p.id ? 'on' : ''} aria-pressed={who === p.id} onClick={() => pick(who === p.id ? 'any' : p.id)}><Avatar name={p.name} color={p.color} size={24} /><span>{nameOf(p)}</span><small>{done} of {all}</small></button>
      ))}
    </div>
  )
}

/** Write something down and it is on the canvas, and in the plan as one's own. */
function Quick() {
  const [text, setText] = useState('')
  const { board } = useStore(space, (v) => v)
  if (!board?.canEdit) return null
  const add = async () => {
    const title = text.trim()
    if (!title) return
    setText('')
    const c = board.centre()
    const o = { ...DEFAULTS, id: newId(), type: 'note' as const, seed: newSeed(), z: board.scene.above(), x: c.x - 95, y: c.y - 60, w: 190, h: 120, text: title, fill: 'yellow.soft', fillStyle: 'solid' as const, stroke: 'none' }
    const taken = () => board.scene.all().some((x) => x.type !== 'link' && x.x < o.x + o.w && x.x + x.w > o.x && x.y < o.y + o.h && x.y + x.h > o.y)
    for (let i = 0; i < 60 && taken(); i++) o.x += o.w + 24
    board.scene.put([{ ...o, ...fitText(o) }])
    // The server has to have seen the note before it can be a task.
    for (let i = 0; ; i++) {
      try { await api.post('/tasks', { module: board.scene.id, object: o.id, who: world.get().me!.id, plan: plansOver(board.scene.id).find((p) => p.id === chosenAt(board.scene.id))?.id }); return } catch (e) { if (i > 5) return oops(e); await new Promise((r) => setTimeout(r, 150 + i * 150)) }
    }
  }
  return <form className="quickly" onSubmit={(e) => { e.preventDefault(); void add() }}><input aria-label={`New ${TASK}`} placeholder={`New ${TASK} on this canvas`} maxLength={200} value={text} onChange={(e) => setText(e.target.value)} /><IconButton icon="plus" label="Add" type="submit" disabled={!text.trim()} /></form>
}

/** A step is listed by itself only where the task it is part of isn't, or when it has a date of its own. */
const wholes = (list: Task[]) => {
  const by = new Map(list.map((t) => [t.id, t]))
  return list.filter((t) => { const p = t.parent && by.get(t.parent); return !t.parent || (p ? !!t.due && t.due !== p.due : !!(t.who || t.due)) })
}
const mineOnly = (tasks: Task[]) => tasks.filter((t) => isMe(t.who?.id))
type Scope = 'mine' | 'here' | 'all'

/** The plan beside the tree: one's own queue, this module's plan, or everything in sight. */
export function PlanPanel({ close }: { close: () => void }) {
  const { tasks } = useStore(plan, (v) => v)
  const { at, home } = useStore(space, (v) => v)
  useStore(world, (v) => v.tree)
  const guest = useStore(world, (v) => !!v.me?.guest)
  const [scope, setScope] = useState<Scope>(guest ? 'here' : 'mine')
  const view = useStore(plan, (v) => v.view)
  const now = home && scope === 'here' ? 'all' : scope
  const which = chosenAt(at)
  // Home has no "This module" to pick a plan in, so its plans are at the top of Everything.
  const planned = now === 'here' || (home && now === 'all')
  const all = now === 'mine' ? mineOnly(tasks) : now === 'here' ? tasks.filter((t) => matches(t, { ...NO_FILTER, state: 'any', module: at, plan: which })) : tasks.filter((t) => inPlan(t, planned ? which : null))
  const parts = now === 'mine' ? queue(tasks, view) : listed(wholes(all), false, view)
  const sum = now === 'here' ? sumOf(at, which) : undefined
  return (
    <Panel className="side plan" label={PLAN}>
      <header><h2>{PLAN}</h2>{sum && <small>{sum.done} of {sum.all}</small>}<IconButton icon="grow" label="Open large" keys="Shift Q" size={16} onClick={() => plan.set({ full: true, open: null, scope: now === 'mine' ? 'mine' : 'plan', filter: { ...NO_FILTER, module: now === 'here' ? at : null, plan: planned ? which : null } })} /><IconButton icon="close" label="Close" size={16} onClick={close} /></header>
      {!guest && <Segments label="Whose" value={now} onChange={setScope} options={[{ value: 'mine', label: 'My queue' }, ...(home ? [] : [{ value: 'here' as const, label: 'This module' }]), { value: 'all', label: 'Everything' }]} />}
      {planned && <PlanHere module={at} />}
      <Calendar small view={view} set={setView} items={dated(all)} band={planned ? runOf(planOf(which)) : undefined} />
      <Lists parts={parts} own={now === 'mine'} />
      {!parts.length && <p className="hint">{view.span === 'day' ? 'Nothing on that day.' : (now === 'mine' ? `Nothing is waiting for you. Select anything on the canvas and press Shift T to make it a ${TASK}.` : which ? `Nothing is in this plan yet. Select anything on the canvas and press Shift T to add it.` : `Nothing is planned here yet. Select anything on the canvas and press Shift T to make it a ${TASK}.`)}</p>}
      {!guest && <Quick />}
    </Panel>
  )
}

function PickModule({ value, onChange }: { value: string | null; onChange: (v: string | null) => void }) {
  const tree = useStore(world, (v) => v.tree)
  const items = useMemo(() => tree.map((x) => ({ id: x.id, label: x.title, hint: pathTo(x.id).slice(0, -1).map((p) => p.title).join(' / ') })), [tree])
  return <Picker label="Module" value={value ?? ''} fixed={[{ id: '', label: 'All modules' }, { id: homeId(), label: 'Home only' }]} items={items} empty="No module by that name." onPick={(id) => onChange(id || null)} />
}
function PickWho({ value, onChange, tasks }: { value: string; onChange: (v: string) => void; tasks: Task[] }) {
  const people = new Map(tasks.flatMap((t) => (t.who ? [[t.who.id, t.who] as const] : [])))
  const me = world.get().me!.id
  if (value === me) value = 'me'
  return <Picker label="Who" value={value} fixed={[{ id: 'any', label: 'Everyone' }, { id: 'me', label: 'Me' }, { id: 'none', label: 'Nobody yet' }, { id: 'follow', label: 'What I follow' }]}
    items={[...people].filter(([id]) => id !== me).map(([id, p]) => ({ id, label: p.name, color: p.color }))} onPick={onChange} />
}
function PickPlan({ module, value, onChange }: { module: string | null; value: string | null; onChange: (v: string | null) => void }) {
  const plans = useStore(plan, (v) => v.plans)
  const list = module ? plansAbout(module) : plans
  if (!list.length) return null
  return <Picker label="Plan" value={value ?? ''} fixed={[{ id: '', label: 'All plans' }, { id: 'none', label: 'Not in a plan' }]} items={planChoices(list, module ?? undefined)} empty="No plan by that name." onPick={(id) => onChange(id || null)} />
}
const WHEN: [TaskFilter['when'], string][] = [['any', 'Any date'], ['late', 'Overdue'], ['today', 'Today'], ['week', 'This week'], ['later', 'After this week'], ['none', 'No date'], ['range', 'From and to…']]

function Filters({ f, set, tasks }: { f: TaskFilter; set: (p: Partial<TaskFilter>) => void; tasks: Task[] }) {
  const views = useStore(plan, (v) => v.views)
  const plain = Object.entries(f).every(([k, v]) => v === NO_FILTER[k as keyof TaskFilter])
  const same = views.find((v) => Object.entries(v.filter).every(([k, x]) => x === f[k as keyof TaskFilter]))
  const save = async () => {
    const name = await ask({ title: 'Save this view', body: 'It keeps the filters, not the tasks. Only you see it.', yes: 'Save', input: { label: 'Name', value: freshName(views.map((v) => v.name)) } })
    if (name) await api.post('/task-views', { name, filter: f }).then(loadViews).catch(oops)
  }
  return (
    <div className="filters">
      <PickModule value={f.module} onChange={(module) => set({ module, plan: module && f.plan && f.plan !== 'none' && !plansAbout(module).some((p) => p.id === f.plan) ? null : f.plan })} />
      <PickPlan module={f.module} value={f.plan} onChange={(plan) => set({ plan })} />
      <PickWho value={f.who} onChange={(who) => set({ who })} tasks={tasks} />
      <select aria-label="State" value={f.state} onChange={(e) => set({ state: e.target.value as TaskFilter['state'] })}><option value="open">Still open</option><option value="any">Any state</option>{STATES.map((s) => <option key={s.value} value={s.value}>{s.label}</option>)}</select>
      <select aria-label="Date" value={f.when} onChange={(e) => set({ when: e.target.value as TaskFilter['when'], from: null, to: null })}>{WHEN.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select>
      {f.when === 'range' && <><input type="date" aria-label="From" value={f.from ?? ''} onChange={(e) => set({ from: e.target.value || null })} /><input type="date" aria-label="To" value={f.to ?? ''} onChange={(e) => set({ to: e.target.value || null })} /></>}
      <label className="tick"><input type="checkbox" checked={f.waiting} onChange={(e) => set({ waiting: e.target.checked })} />Follows an open task</label>
      {!plain && <Button kind="quiet" icon="close" onClick={() => set(NO_FILTER)}>Clear</Button>}
      {!plain && !same && <Button kind="quiet" icon="plus" onClick={() => void save()}>Save view</Button>}
      {views.length > 0 && <div className="chips">{views.map((v) => <span key={v.id} className={`chip ${same === v ? 'on' : ''}`}><button type="button" onClick={() => set(v.filter)}>{v.name}</button><button type="button" aria-label={`Delete the view ${v.name}`} onClick={() => void api.del(`/task-views/${v.id}`).then(loadViews).catch(oops)}><Icon name="close" size={11} /></button></span>)}</div>}
    </div>
  )
}

/** The large view, over the canvas. */
export function PlanFull() {
  const { tasks, scope, filter, open, view } = useStore(plan, (v) => v)
  useStore(world, (v) => v.tree)
  const guest = useStore(world, (v) => !!v.me?.guest)
  const ref = useRef<HTMLDivElement>(null)
  const close = () => plan.set({ full: false, open: null })
  useEffect(() => { ref.current?.focus(); if (!guest) void loadViews() }, [])
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if ((e.target as Element).closest?.('.veil, [role=menu]')) return
      if (e.key === 'Escape') { e.stopPropagation(); if ((e.target as Element).closest?.('input, textarea')) return (e.target as HTMLElement).blur(); if (plan.get().open) plan.set({ open: null }); else close() }
    }
    addEventListener('keydown', key, true)
    return () => removeEventListener('keydown', key, true)
  }, [])
  const own = scope === 'mine'
  const base = own ? mineOnly(tasks) : tasks.filter((t) => matches(t, { ...filter, who: 'any', state: 'any' }))
  const found = own ? base : tasks.filter((t) => matches(t, filter))
  const parts = own ? queue(tasks, view) : listed(wholes(found), false, view)
  const t = task(open)
  const left = base.filter((x) => x.state !== 'done').length
  // A month and up needs the width; the lists move beside it.
  const wide = view.span !== 'day' && view.span !== 'week'
  const pick = (id: string) => plan.set({ open: id === open ? null : id })
  const grab = useMemo(() => { const g = grabber(() => []); return (e: React.PointerEvent<HTMLElement>, id: string) => { const x = task(id); if (x) g(e, x) } }, [])
  const lists = (
    <>
      <Lists parts={parts} own={own} pick={(x) => pick(x.id)} />
      {!parts.length && <p className="hint">{view.span === 'day' ? 'Nothing on that day.' : (own ? 'Nothing is waiting for you.' : left ? 'Nothing matches. Try another filter.' : 'Everything here is done, or nothing has been planned yet.')}</p>}
    </>
  )
  const now = own ? undefined : planOf(filter.plan)
  const run = runOf(now)
  const about = now ? `${now.name}${run ? `, ${run.name}` : ''}` : filter.module && filter.module !== homeId() ? mod(filter.module)?.title : ''
  const at = filter.module ?? space.get().at
  return (
    <m.div ref={ref} tabIndex={-1} className="planfull" role="dialog" aria-label={SPRINTS} initial={{ opacity: 0, y: 14 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: 10, transition: { duration: 0.12 } }} transition={spring}>
      <header>
        <h1>{scope !== 'plan' || !about ? 'Sprints' : about}</h1>
        <Segments label="View" value={scope} onChange={(s) => plan.set({ scope: s, open: null })} options={[...(guest ? [] : [{ value: 'mine' as const, label: 'My queue' }]), { value: 'plan', label: 'Tasks' }, { value: 'plans', label: 'Plans' }, { value: 'talk', label: 'Comments' }, { value: 'record', label: 'Record' }]} />
        <span className="grow" />
        <IconButton icon="close" label="Back to the canvas" keys="Esc" onClick={close} />
      </header>
      {scope === 'record' ? <Record /> : scope === 'talk' ? <Talks /> : scope === 'plans' ? (
        <>
          <div className="filters">
            <PickModule value={filter.module} onChange={(module) => plan.set((v) => ({ filter: { ...v.filter, module, plan: null } }))} />
            {!guest && (at === homeId() || (mod(at)?.rank ?? 0) >= 2) && <Button icon="plus" onClick={() => void newPlan(at)}>New plan in “{placeName(at)}”</Button>}
          </div>
          <PlansTab module={filter.module} />
        </>
      ) : (
        <>
          {!own && <Filters f={filter} tasks={tasks} set={(p) => plan.set((v) => ({ filter: { ...v.filter, ...p } }))} />}
          <div className={`body ${t || wide ? 'with' : ''} ${t ? 'carded' : ''}`}>
            <main>
              {!own && <People tasks={base} who={filter.who === 'me' ? world.get().me!.id : filter.who} pick={(who) => plan.set((v) => ({ filter: { ...v.filter, who } }))} />}
              <Calendar view={view} set={setView} items={dated(found)} band={run} pick={pick} grab={guest ? undefined : grab} />
              {!wide && lists}
            </main>
            {t ? <aside className="card"><TaskCard t={t} close={() => plan.set({ open: null })} away /></aside> : wide && <aside>{lists}</aside>}
          </div>
        </>
      )}
    </m.div>
  )
}

/** Every conversation in sight, about tasks or anything else, with the newest on top. */
function Talks() {
  const { filter, tasks } = useStore(plan, (v) => v)
  const { module } = filter
  const threads = useThreads(`/comments${module ? `?module=${module}` : ''}`)
  const [kind, setKind] = useState<'open' | 'done'>('open')
  const [at, setAt] = useState<string | null>(null)
  const taskOf = (t: Topic) => tasks.find((x) => !x.parent && !x.row && x.module === t.module && x.object === t.object)
  const last = (t: Thread) => t.comments.at(-1)!
  const list = (threads ?? []).filter((t) => !t.hidden && !!t.resolved === (kind === 'done')).sort((a, b) => last(b).at - last(a).at)
  const now = list.find((t) => t.id === at) ?? list[0]
  const [to, setTo] = useState<Task | undefined>()
  const its = now && taskOf(now)
  useEffect(() => setTo(undefined), [now?.id])
  const name = (t: Thread) => t.title ?? (t.module === homeId() ? 'Home' : mod(t.module)?.title ?? '')
  const visitIt = async () => {
    plan.set({ full: false, open: null })
    if (now.object) await visit({ module: now.module === homeId() ? null : now.module, object: now.object })
    else await jump(now.module)
    talk.set({ want: now.id })
    void loadComments(now.module)
  }
  return (
    <>
      <div className="filters">
        <PickModule value={module} onChange={(m) => plan.set((v) => ({ filter: { ...v.filter, module: m } }))} />
        <Segments label="Which comments" value={kind} onChange={setKind} options={[{ value: 'open', label: 'Open' }, { value: 'done', label: 'Resolved' }]} />
      </div>
      <div className="body talking">
        <main>
          {module && module !== homeId() && canComment(module) && kind === 'open' && <Write key={module} id={`${module}/new`} label={`Say something about all of “${mod(module)?.title}”`} send={async (text) => { const id = await startThread({ module, object: null }, text); if (id) setAt(id); return id }} />}
          <ul className="topics">
            {list.map((t) => (
              <li key={t.id}><button type="button" aria-pressed={t === now} className={t === now ? 'on' : ''} onClick={() => setAt(t.id)}>
                <Avatar name={last(t).by.name} color={last(t).by.color} guest={last(t).by.guest} size={30} />
                <span className="grow"><b>{taskOf(t) && <Ring at={share(taskOf(t)!)} size={15} />}{name(t)}</b><span>{last(t).text}</span></span>
                <small>{ago(last(t).at)}</small>
                {t.comments.length > 1 && <span className="badge"><Icon name="comment" size={13} />{t.comments.length}</span>}
              </button></li>
            ))}
          </ul>
          {threads && !list.length && <p className="hint">{kind === 'done' ? 'Nothing has been resolved yet.' : 'Nobody has said anything here yet. Comments on any task or object show up here.'}</p>}
        </main>
        {now && (
          <aside className="card" key={now.id}>
            {to ? <TaskCard t={task(to.id) ?? to} close={() => setTo(undefined)} away /> : (
              <div className="taskcard">
                <header><b>{name(now)}</b><Settle thread={now} /></header>
                <p className="in"><span>{now.object ? `In ${now.module === homeId() ? 'Home' : mod(now.module)?.title}` : 'The whole module'}</span>{its && <button type="button" className="textlink" onClick={() => setTo(its)}>Open the task</button>}<button type="button" className="textlink" onClick={() => void visitIt()}>Go to it</button></p>
                <Talk thread={now} />
              </div>
            )}
          </aside>
        )}
      </div>
    </>
  )
}

type Planned = PlanRecord['tasks'][number]
/** How something that was planned turned out, in a few words. */
function outcome(t: Planned, over = false): { word: string; kind: 'good' | 'late' | 'still' | 'gone' } {
  const { state, due, doneAt, gone } = t.now
  const done = doneAt && dayOf(doneAt)
  if (state === 'done' && done) {
    if (!t.due) return { word: over ? 'Done' : 'Done, not planned ahead', kind: 'good' }
    const n = daysBetween(t.due, done)
    return n <= 0 ? { word: 'Done on time', kind: 'good' } : { word: `Done ${n === 1 ? 'a day' : `${n} days`} late`, kind: 'late' }
  }
  if (gone) return { word: 'Taken out', kind: 'gone' }
  if (over) return { word: 'Not done', kind: 'late' }
  if (due !== t.due) return { word: due ? `Moved to ${shortDay(due)}` : 'Date taken off', kind: 'still' }
  if (due && due < today()) return { word: 'Not done', kind: 'late' }
  return { word: state === 'doing' ? 'In progress' : 'Not started', kind: 'still' }
}

/** Something that can be taken out of the record. */
type Old = { key: string; sprint?: Sprint; label?: string; task?: Planned; lines?: number[] }
/** Any period, as it was planned and as it turned out, with everything that happened in it. */
function Record() {
  const { filter } = plan.get()
  const { recall, plans } = useStore(plan, (v) => v)
  const view = useStore(plan, (v) => v.view)
  const [from, to] = [startOf(view.span, view.at), endOf(view.span, view.at)]
  const [module, setModule] = useState(filter.module)
  const [who, setWho] = useState('any')
  const [r, setR] = useState<PlanRecord | null>(null)
  const tasks = useStore(plan, (v) => v.tasks)
  const ran = plans.flatMap((p) => p.sprints.map((s) => ({ p, s }))).filter(({ p }) => !module || plansAbout(module).includes(p))
  const one = ran.find(({ s }) => s.id === recall)?.s
  const over = !!one?.ended
  useEffect(() => {
    let on = true
    void api.get<PlanRecord>(one ? `/sprints/${one.id}` : `/plan?from=${from}&to=${to}${module ? `&module=${module}` : ''}`).then((x) => { if (on) setR(x) }).catch(oops)
    return () => { on = false }
  }, [from, to, module, one?.id, tasks])
  const me = world.get().me!.id
  const people = new Map((r?.tasks ?? []).flatMap((t) => [t.who, t.now.who].flatMap((p) => (p ? [[p.id, p.name] as const] : []))))
  const list = (r?.tasks ?? []).filter((t) => who === 'any' || t.who?.id === who || t.now.who?.id === who).sort((a, b) => (a.due ?? '9').localeCompare(b.due ?? '9'))
  const ends = list.map((t) => outcome(t, over))
  // In a sprint everything was planned, with a date or without.
  const planned = one ? list : list.filter((t) => t.due)
  const count = (kind: string) => planned.filter((t) => outcome(t, over).kind === kind).length
  const kept = planned.filter((t) => t.now.state === 'done').length
  const ids = new Set(list.map((t) => t.id))
  const log = (r?.log ?? []).filter((l) => who === 'any' || ids.has(l.task) || l.by === people.get(who))
  // Tidying up: ticks appear beside whatever this person may take out.
  const [tidy, setTidy] = useState(false)
  const old = ran.filter(({ p, s }) => s.ended && mayTidy(p.module) && (!one || s === one)).map(({ p, s }): Old => ({ key: `s:${s.id}`, sprint: s, label: `${s.name} of ${p.name}` }))
  const rows = list.filter((t) => t.over && mayTidy(t.module)).map((t): Old => ({ key: `t:${t.id}`, task: t }))
  const said = sentences(log).filter(([l]) => mayTidy(l.module)).map((g): Old => ({ key: `l:${g[0].id}`, lines: g.map((l) => l.id) }))
  const parts = [...old, ...rows, ...said]
  const picks = usePicks(tidy ? parts : [], (p) => p.key)
  const box = (key: string, label: string) => { const p = tidy && parts.find((x) => x.key === key); return p ? picks.box(p, label) : tidy ? <i className="no-tick" /> : null }
  const bin = async () => { if (await binRecord({ sprints: picks.list.flatMap((p) => p.sprint ?? []), tasks: picks.list.flatMap((p) => p.task ?? []), lines: picks.list.flatMap((p) => (p.lines ? [p.lines] : [])) })) { picks.clear(); setTidy(false) } }
  return (
    <div className="recorded">
      <div className="filters">
        <PickModule value={module} onChange={setModule} />
        {ran.length > 0 && <Picker label="Sprint" value={one?.id ?? ''} fixed={[{ id: '', label: 'Any time' }]} items={ran.map(({ p, s }) => ({ id: s.id, label: `${p.name}, ${s.name}`, hint: ranFor(s) }))} empty="No sprint by that name." onPick={(id) => plan.set({ recall: id || null })} />}
        <Picker label="Who" value={who} fixed={[{ id: 'any', label: 'Everyone' }]} items={[...people].map(([id, name]) => ({ id, label: id === me ? 'Me' : name }))} onPick={setWho} />
        {(tidy || parts.length > 0) && <Button kind={tidy ? 'plain' : 'quiet'} icon={tidy ? 'check' : 'trash'} onClick={() => setTidy(!tidy)}>{tidy ? 'Done' : 'Tidy up'}</Button>}
      </div>
      {tidy && <div className="table tidy">
        <PickBar picks={picks}><Button kind="danger" icon="trash" onClick={() => void bin()}>Delete</Button></PickBar>
        {old.map((p) => <label key={p.key} className={`person ${picks.has(p) ? 'picked' : ''}`}>{picks.box(p, p.label!)}<span className="grow">{p.label}<small>{ranFor(p.sprint!)}</small></span><small>{p.sprint!.done} of {p.sprint!.all} done</small></label>)}
        {!parts.length && <p className="hint">Nothing here that you can delete. What still has to be done stays.</p>}
      </div>}
      {!one && <Calendar view={view} set={setView} items={planned.map((t) => ({ id: t.id, day: t.due!, title: t.title, share: t.now.state === 'done' ? 1 : t.now.state === 'doing' ? 0.5 : 0 }))} />}
      <div className="body">
        <main>
          {r && <h3>{one ? ranFor(one) : 'What was planned'}<small>{planned.length ? [`${kept} of ${planned.length} done`, count('still') && `${count('still')} moved or open`, count('gone') && `${count('gone')} taken out`].filter(Boolean).join(', ') : ''}</small></h3>}
          <ul className="was">
            {list.map((t, i) => (
              <li key={t.id} className={ends[i].kind}>
                {box(`t:${t.id}`, t.title)}
                <time>{t.due ? shortDay(t.due) : ''}</time>
                <Ring at={t.now.state === 'done' ? 1 : t.now.state === 'doing' ? 0.5 : 0} size={18} />
                <span className="grow"><b>{t.title}</b><small>{t.who ? nameOf(t.who) : 'Nobody'}{t.now.who?.id !== t.who?.id && <>, now {t.now.who ? nameOf(t.now.who) : 'nobody'}</>} · {t.module === homeId() ? 'Home' : mod(t.module)?.title}{!!t.merged?.length && <> · {t.merged.map((w, i) => <a key={w.id} className="textlink" href={w.url} target="_blank" rel="noreferrer" data-tip={w.title}>{i > 0 && ' '}{w.iid ? `!${w.iid}` : w.branch}</a>)} merged</>}</small></span>
                <em>{ends[i].word}</em>
              </li>
            ))}
          </ul>
          {r && !list.length && <p className="hint">{one ? 'Nothing was in this sprint.' : 'Nothing was planned for this time.'}</p>}
        </main>
        <aside><h3>What happened</h3>{log.length ? <Lines log={log} about tick={tidy ? (g, words) => box(`l:${g[0].id}`, `${(g[0] as { title?: string }).title}: ${words}`) : undefined} /> : r && <p className="hint">{one ? 'Nothing changed in this sprint.' : 'Nothing changed in this time.'}</p>}</aside>
      </div>
    </div>
  )
}
