import type { FastifyInstance } from 'fastify'
import { newId } from '../shared/model.ts'
import { controls } from './controls.ts'
import { row, rows } from './db.ts'
import { body, refuse, text } from './http.ts'
import { rulesFor, setRules } from './limits.ts'

/**
 * Teams, for a Rift that serves more than one organisation. Off unless RIFT_TEAMS=on; until
 * then nobody sees any of it and everyone is in one Rift together, as ever.
 *
 *  - An account is one person on their own, or a team. Both cost the same for each person.
 *  - People find the others in their team by name, and anyone else only by their exact email
 *    address. Sharing itself works the same across teams.
 *  - A team has seats, limits of its own for the people in it, and leads who see who is in
 *    it and what they use. Not even leads see modules that weren't shared with them.
 *
 * Not here yet: signing up without an invite, and a payment provider. `seat_day` keeps what
 * a bill would be made from.
 */
export const TEAMS = process.env.RIFT_TEAMS === 'on'

export const teamOf = async (userId: string) =>
  (await row<{ id: string; name: string; lead: boolean }>('SELECT t.id, t.name, p.lead FROM team_person p JOIN team t ON t.id = p.team_id WHERE p.user_id = $1', [userId])) ?? null

/** Who someone may pick by name: their team, and people they already share a module with. */
export const reachable = (userId: string) => rows(
  `SELECT id, name, email FROM "user" u WHERE banned IS NOT TRUE AND (id = $1
     OR id IN (SELECT o.user_id FROM team_person me JOIN team_person o ON o.team_id = me.team_id WHERE me.user_id = $1)
     OR id IN (SELECT o.user_id FROM member me JOIN member o ON o.module_id = me.module_id WHERE me.user_id = $1)) ORDER BY name`, [userId])

/** Deactivated people don't take a seat. */
const TAKEN = `(SELECT count(*) FROM team_person p JOIN "user" u ON u.id = p.user_id WHERE p.team_id = t.id AND u.banned IS NOT TRUE)::int`
/** Put someone in a team, if it still has a seat. Says whether it did. */
export async function joinTeam(userId: string, teamId: string): Promise<boolean> {
  return !!(await row(
    `INSERT INTO team_person(user_id, team_id) SELECT $1, t.id FROM team t WHERE t.id = $2 AND (t.seats IS NULL OR ${TAKEN} < t.seats)
     ON CONFLICT (user_id) DO UPDATE SET team_id = EXCLUDED.team_id, lead = false RETURNING user_id`, [userId, teamId]))
}

/** Note how many people each account has today. The highest count of the day stands. */
export async function countSeats() {
  if (!TEAMS) return
  await rows(
    `INSERT INTO seat_day SELECT current_date, COALESCE(p.team_id, ''), count(*) FROM "user" u LEFT JOIN team_person p ON p.user_id = u.id WHERE u.banned IS NOT TRUE GROUP BY 2
     ON CONFLICT (day, team_id) DO UPDATE SET people = GREATEST(seat_day.people, EXCLUDED.people)`)
}

const MEMBERS = `SELECT u.id, u.name, u.email, p.lead, COALESCE(x.bytes, 0) AS bytes, COALESCE(x.modules, 0) AS modules
  FROM team_person p JOIN "user" u ON u.id = p.user_id LEFT JOIN usage x ON x.user_id = u.id WHERE p.team_id = $1 AND u.banned IS NOT TRUE ORDER BY u.name`

export function teamRoutes(app: FastifyInstance) {
  if (!TEAMS) return
  /** For a lead: the people in their team and what they use. */
  app.get('/api/team', async (req) => {
    const t = await teamOf(req.who.id)
    if (!t?.lead) return refuse(403, 'Only the people who look after a team can see this.')
    return { name: t.name, people: await rows(MEMBERS, [t.id]) }
  })
  /** Someone outside the team, by their whole address. */
  app.get<{ Querystring: { email?: string } }>('/api/people/find', async (req) => {
    if (req.who.guest) refuse(403, 'Guests can’t do that.')
    return (await row('SELECT id, name, email FROM "user" WHERE email = $1 AND banned IS NOT TRUE', [String(req.query.email ?? '').trim().toLowerCase()])) ?? refuse(404, 'Nobody here has that address.')
  })
}

/** Admin only, see where this is called. */
export function teamAdminRoutes(app: FastifyInstance) {
  const slugOf = (v: unknown) => (typeof v === 'string' && /^[a-z0-9](-?[a-z0-9]){1,39}$/.test(v) ? v : refuse(400, 'A short name is 2 to 40 small letters and digits, with dashes between them.'))
  const seatsOf = (v: unknown) => (v === null || v === undefined ? null : typeof v === 'number' && Number.isInteger(v) && v > 0 && v < 1e6 ? v : refuse(400, 'Seats are a whole number, 1 or more.'))
  const free = async (slug: string, id = '') => { if (await row('SELECT 1 FROM team WHERE slug = $1 AND id <> $2', [slug, id])) refuse(409, 'Another team has that short name.') }

  app.get('/api/admin/teams', async () => {
    const teams = await rows(`SELECT t.id, t.slug, t.name, t.seats, ${TAKEN} AS people,
      COALESCE((SELECT sum(x.bytes) FROM usage x JOIN team_person p ON p.user_id = x.user_id WHERE p.team_id = t.id), 0)::bigint AS bytes FROM team t ORDER BY t.name`)
    const alone = (await row('SELECT count(*)::int AS n FROM "user" u WHERE banned IS NOT TRUE AND NOT EXISTS (SELECT 1 FROM team_person p WHERE p.user_id = u.id)')).n
    const { price, currency } = controls()
    return { price, currency, alone, teams: await Promise.all(teams.map(async (t) => ({ ...t, own: await rulesFor('team', t.id) }))) }
  })
  /** People per day and account since a date, for a bill. */
  app.get<{ Querystring: { from?: string } }>('/api/admin/seats', async (req) => {
    const from = /^\d{4}-\d\d-\d\d$/.test(req.query.from ?? '') ? req.query.from : null
    return rows(`SELECT to_char(day, 'YYYY-MM-DD') AS day, NULLIF(team_id, '') AS team, people FROM seat_day WHERE day >= COALESCE($1::date, current_date - 31) ORDER BY day, team_id LIMIT 100000`, [from])
  })
  app.post<{ Body: any }>('/api/admin/teams', async (req) => {
    const b = body(req)
    const [name, slug, seats, id] = [text(b.name, 80, 'The name'), slugOf(b.slug), seatsOf(b.seats), newId()]
    await free(slug)
    await rows('INSERT INTO team(id, slug, name, seats) VALUES ($1, $2, $3, $4)', [id, slug, name, seats])
    return { id }
  })
  const team = async (id: string) => (await row('SELECT * FROM team WHERE id = $1', [id])) ?? refuse(404, 'No such team.')
  app.patch<{ Params: { id: string }; Body: any }>('/api/admin/teams/:id', async (req) => {
    const b = body(req)
    const t = await team(req.params.id)
    const slug = b.slug === undefined ? t.slug : slugOf(b.slug)
    await free(slug, t.id)
    await rows('UPDATE team SET name = $2, slug = $3, seats = $4 WHERE id = $1', [t.id, b.name === undefined ? t.name : text(b.name, 80, 'The name'), slug, b.seats === undefined ? t.seats : seatsOf(b.seats)])
    if (b.limits) await setRules('team', t.id, b.limits)
    return {}
  })
  /** The people stay, as individuals, with everything they have. */
  app.delete<{ Params: { id: string } }>('/api/admin/teams/:id', async (req) => {
    await rows('DELETE FROM team WHERE id = $1', [req.params.id])
    await rows(`DELETE FROM limit_rule WHERE scope = 'team' AND subject = $1`, [req.params.id])
    return {}
  })
  app.get<{ Params: { id: string } }>('/api/admin/teams/:id/people', async (req) => rows(MEMBERS, [(await team(req.params.id)).id]))
  app.put<{ Params: { id: string; user: string }; Body: any }>('/api/admin/teams/:id/people/:user', async (req) => {
    const t = await team(req.params.id)
    const { user } = req.params
    if (!(await row('SELECT 1 FROM "user" WHERE id = $1 AND banned IS NOT TRUE', [user]))) refuse(404, 'No such person.')
    if ((await teamOf(user))?.id !== t.id && !(await joinTeam(user, t.id))) refuse(403, `${t.name} has no seat left.`)
    if (typeof body(req).lead === 'boolean') await rows('UPDATE team_person SET lead = $2 WHERE user_id = $1', [user, body(req).lead])
    return {}
  })
  app.delete<{ Params: { id: string; user: string } }>('/api/admin/teams/:id/people/:user', async (req) => {
    await rows('DELETE FROM team_person WHERE team_id = $1 AND user_id = $2', [req.params.id, req.params.user])
    return {}
  })
}
