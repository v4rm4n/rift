import { daysBetween, plusDays, type Day } from '../../../shared/model.ts'

/** Days as people say them. A day is the same day everywhere; only "today" depends on where someone is. */
const two = (n: number) => String(n).padStart(2, '0')
export const dayOf = (d: Date | number): Day => { const x = new Date(d); return `${x.getFullYear()}-${two(x.getMonth() + 1)}-${two(x.getDate())}` }
export const today = () => dayOf(Date.now())
const parts = (d: Day, o: Intl.DateTimeFormatOptions) => new Date(d).toLocaleDateString(undefined, { ...o, timeZone: 'UTC' })
export const weekday = (d: Day) => parts(d, { weekday: 'short' })
export const longDay = (d: Day) => parts(d, { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' })
export const monthOf = (d: Day) => parts(d, { month: 'long', year: 'numeric' })
/** Monday to Sunday. */
export const weekStart = (d: Day) => plusDays(d, -((new Date(d).getUTCDay() + 6) % 7))
export const monthStart = (d: Day) => `${d.slice(0, 7)}-01`
export const nextMonth = (d: Day, by = 1) => { const x = new Date(monthStart(d)); x.setUTCMonth(x.getUTCMonth() + by); return x.toISOString().slice(0, 10) }
export const shortDay = (d: Day) => parts(d, { day: 'numeric', month: 'short', ...(Math.abs(daysBetween(today(), d)) < 300 ? {} : { year: 'numeric' }) })
export function sayDay(d: Day): string {
  const n = daysBetween(today(), d)
  return n === 0 ? 'Today' : n === 1 ? 'Tomorrow' : n === -1 ? 'Yesterday' : n > 1 && n < 7 ? weekday(d) : shortDay(d)
}

/** How much of the calendar is in view, from a single day to ten years. */
export type Span = 'day' | 'week' | 'month' | 'year' | 'decade'
export const SPANS: { value: Span; label: string }[] = [{ value: 'day', label: 'Day' }, { value: 'week', label: 'Week' }, { value: 'month', label: 'Month' }, { value: 'year', label: 'Year' }, { value: 'decade', label: 'Decade' }]
export const startOf = (s: Span, d: Day): Day => (s === 'day' ? d : s === 'week' ? weekStart(d) : s === 'month' ? monthStart(d) : s === 'year' ? `${d.slice(0, 4)}-01-01` : `${d.slice(0, 3)}0-01-01`)
const after = (s: Span, start: Day, n: number): Day => (s === 'day' ? plusDays(start, n) : s === 'week' ? plusDays(start, 7 * n) : s === 'month' ? nextMonth(start, n) : `${+start.slice(0, 4) + n * (s === 'year' ? 1 : 10)}-01-01`)
export const endOf = (s: Span, d: Day): Day => plusDays(after(s, startOf(s, d), 1), -1)
export const within = (s: Span, at: Day, d: Day) => d >= startOf(s, at) && d <= endOf(s, at)
/** The period `n` further on. Coming back to the present lands on today, so a closer look shows this week and not the first of the month. */
export function further(s: Span, at: Day, n: number): Day {
  const d = after(s, startOf(s, at), n)
  if (d < '2000-01-01' || d > '2099-12-31') return at
  return within(s, d, today()) ? today() : d
}
export const spanName = (s: Span, at: Day): string => {
  const from = startOf(s, at)
  return s === 'day' ? longDay(at) : s === 'week' ? `${shortDay(from)} to ${shortDay(endOf(s, at))}` : s === 'month' ? monthOf(at) : s === 'year' ? at.slice(0, 4) : `${from.slice(0, 4)} to ${endOf(s, at).slice(0, 4)}`
}
export const monthName = (d: Day) => parts(d, { month: 'short' })
/** How many days there are from one to the other, both included. */
export const daysOf = (from: Day, to: Day) => daysBetween(from, to) + 1
