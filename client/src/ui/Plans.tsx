import { m } from 'motion/react'
import { useEffect, useMemo, useState } from 'react'
import { NO_FILTER, plusDays, TASK, type Plan, type Sprint } from '../../../shared/model.ts'
import type { Board } from '../engine/board.ts'
import { daysOf, shortDay, today } from '../lib/days.ts'
import { binRecord, choose, dropPlan, finishSprint, linkable, mayDrop, mayPlan, mayTidy, newPlan, pickObject, placeName, ranFor, renamePlan, startSprint, moveSprint, stopLinking, tasksIn, timeLeft, toggleLink } from '../lib/plans.ts'
import { jump, space } from '../lib/session.ts'
import { useStore } from '../lib/store.ts'
import { called, chosenAt, matches, plan, plansAbout, planOf, runOf, task, tiesOf, topOf, whereIs } from '../lib/tasks.ts'
import { mod, world } from '../lib/world.ts'
import { Icon } from './icons.tsx'
import { Button, Dialog, IconButton, spring } from './kit.tsx'
import { byName, Picker, type Choice } from './Picker.tsx'
import { Ring } from './PlanBits.tsx'

export const planChoices = (plans: Plan[], here?: string): Choice[] => plans.map((p) => ({ id: p.id, label: p.name, hint: p.module === here ? undefined : placeName(p.module) }))
const ALL: Choice[] = [{ id: '', label: 'All plans' }, { id: 'none', label: 'Not in a plan' }]
const doneOf = (p: Plan) => { const all = tasksIn(p); return { all: all.length, done: all.filter((t) => t.state === 'done').length } }

/** Which plan is in view here, and how its sprint is going. */
export function PlanHere({ module }: { module: string }) {
  useStore(plan, (v) => v)
  const which = chosenAt(module)
  const p = planOf(which)
  const can = mayPlan(module)
  const about = plansAbout(module)
  if (!about.length && !can) return null
  return (
    <div className="plan-here">
      <div className="row tight">
        {about.length > 0
          ? <Picker label="Plan" value={which ?? ''} fixed={ALL} items={planChoices(about, module)} empty="No plan by that name." onPick={(id) => choose(id || null, module)} />
          : <span className="hint grow">No named plans here yet.</span>}
        <IconButton icon="plus" label="New plan" size={16} onClick={() => void newPlan(module)} disabled={!can} />
      </div>
      {p ? <Going p={p} /> : which === null && about.filter(runOf).slice(0, 3).map((x) => <Going key={x.id} p={x} named />)}
    </div>
  )
}

/** The running sprint of a plan, or the way to start one. */
function Going({ p, named }: { p: Plan; named?: boolean }) {
  const s = runOf(p)
  const can = mayPlan(p.module)
  const { all, done } = doneOf(p)
  if (!s) return can ? <div className="going"><Button kind={all ? 'main' : 'plain'} onClick={() => plan.set({ asking: { plan: p.id } })}>Start a sprint</Button>{p.sprints[0] && <small>{p.sprints[0].name} ended {shortDay(p.sprints[0].to)}</small>}</div> : null
  const late = today() > s.to
  return (
    <div className="going">
      <span className="grow"><b>{named ? `${p.name}, ${s.name}` : s.name}</b><small data-tip={ranFor(s)} className={late ? 'late' : ''}>{timeLeft(s)}, {done} of {all} done</small></span>
      {can && <Button kind={late || (all > 0 && all === done) ? 'main' : 'plain'} onClick={() => void finishSprint(p)}>Finish</Button>}
      <i className="howfar" aria-hidden><i style={{ width: `${all ? (done / all) * 100 : 0}%` }} /></i>
    </div>
  )
}

const LENGTHS: [string, number][] = [['A week', 7], ['Two weeks', 14], ['Four weeks', 28]]
/** From when to when, and with what. */
export function StartSprint() {
  const asking = useStore(plan, (v) => v.asking)
  const p = planOf(asking?.plan)
  const close = () => plan.set({ asking: null })
  useEffect(() => { if (asking && !p) close() }, [p])
  const old = (p?.sprints ?? []).filter((s) => s.ended)
  const has = p ? tasksIn(p).length : 0
  const [again, setAgain] = useState(asking?.again ?? (!has && old[0] ? old[0].id : ''))
  const [from, setFrom] = useState(today())
  const last = old[0]
  const [days, setDays] = useState(last ? Math.max(1, daysOf(last.from, last.to)) : 14)
  const [to, setTo] = useState('')
  const until = to || plusDays(from, days - 1)
  const [name, setName] = useState('')
  const [busy, setBusy] = useState(false)
  if (!p) return null
  const next = `Sprint ${(p.sprints[0]?.n ?? 0) + 1}`
  const go = async () => {
    setBusy(true)
    if (await startSprint(p, { name: name.trim(), from, to: until, again: again || undefined })) { close(); choose(p.id, space.get().at) }
    setBusy(false)
  }
  return (
    <Dialog title={`Start a sprint of “${p.name}”`} close={close}>
      <form className="starting" onSubmit={(e) => { e.preventDefault(); void go() }}>
        <div className="row">
          <label className="field"><span>First day</span><input type="date" required value={from} onChange={(e) => e.target.value && setFrom(e.target.value)} /></label>
          <label className="field"><span>Last day</span><input type="date" required min={from} value={until} onChange={(e) => setTo(e.target.value)} /></label>
        </div>
        <div className="chips">{LENGTHS.map(([label, n]) => <button type="button" key={n} className={`chip ${until === plusDays(from, n - 1) ? 'on' : ''}`} onClick={() => { setDays(n); setTo('') }}>{label}</button>)}</div>
        <label className="field"><span>Name</span><input maxLength={80} value={name} placeholder={next} onChange={(e) => setName(e.target.value)} /></label>
        {old.length > 0 && <Picker named label="Start with" value={again} fixed={[{ id: '', label: has === 1 ? 'The one task in the plan' : `The ${has} tasks in the plan` }]} items={old.map((s) => ({ id: s.id, label: `Everything from ${s.name} again`, hint: ranFor(s) }))} onPick={setAgain} />}
        <p className="hint">{again
          ? 'Its tasks start over, with the same people and their dates moved along. What is in the plan already comes too. The record of the earlier sprint stays as it is.'
          : has ? 'Everyone with a task in it hears about it. What you add to the plan later joins the sprint.' : 'Nothing is in this plan yet. What you add to it joins the sprint.'}</p>
        <div className="row end"><Button onClick={close}>Cancel</Button><Button kind="main" type="submit" disabled={busy || until < from}>Start</Button></div>
      </form>
    </Dialog>
  )
}

/** Every plan in sight, with the sprints it had. */
export function PlansTab({ module }: { module: string | null }) {
  const { tasks, plans } = useStore(plan, (v) => v)
  const [open, setOpen] = useState<string | null>(null)
  const shown = module ? plansAbout(module) : plans
  const by = new Map<string, Plan[]>()
  for (const p of shown) by.set(p.module, [...(by.get(p.module) ?? []), p])
  // Tasks from before there were plans, or added without one.
  const loose = new Map<string, number>()
  for (const t of tasks) {
    if (t.parent || !matches(t, { ...NO_FILTER, state: 'any', module, plan: 'none' })) continue
    const at = module ?? topOf(t.module)
    // Practice, and what one put aside, doesn't need a plan.
    if (mayPlan(at) && (module || !mod(at)?.off)) loose.set(at, (loose.get(at) ?? 0) + 1)
  }
  const see = (p: Plan) => plan.set({ scope: 'plan', open: null, filter: { ...NO_FILTER, state: 'any', module: p.module, plan: p.id } })
  const record = (s: Sprint) => plan.set({ scope: 'record', open: null, recall: s.id })
  return (
    <div className="body">
      <main className="plans">

        {[...by].sort(byName(([id]) => placeName(id))).map(([id, list]) => (
          <section key={id}>
            <h3><button type="button" onClick={() => { plan.set({ full: false, open: null }); void jump(id) }}>{placeName(id)}</button></h3>
            <ul>{list.map((p) => {
              const { all, done } = doneOf(p)
              const s = runOf(p)
              const past = p.sprints.filter((x) => x.ended)
              const can = mayPlan(p.module)
              return (
                <li key={p.id} className="plan-card" aria-label={p.name}>
                  <header>
                    <Ring at={all ? done / all : 0} size={24} />
                    <button type="button" className="grow" onClick={() => see(p)}><b>{p.name}</b><small>{all ? `${done} of ${all} done` : 'Nothing in it yet'}</small></button>
                    {can && <IconButton icon="pencil" label={`Rename ${p.name}`} size={15} onClick={() => void renamePlan(p)} />}
                    {can && mayDrop(p) && <IconButton icon="trash" label={`Delete ${p.name}`} size={15} onClick={() => void dropPlan(p)} />}
                  </header>
                  {s && can && <div className="row tight dates"><input type="date" aria-label="First day" value={s.from} max={s.to} onChange={(e) => e.target.value && void moveSprint(s, { from: e.target.value })} /><span>to</span><input type="date" aria-label="Last day" value={s.to} min={s.from} onChange={(e) => e.target.value && void moveSprint(s, { to: e.target.value })} /></div>}
                  <Going p={p} />
                  {past.length > 0 && (
                    <ul className="past-ones">{(open === p.id ? past : past.slice(0, 3)).map((x) => (
                      <li key={x.id}>
                        <button type="button" className="grow" aria-label={`Record of ${x.name}`} onClick={() => record(x)}><Icon name="clock" size={13} /><b>{x.name}</b><small>{ranFor(x)}</small><small className="tally">{x.done} of {x.all}</small></button>
                        {can && !s && <IconButton icon="sync" label={`Run ${x.name} again`} size={14} onClick={() => plan.set({ asking: { plan: p.id, again: x.id } })} />}
                        {mayTidy(p.module) && <IconButton icon="trash" label={`Delete ${x.name} from the record`} size={14} onClick={() => void binRecord({ sprints: [x] })} />}
                      </li>
                    ))}{past.length > 3 && open !== p.id && <li><button type="button" className="adding" onClick={() => setOpen(p.id)}>{past.length - 3} earlier ones</button></li>}</ul>
                  )}
                </li>
              )
            })}</ul>
          </section>
        ))}
        {loose.size > 0 && (
          <section>
            <h3>In no plan</h3>
            <ul>{[...loose].sort((a, b) => b[1] - a[1]).slice(0, 60).map(([at, n]) => <li key={at} className="loose"><span className="grow"><b>{placeName(at)}</b><small>{n === 1 ? `One ${TASK}` : `${n} ${TASK}s`}</small></span><Button kind="quiet" icon="plus" onClick={() => void newPlan(at, true)}>Make a plan</Button></li>)}</ul>
          </section>
        )}
        {!shown.length && <p className="hint">No plans yet. A plan groups tasks under a name, and carrying it out from one day to another is a sprint. The same drawing can be planned as often as you like.</p>}
      </main>
    </div>
  )
}

/** Picking tasks to link: move through the canvas and its levels, and click them. It stays until it is closed. */
export function LinkBar({ board }: { board: Board }) {
  const { linking, tasks } = useStore(plan, (v) => v)
  const at = useStore(space, (v) => v.at)
  useStore(world, (v) => v.tree)
  const t = task(linking?.id)
  useEffect(() => {
    board.picking = (o) => { if (o) void pickObject(board.scene.id, o, plan.get().tasks.filter((x) => { const w = chosenAt(board.scene.id); return w === null || (w === 'none' ? !x.plan : x.plan === w) })) }
    const key = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || (e.target as Element).closest?.('.veil, .picker, [role=menu]')) return
      e.preventDefault()
      e.stopImmediatePropagation()
      stopLinking()
    }
    addEventListener('keydown', key, true)
    board.redraw()
    return () => { board.picking = null; board.redraw(); removeEventListener('keydown', key, true) }
  }, [board])
  const items = useMemo(() => (t ? linkable(t).map((x): Choice => ({ id: x.id, label: called(x), icon: x.state === 'done' ? 'check' : 'task', hint: [whereIs(x), planOf(x.plan)?.name].filter(Boolean).join(', ') })) : []), [t, tasks])
  if (!t) return null
  const top = topOf(t.module)
  const away = topOf(at) !== top
  const n = tiesOf(t).length
  return (
    <m.div className="panel linkbar" role="region" aria-label="Linking tasks" initial={{ opacity: 0, y: 24 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: 24 }} transition={spring}>
      <Icon name="chain" size={18} />
      <span className="grow"><b>Linking to “{called(t)}”</b><small>{away ? <>Only {TASK}s in “{placeName(top)}” can be linked.</> : n ? `${n} linked. Click one again to undo it.` : `Click ${TASK}s here or in any module inside “${placeName(top)}”.`}</small></span>
      {away ? <Button kind="quiet" onClick={() => void jump(t.module)}>Back there</Button>
        : <Picker label={`Find a ${TASK} to link`} placeholder="Or find by name" value="" items={items} empty={items.length ? 'Nothing matches that.' : `There is no other ${TASK} here yet.`} onPick={(id) => { const x = task(id); if (x && !tiesOf(t).some((w) => w.id === id)) void toggleLink(x) }} />}
      <Button kind="main" onClick={stopLinking}>Done</Button>
    </m.div>
  )
}
