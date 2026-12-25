import { STATES, type Task } from '../../../shared/model.ts'
import { longDay, sayDay, today } from '../lib/days.ts'
import { called, canWork, goTo, isMe, nextState, setState, share, stepsOf, task, waits, whereIs, wholeModule } from '../lib/tasks.ts'
import { GitChip } from './Git.tsx'
import { Icon } from './icons.tsx'
import { Avatar } from './kit.tsx'

/** How far along something is: an empty ring, one filling up, or a ticked disc. */
export function Ring({ at, size = 20 }: { at: number; size?: number }) {
  const c = 2 * Math.PI * 8
  return (
    <svg className={`ring ${at >= 1 ? 'full' : at > 0 ? 'some' : ''}`} width={size} height={size} viewBox="0 0 24 24" fill="none" strokeWidth="3" strokeLinecap="round" aria-hidden>
      <circle cx="12" cy="12" r="8" />
      {at > 0 && at < 1 && <circle className="arc" cx="12" cy="12" r="8" strokeDasharray={`${at * c} ${c}`} transform="rotate(-90 12 12)" />}
      {at >= 1 && <path d="M8.3 12.4L11 15L16 9.4" strokeWidth="2.4" />}
    </svg>
  )
}
/** The linked task that has to come first, by name. */
const held = (t: Task) => { const o = task(t.waits.find((w) => !w.done)?.id); return o ? `“${called(o)}”` : 'another' }
const DO = { todo: 'Start', doing: 'Finish', done: 'Open again' } as const
/** The ring as a button that moves a task one state on. */
export function RingButton({ t, size }: { t: Task; size?: number }) {
  const label = STATES.find((s) => s.value === t.state)!.label
  return <button type="button" className="ringing" disabled={!canWork(t)} aria-label={`${called(t)}: ${label}. ${DO[t.state]}`} data-tip={canWork(t) ? `${label}. Click to ${DO[t.state].toLowerCase()}` : label} onClick={() => void setState(t, nextState(t.state))}><Ring at={share(t)} size={size} /></button>
}
export function Due({ t }: { t: Pick<Task, 'due' | 'state'> }) {
  if (!t.due) return null
  const late = t.due < today() && t.state !== 'done'
  return <span className={`due ${late ? 'late' : t.due === today() && t.state !== 'done' ? 'now' : ''}`} data-tip={longDay(t.due)}>{sayDay(t.due)}</span>
}
export const Count = ({ t }: { t: Task }) => { const s = stepsOf(t); return s.length > 0 ? <span className="tally" data-tip="Steps done">{s.filter((x) => x.state === 'done').length} of {s.length}</span> : null }

/** One line of a list. Its name leads to the work, or to `pick` in the large view. */
export function TaskRow({ t, own, on, pick, grab, children }: { t: Task; own?: boolean; on?: boolean; pick?: (t: Task) => void; grab?: (e: React.PointerEvent<HTMLElement>, t: Task) => void; children?: React.ReactNode }) {
  const whole = task(t.parent)
  const faces = t.who ? [] : [...new Map(stepsOf(t).flatMap((s) => (s.who ? [[s.who.id, s.who] as const] : []))).values()]
  return (
    <li className={`task ${t.state} ${on ? 'on' : ''}`} data-task={t.id}>
      <RingButton t={t} />
      <button type="button" className="what" onPointerDown={grab && ((e) => grab(e, t))} onClick={() => (pick ? pick(t) : void goTo(t))} onDoubleClick={() => void goTo(t)}>
        <b>{called(t)}</b>
        <small>{waits(t) && <span className="held"><Icon name="clock" size={12} />After {held(t)}</span>}{whole && t.title ? <span>{whole.title}</span> : null}{!wholeModule(t) && <span>{whereIs(t)}</span>}{wholeModule(t) && <span>Module</span>}<Count t={t} /><GitChip t={t} />{t.said > 0 && <span className="held" data-tip={t.said === 1 ? 'One comment' : `${t.said} comments`}><Icon name="comment" size={12} />{t.said}</span>}</small>
      </button>
      <Due t={t} />
      {!own && (t.who ? <Avatar name={t.who.name} color={t.who.color} size={24} faint={t.lost} /> : faces.length ? <span className="several-faces">{faces.slice(0, 4).map((w) => <Avatar key={w.id} name={w.name} color={w.color} size={24} />)}</span> : <span className="nobody" data-tip="Nobody has this yet" />)}
      {children}
    </li>
  )
}
export const nameOf = (w: { id: string; name: string }) => (isMe(w.id) ? 'You' : w.name)
