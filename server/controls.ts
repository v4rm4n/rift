import type { FastifyInstance } from 'fastify'
import { row, rows } from './db.ts'
import { body, refuse } from './http.ts'

/** What an admin decides for all of Rift, beside the limits. */
export type Controls = {
  /** Which lines the activity log keeps. The charts count everything either way. */
  log: 'all' | 'important'
  /** For how many days. */
  days: number
  /** How many people can have an account. Null: as many as like. */
  people: number | null
  /** Per person and month, for teams and individuals alike. Only used where Rift has teams. */
  price: number | null
  currency: string
}
const START: Controls = { log: 'all', days: 180, people: null, price: null, currency: 'USD' }
let now = START

export const controls = () => now
export async function loadControls() {
  const saved = await row<{ value: string }>(`SELECT value FROM setting WHERE key = 'controls'`)
  now = { ...START, ...(saved ? JSON.parse(saved.value) : {}) }
}

/** Is there room for one more account? */
export async function seatFree(): Promise<boolean> {
  if (now.people === null) return true
  return (await row('SELECT count(*)::int AS n FROM "user" WHERE banned IS NOT TRUE')).n < now.people
}
export const FULL = 'This Rift has as many people as it is set up for. Ask an admin to make room.'

/** Admin only, see where this is called. */
export function controlRoutes(app: FastifyInstance) {
  app.get('/api/admin/controls', async () => now)
  app.put<{ Body: any }>('/api/admin/controls', async (req) => {
    const b = body(req)
    const whole = (v: unknown, min: number, max: number): number => (typeof v === 'number' && Number.isInteger(v) && v >= min && v <= max ? v : refuse(400, `Pick a whole number from ${min} to ${max}.`))
    const next = { ...now }
    if (b.log !== undefined) next.log = b.log === 'important' ? 'important' : 'all'
    if (b.days !== undefined) next.days = whole(b.days, 1, 3650)
    if (b.people !== undefined) next.people = b.people === null ? null : whole(b.people, 1, 10_000_000)
    if (b.price !== undefined) next.price = b.price === null ? null : typeof b.price === 'number' && b.price >= 0 && b.price < 1e6 ? Math.round(b.price * 100) / 100 : refuse(400, 'A price is a number, 0 or more.')
    if (b.currency !== undefined) next.currency = /^[A-Z]{3}$/.test(String(b.currency)) ? b.currency : refuse(400, 'A currency is three letters, such as USD or INR.')
    await rows(`INSERT INTO setting VALUES ('controls', $1) ON CONFLICT (key) DO UPDATE SET value = $1`, [JSON.stringify(next)])
    now = next
    return now
  })
}
