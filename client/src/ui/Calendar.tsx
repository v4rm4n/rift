import { daysBetween, plusDays, type Day } from '../../../shared/model.ts'
import { endOf, further, longDay, monthName, monthOf, nextMonth, spanName, SPANS, startOf, today, weekday, weekStart, within, type Span } from '../lib/days.ts'
import { Icon } from './icons.tsx'
import { IconButton, Segments } from './kit.tsx'
import { Ring } from './PlanBits.tsx'

/** Something with a date. `share` runs from 0 to 1, where 1 is done. */
export type Dated = { id: string; day: Day; title: string; share: number }
export type View = { span: Span; at: Day }
const wider: Record<Span, Span> = { day: 'week', week: 'month', month: 'year', year: 'decade', decade: 'decade' }
const run = (from: Day, n: number) => Array.from({ length: n }, (_, i) => plusDays(from, i))
const dots = (n: number) => Math.min(n, 3)

type Props = {
  view: View
  set: (v: View) => void
  items: Dated[]
  /** The narrow one beside the canvas. */
  small?: boolean
  /** A stretch of time to point out, such as a sprint. */
  band?: { from: Day; to: Day }
  pick?: (id: string) => void
  grab?: (e: React.PointerEvent<HTMLElement>, id: string) => void
}

/**
 * One calendar for the plan and the record, from a day to ten years. Clicking the name of
 * the period looks wider, clicking something in it looks closer, and changing how much is
 * in view never moves away from the day one was at.
 */
export function Calendar({ view, set, items, small, band, pick, grab }: Props) {
  const { span, at } = view
  const now = today()
  const by = new Map<Day, Dated[]>()
  for (const x of items) by.set(x.day, [...(by.get(x.day) ?? []), x])
  const left = (d: Day) => (by.get(d) ?? []).filter((x) => x.share < 1).length
  const go = (s: Span, d: Day) => set({ span: s, at: d })
  const up = span !== 'decade'
  const name = small && (span === 'week' || span === 'day') ? monthOf(at) : spanName(span, at)
  // A click on the day that is open goes back to its week.
  const toDay = (d: Day) => (span === 'day' && d === at ? go('week', d) : go('day', d))
  const cell = (d: Day) => ({ 'data-day': d, 'aria-label': `${longDay(d)}, ${left(d)} to do` })
  const look = (d: Day) => `${span === 'day' && d === at ? 'on' : ''} ${d === now ? 'now' : ''} ${d < now ? 'past' : ''} ${band && d >= band.from && d <= band.to ? 'within' : ''}`

  return (
    <div className={`cal ${small ? 'small' : ''} ${span}`} role="group" aria-label="Calendar">
      <header>
        <IconButton icon="left" label="Earlier" size={small ? 13 : 16} onClick={() => go(span, further(span, at, -1))} />
        <button type="button" className="period" disabled={!up} data-tip={up ? 'Look wider' : undefined} onClick={() => go(small && span === 'day' ? 'month' : wider[span], at)}>{name}{up && <Icon name="down" size={11} />}</button>
        <IconButton icon="right" label="Later" size={small ? 13 : 16} onClick={() => go(span, further(span, at, 1))} />
        {(!within(span, at, now) || (span !== 'week' && small)) && <button type="button" className="textlink" onClick={() => go(small ? 'week' : span, now)}>{small && within(span, at, now) ? 'This week' : 'Today'}</button>}
        {!small && <Segments label="How much to see" value={span} onChange={(s) => go(s, at)} options={SPANS} />}
      </header>

      {(span === 'week' || span === 'day') && (
        <div className="strip-days">{run(weekStart(at), 7).map((d) => (
          <button type="button" key={d} {...cell(d)} aria-pressed={span === 'day' && d === at} className={look(d)} onClick={() => toDay(d)}><small>{weekday(d).slice(0, 2)}</small><b>{+d.slice(8)}</b><i data-n={dots(left(d))} /></button>
        ))}</div>
      )}

      {span === 'month' && (() => {
        const from = weekStart(startOf('month', at))
        const weeks = Math.ceil((daysBetween(from, endOf('month', at)) + 1) / 7)
        return (
          <div className="month-days">
            {run(from, 7).map((d) => <small key={d}>{small ? weekday(d).slice(0, 2) : weekday(d)}</small>)}
            {run(from, weeks * 7).map((d) => {
              const there = by.get(d) ?? []
              const most = there.length > 3 ? 2 : 3
              const cls = `day ${look(d)} ${within('month', at, d) ? '' : 'other'}`
              if (small) return <button type="button" key={d} {...cell(d)} className={cls} onClick={() => go('day', d)}><b>{+d.slice(8)}</b><i data-n={dots(left(d))} /></button>
              return (
                <div key={d} data-day={d} className={cls}>
                  <button type="button" className="date" aria-label={cell(d)['aria-label']} onClick={() => go('day', d)}>{+d.slice(8)}</button>
                  {there.slice(0, most).map((x) => <button type="button" key={x.id} className={`entry ${x.share >= 1 ? 'done' : d < now ? 'late' : ''}`} data-tip={x.title} onPointerDown={grab && ((e) => grab(e, x.id))} onClick={() => (pick ? pick(x.id) : go('day', d))}><Ring at={x.share} size={14} /><span>{x.title}</span></button>)}
                  {there.length > most && <button type="button" className="more" onClick={() => go('day', d)}>{there.length - most} more</button>}
                  <i data-n={dots(left(d))} />
                </div>
              )
            })}
          </div>
        )
      })()}

      {span === 'year' && (
        <div className="months">{Array.from({ length: 12 }, (_, i) => nextMonth(startOf('year', at), i)).map((m) => {
          const days = run(m, +endOf('month', m).slice(8))
          const n = days.reduce((s, d) => s + (by.get(d)?.length ?? 0), 0)
          return (
            <button type="button" key={m} className={within('month', m, now) ? 'now' : ''} aria-label={`${monthOf(m)}, ${n} ${n === 1 ? 'task' : 'tasks'}`} onClick={() => go('month', within('month', m, now) ? now : m)}>
              <b>{monthName(m)}</b><small>{n || ''}</small>
              {!small && <span className="mini" aria-hidden>{days.map((d, i) => <i key={d} style={i ? undefined : { gridColumnStart: ((new Date(d).getUTCDay() + 6) % 7) + 1 }} data-n={dots(by.get(d)?.length ?? 0)} className={!left(d) && by.has(d) ? 'done' : ''} />)}</span>}
            </button>
          )
        })}</div>
      )}

      {span === 'decade' && (() => {
        const count = new Map<string, number>()
        for (const x of items) for (const k of [x.day.slice(0, 4), x.day.slice(0, 7)]) count.set(k, (count.get(k) ?? 0) + 1)
        const from = +startOf('decade', at).slice(0, 4)
        const top = Math.max(1, ...[...count].filter(([k]) => k.length > 4).map(([, n]) => n))
        return (
          <div className="years">{Array.from({ length: 10 }, (_, i) => String(from + i)).map((y) => (
            <button type="button" key={y} className={now.startsWith(y) ? 'now' : ''} aria-label={`${y}, ${count.get(y) ?? 0} ${count.get(y) === 1 ? 'task' : 'tasks'}`} onClick={() => go('year', now.startsWith(y) ? now : `${y}-01-01`)}>
              <b>{y}</b><small>{count.get(y) ?? ''}</small>
              {!small && <span className="busy" aria-hidden>{Array.from({ length: 12 }, (_, m) => <i key={m} style={{ height: `${Math.round(((count.get(`${y}-${String(m + 1).padStart(2, '0')}`) ?? 0) / top) * 100)}%` }} />)}</span>}
            </button>
          ))}</div>
        )
      })()}
    </div>
  )
}
