import { useEffect, useState } from 'react'
import { plusDays, STATES, TASK, type Day, type Task, type TaskEntry, type TaskPast } from '../../../shared/model.ts'
import { api } from '../lib/api.ts'
import { copy } from '../lib/copy.ts'
import { longDay, shortDay, today, weekStart } from '../lib/days.ts'
import { SITE } from '../lib/site.ts'
import { useStore } from '../lib/store.ts'
import { linkable, newPlan, placeName, ranFor, startLinking, timeLeft } from '../lib/plans.ts'
import { able, addStep, called, canWork, drop, follow, give, goTo, handBack, hanging, isMe, plan, planOf, plansOver, putIn, retitle, runOf, setDue, setState, setTie, shifted, split, stepsOf, takeIn, task, tiesOf, topicOfTask, topOf, whereIs, wholeModule, type Able, type Tie } from '../lib/tasks.ts'
import { mod, world } from '../lib/world.ts'
import { TalkAbout } from './Comments.tsx'
import { GitIn } from './Git.tsx'
import { Icon } from './icons.tsx'
import { ago, Avatar, Button, IconButton, Segments } from './kit.tsx'
import { Picker } from './Picker.tsx'
import { Due, nameOf, RingButton } from './PlanBits.tsx'
import { AskFor } from './Shut.tsx'

/** Everything about one task. The same card stands beside the work on the canvas and in the large view. */
export function TaskCard({ t, close, away }: { t: Task; close: () => void; away?: boolean }) {
  useStore(plan, (v) => v.tasks)
  const can = canWork(t)
  const whole = task(t.parent)
  const steps = stepsOf(t)
  const done = steps.filter((s) => s.state === 'done').length
  const open = (x: Task) => plan.set({ open: x.id })
  const mine = isMe(t.who?.id)
  return (
    <div className="taskcard">
      <header>
        <RingButton t={t} size={26} />
        {can && !t.row
          ? <input key={t.id + called(t)} aria-label="Title" defaultValue={called(t)} maxLength={200} onBlur={(e) => retitle(t, e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter' || e.key === 'Escape') { e.stopPropagation(); e.currentTarget.blur() } }} />
          : <b>{called(t)}</b>}
        <IconButton icon="close" label="Close" size={15} onClick={close} />
      </header>
      <p className="in">
        {whole ? <button type="button" className="textlink" onClick={() => open(whole)}>Step of {whole.title}</button> : <span>{wholeModule(t) ? 'The whole module' : `In ${whereIs(t)}`}</span>}
        {away && <button type="button" className="textlink" onClick={() => void goTo(t)}>Go to it</button>}
      </p>
      {t.fresh && mine && <div className="note"><span>New for you.</span><Button kind="main" onClick={() => void takeIn(t)}>Take it in</Button></div>}
      {steps.length > 0 && done === steps.length && t.state !== 'done' && can && <div className="note"><span>Every step is done.</span><Button kind="main" icon="check" onClick={() => void setState(t, 'done')}>Finish it</Button></div>}
      {can ? <Segments label="State" value={t.state} onChange={(s) => void setState(t, s)} options={STATES} /> : <span className="badge">{STATES.find((s) => s.value === t.state)!.label}</span>}
      <Who t={t} can={can} mine={mine} />
      <When t={t} can={can} />
      {!t.parent && <InPlan t={t} can={can} />}
      {!t.parent && <Steps t={t} can={can} done={done} steps={steps} open={open} />}
      <GitIn key={`git ${t.id}`} t={t} />
      <Linked key={t.id} t={t} can={can} open={open} away={away} />
      <TalkAbout topic={topicOfTask(t)} label={whole ? `Comments on “${called(whole)}”` : 'Comments'} />
      <History t={t} />
      {!world.get().me?.guest && (
        <footer>
          <Button kind="quiet" icon={t.following ? 'eyeOff' : 'bell'} aria-pressed={t.following} data-tip={t.following ? 'Stop hearing about it' : 'Hear when it is done or moved'} onClick={() => void follow(t, !t.following)}>{t.following ? 'Unfollow' : 'Follow'}</Button>
          <IconButton icon="chain" label="Copy link" size={17} onClick={() => void copy(`${SITE}/t/${t.id}`, 'Link copied.')} />
          {can && !(t.row && t.parent) && (isMe(t.by) || (mod(t.module)?.rank ?? 4) >= 3) && <IconButton icon="trash" label="Take out of the plan" size={17} onClick={() => void drop(t)} />}
        </footer>
      )}
    </div>
  )
}

function Who({ t, can, mine }: { t: Task; can: boolean; mine: boolean }) {
  const [people, setPeople] = useState<Able[] | null>(null)
  const [many, setMany] = useState<Set<string> | null>(null)
  useEffect(() => { setMany(null); if (can) void able(t.module).then(setPeople).catch(() => setPeople([])) }, [t.id, t.module, can])
  if (!can) return <div className="line-in"><Icon name="user" size={17} /><span>{t.who ? nameOf(t.who) : 'Nobody has this yet'}</span></div>
  // Those who have it already may not be able to any more.
  const list = [...(people ?? []), ...(t.who && !people?.some((p) => p.id === t.who!.id) ? [t.who] : [])]
  if (many) return (
    <div className="several">
      <p className="hint">Everyone you pick gets a step of their own. This stays the whole, and adds them up.</p>
      {list.map((p) => <label key={p.id}><input type="checkbox" checked={many.has(p.id)} onChange={() => setMany((v) => { const n = new Set(v); if (!n.delete(p.id)) n.add(p.id); return n })} /><Avatar name={p.name} color={p.color} size={24} />{nameOf(p)}</label>)}
      <div className="row tight"><Button kind="main" disabled={many.size < 2} onClick={() => { void split(t, [...many]); setMany(null) }}>Split between {many.size < 2 ? 'them' : many.size}</Button><Button kind="quiet" onClick={() => setMany(null)}>Cancel</Button></div>
    </div>
  )
  return (
    <div className="line-in">
      {t.who ? <Avatar name={t.who.name} color={t.who.color} size={24} faint={t.lost} /> : <Icon name="user" size={17} />}
      <Picker label="Who does it" value={t.who?.id ?? ''} fixed={[{ id: '', label: 'Nobody yet' }, ...(!t.parent && list.length > 1 ? [{ id: '+', label: 'Several people…' }] : [])]}
        items={list.map((p) => ({ id: p.id, label: nameOf(p), color: p.color, hint: t.lost && p.id === t.who?.id ? 'can’t open it any more' : undefined }))}
        onPick={(v) => { if (v === '+') setMany(new Set(t.who ? [t.who.id] : [])); else void give(t, list.find((p) => p.id === v) ?? null) }} />
      {mine && t.by !== t.who?.id && <Button kind="quiet" onClick={() => void handBack(t)}>Hand back</Button>}
    </div>
  )
}

function When({ t, can }: { t: Task; can: boolean }) {
  const [to, setTo] = useState<Day | null>(null)
  useEffect(() => setTo(null), [t.id, t.due])
  const now = today()
  if (!can) return <div className="line-in"><Icon name="plan" size={17} /><span>{t.due ? longDay(t.due) : 'No date'}</span></div>
  const others = to && t.due ? hanging(t) : []
  const move = (due: Day | null) => { if (due === t.due) return; if (due && t.due && hanging(t).length) setTo(due); else void setDue(t, due) }
  return (
    <>
      <div className="line-in">
        <Icon name="plan" size={17} />
        <input type="date" aria-label="Date" value={to ?? t.due ?? ''} min="2000-01-01" max="2099-12-31" onChange={(e) => { if (!e.target.value || e.target.validity.valid) move(e.target.value || null) }} />
        {t.due && <IconButton icon="left" label="A day earlier" size={14} onClick={() => move(plusDays(to ?? t.due!, -1))} />}
        {t.due && <IconButton icon="right" label="A day later" size={14} onClick={() => move(plusDays(to ?? t.due!, 1))} />}
        {t.due && <IconButton icon="close" label="No date" size={14} onClick={() => move(null)} />}
      </div>
      {!to && <div className="chips soon">{([['Today', now], ['Tomorrow', plusDays(now, 1)], ['Next week', plusDays(weekStart(now), 7)]] as const).filter(([, d]) => d !== t.due).map(([l, d]) => <button type="button" className="chip" key={l} onClick={() => move(d)}>{l}</button>)}</div>}
      {to && others.length > 0 && (
        <div className="shift">
          <p>{others.length === 1 ? 'One linked task comes' : `${others.length} linked tasks and steps come`} after this. Move {others.length === 1 ? 'it' : 'them'} along?</p>
          <ul>{others.slice(0, 8).map((o) => <li key={o.id}><span>{called(o)}</span><s>{shortDay(o.due!)}</s><b>{shortDay(shifted(o, t.due!, to))}</b></li>)}{others.length > 8 && <li>and {others.length - 8} more</li>}</ul>
          <div className="row tight"><Button kind="main" onClick={() => void setDue(t, to, others)}>Move all</Button><Button onClick={() => void setDue(t, to)}>Only this one</Button><IconButton icon="close" label="Don’t move" size={15} onClick={() => setTo(null)} /></div>
        </div>
      )}
    </>
  )
}

function Steps({ t, can, steps, done, open }: { t: Task; can: boolean; steps: Task[]; done: number; open: (t: Task) => void }) {
  const [title, setTitle] = useState('')
  const listed = steps.some((s) => s.row)
  if (!can && !steps.length) return null
  return (
    <section>
      <h3>Steps{steps.length > 0 && <small>{done} of {steps.length}</small>}</h3>
      <ul className="steps-in">
        {steps.map((s) => (
          <li key={s.id} className={s.state}>
            <RingButton t={s} size={18} /><button type="button" onClick={() => open(s)}>{called(s, true)}</button><Due t={s} />
            {s.who && <Avatar name={s.who.name} color={s.who.color} size={20} faint={s.lost} />}
          </li>
        ))}
      </ul>
      {listed ? <p className="hint">These are the items of the checklist. Add more there.</p> : can && (
        <form onSubmit={(e) => { e.preventDefault(); if (title.trim()) { void addStep(t, title.trim()); setTitle('') } }}><input aria-label="Add a step" placeholder="Add a step" maxLength={200} value={title} onChange={(e) => setTitle(e.target.value)} /></form>
      )}
    </section>
  )
}

/** Which plan it belongs to. The same thing can be a task of its own in each plan. */
function InPlan({ t, can }: { t: Task; can: boolean }) {
  useStore(plan, (v) => v.plans)
  const p = planOf(t.plan)
  const s = runOf(p)
  const over = plansOver(t.module)
  const name = p?.name ?? 'In a plan you can’t open'
  if (!can || (t.plan && !p)) return t.plan ? <div className="line-in"><Icon name="groups" size={17} /><span>{name}{s && `, ${s.name}`}</span></div> : null
  return (
    <div className="line-in">
      <Icon name="groups" size={17} />
      <Picker label="Plan" value={t.plan ?? ''} fixed={[{ id: '', label: 'Not in a plan' }, { id: '+', label: 'New plan…' }]} empty="No plan by that name."
        items={over.map((x) => ({ id: x.id, label: x.name, hint: x.module === t.module ? undefined : placeName(x.module) }))}
        onPick={async (id) => { const to = id === '+' ? await newPlan(t.module) : id || null; if (id !== '+' || to) void putIn(t, to) }} />
      {s && <small className="tally" data-tip={`${ranFor(s)}. ${timeLeft(s)}`}>{s.name}</small>}
    </div>
  )
}

const TIES: { value: Tie; label: string }[] = [{ value: 'link', label: 'Linked' }, { value: 'first', label: 'Comes first' }, { value: 'after', label: 'Comes after' }]
function Linked({ t, can, open, away }: { t: Task; can: boolean; open: (t: Task) => void; away?: boolean }) {
  const [finding, setFinding] = useState(false)
  const ties = tiesOf(t)
  if (!can && !ties.length) return null
  const have = new Set(ties.map((w) => w.id))
  const free = linkable(t).filter((x) => !have.has(x.id))
  return (
    <section>
      {ties.length > 0 && <h3>Linked tasks</h3>}
      <ul className="steps-in">
        {ties.map((w) => {
          const o = task(w.id)
          return (
            <li key={w.id} className={w.done ? 'done' : ''}>
              {o ? <RingButton t={o} size={18} /> : <Icon name="lock" size={16} />}
              {o ? <button type="button" onClick={() => open(o)}>{called(o)}</button> : <><span>Something you can’t open</span><AskFor what={`task:${w.id}`} /></>}
              {o && <Due t={o} />}
              {can && o ? <select className="tie" aria-label={`How “${called(o)}” is linked`} value={w.as} onChange={(e) => void setTie(t, w.id, e.target.value as Tie)}>{TIES.map((x) => <option key={x.value} value={x.value}>{x.label}</option>)}</select> : w.as !== 'link' && <small>{TIES.find((x) => x.value === w.as)!.label}</small>}
              {can && <IconButton icon="close" label="Take the link off" size={13} onClick={() => void setTie(t, w.id, null)} />}
            </li>
          )
        })}
      </ul>
      {can && (finding
        ? <Picker open label="Find a task to link" placeholder="Find a task to link" value="" empty={free.length ? 'Nothing matches that.' : `There is no other task in “${placeName(topOf(t.module))}” yet.`}
            items={free.map((x) => ({ id: x.id, label: called(x), icon: x.state === 'done' ? 'check' : 'task', hint: [whereIs(x), planOf(x.plan)?.name].filter(Boolean).join(', ') }))}
            close={() => setFinding(false)} onPick={(id) => void setTie(t, id, 'link')} />
        : <div className="row tight">
            <button type="button" className="adding" onClick={() => startLinking(t, away)} data-tip="Go to the tasks and click them"><Icon name="chain" size={15} />Pick {TASK}s to link</button>
            <button type="button" className="adding" onClick={() => setFinding(true)}><Icon name="search" size={14} />Find by name</button>
          </div>)}
    </section>
  )
}

function History({ t }: { t: Task }) {
  const [on, setOn] = useState(false)
  const [p, setP] = useState<TaskPast | null>(null)
  useEffect(() => { setOn(false); setP(null) }, [t.id])
  useEffect(() => { if (on) void api.get<TaskPast>(`/tasks/${t.id}`).then(setP).catch(() => {}) }, [on, t])
  return (
    <section>
      <button type="button" className="adding" aria-expanded={on} onClick={() => setOn(!on)}><Icon name={on ? 'down' : 'right'} size={12} />Record</button>
      {on && p && <>{p.first && <p className="hint">First planned for {shortDay(p.first)}.</p>}<Lines log={p.log} /></>}
    </section>
  )
}
const word = (s: string | null) => STATES.find((x) => x.value === s)?.label.toLowerCase() ?? s ?? ''
const other = (id: string | null) => (task(id) ? `“${called(task(id)!)}”` : 'another task')
const date = (d: string | null) => (d ? shortDay(d) : 'no date')
/** A line of the record in words. */
export function entry(l: TaskEntry): string {
  const to = l.now ?? 'nobody'
  switch (l.what) {
    case 'made': return `made it a ${TASK}`
    case 'title': return `called it “${l.now}”`
    case 'state': return `${l.now === 'done' ? 'finished it' : l.now === 'doing' && l.was === 'todo' ? 'started' : `set it back to ${word(l.now)}`}`
    case 'who': return !l.now ? `took it from ${l.was}` : l.now === l.by ? `took it on${l.was ? `, from ${l.was}` : ''}` : l.was ? `moved it from ${l.was} to ${to}` : `gave it to ${to}`
    case 'back': return `handed it back to ${to}`
    case 'due': return !l.was ? `set it for ${date(l.now)}` : l.now ? `moved it from ${date(l.was)} to ${date(l.now)}` : `took the date off, it was ${date(l.was)}`
    case 'wait': return `linked it to come after ${other(l.now)}`
    case 'unwait': return `took off that it comes after ${other(l.was)}`
    case 'link': return `linked it with ${other(l.now)}`
    case 'unlink': return `took off the link with ${other(l.was)}`
    case 'split': return `split it between ${l.now} people`
    case 'lost': return `${l.was} can’t open it any more`
    case 'found': return `${l.was} can open it again`
    case 'plan': {
      const [a, b] = [planOf(l.was)?.name, planOf(l.now)?.name]
      return !l.now ? `took it out of ${a ? `the plan “${a}”` : 'its plan'}` : b ? `put it in the plan “${b}”` : 'put it in another plan'
    }
    case 'gone': return 'deleted it from the canvas'
    case 'again': return 'brought it back'
    case 'dropped': return 'took it out of the plan'
    case 'branch': return `made the branch ${l.now}`
    case 'pushed': return `saw work on ${l.now}`
    case 'merged': return `saw ${l.now} merged`
  }
}
type Line = TaskEntry & { title?: string; task?: string }
/** The record as sentences. What somebody did to one task in one go is one sentence. */
export function Lines({ log, about, tick }: { log: Line[]; about?: boolean; /** Something in front of a sentence. */ tick?: (go: Line[], words: string) => React.ReactNode }) {
  return <ul className={`record ${tick ? 'ticked' : ''}`}>{sentences(log).map((g) => { const [l] = g; return <li key={l.id}>{tick?.(g, g.map(entry).join(', '))}<small data-tip={new Date(l.at).toLocaleString()}>{ago(l.at)}</small><span>{about && <b>{l.title}: </b>}{l.by ? `${l.by} ` : l.what === 'lost' || l.what === 'found' ? '' : 'Somebody '}{g.map(entry).join(', ')}{l.note && <q>{l.note}</q>}</span></li> })}</ul>
}
export function sentences<T extends Line>(log: T[]): T[][] {
  const goes: T[][] = []
  for (const l of log) {
    const last = goes.at(-1)?.[0]
    if (last && last.task === l.task && last.by === l.by && last.at - l.at < 120_000 && !l.note && !last.note) goes.at(-1)!.unshift(l)
    else goes.push([l])
  }
  return goes
}
