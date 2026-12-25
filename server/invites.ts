import { randomBytes } from 'node:crypto'
import type { FastifyInstance, FastifyRequest } from 'fastify'
import { newId, type Invite, type InviteAsk } from '../shared/model.ts'
import { auth } from './auth.ts'
import { FULL, seatFree } from './controls.ts'
import { row, rows } from './db.ts'
import { notify, treeChanged } from './docs.ts'
import { body, refuse, SITE, text } from './http.ts'
import { inviteMail, MAIL, MAIL_PROBLEM, send, testMail } from './mail.ts'
import { log } from './metrics.ts'
import { joinTeam, TEAMS, teamOf } from './teams.ts'

const DAYS = 7
const until = `now() + interval '${DAYS} days'`
const token = () => randomBytes(24).toString('base64url')

/** Where an invite leads: the site's own address, or the one the admin is using while there is none. */
export const base = (req: FastifyRequest) => SITE ?? `${req.protocol}://${req.headers.host}`
const link = (req: FastifyRequest, t: string) => `${base(req)}/invite/${t}`

/** Addresses in whatever was pasted: one a line, with commas, or as Name <address>. */
export function addresses(v: string) {
  const found = new Set<string>()
  const odd: string[] = []
  for (const part of v.split(/[\n,;]+/).map((s) => s.trim()).filter(Boolean)) {
    const inner = /<([^<>]+)>$/.exec(part)
    for (const a of inner ? [inner[1].trim()] : part.split(/\s+/)) {
      if (/^[^\s@<>"(),:;\\]+@[^\s@<>"(),:;\\]+\.[^\s@<>"(),:;\\]+$/.test(a) && a.length <= 200) found.add(a.toLowerCase())
      else odd.push(a.slice(0, 80))
    }
  }
  return { found: [...found], odd }
}

/** The invite behind a link, while it still counts. */
const open = (t: string) => row(`SELECT i.*, u.name AS by FROM invite i LEFT JOIN "user" u ON u.id = COALESCE(i.for_id, i.by_id) WHERE i.token = $1 AND i.expires_at > now()`, [t])

/** For people holding an invite, before they have an account. */
export function inviteDoor(app: FastifyInstance, brake: (req: FastifyRequest) => void) {
  const gone = () => refuse(404, 'This invite has been used, cancelled, or has run out. Ask for a new one.')
  app.get<{ Params: { token: string } }>('/api/invites/:token', async (req) => {
    brake(req)
    const i = (await open(req.params.token)) ?? gone()
    return { email: i.email, by: i.by ?? 'Someone' }
  })
  app.post<{ Params: { token: string }; Body: any }>('/api/invites/:token', async (req, reply) => {
    brake(req)
    const name = text(body(req).name, 80, 'Your name')
    const { password } = body(req)
    if (typeof password !== 'string' || password.length < 8 || password.length > 128) refuse(400, 'Pick a password of 8 to 128 characters.')
    if (!(await seatFree())) refuse(403, FULL)
    // Taking the invite out first means a link can't be used twice at the same moment.
    const i = (await row('DELETE FROM invite WHERE token = $1 AND expires_at > now() RETURNING *', [req.params.token])) ?? gone()
    try {
      const { user } = await auth.api.createUser({ body: { name, email: i.email, password, role: i.admin ? 'admin' : 'user' } })
      if (i.team_id) await joinTeam(user.id, i.team_id)
      log('user-joined', user.id)
    } catch (e) {
      if (await row('SELECT 1 FROM "user" WHERE email = $1', [i.email])) refuse(409, 'You already have an account. Sign in with it.')
      await rows('INSERT INTO invite SELECT * FROM jsonb_populate_record(NULL::invite, $1) ON CONFLICT DO NOTHING', [JSON.stringify(i)])
      throw e
    }
    const res = await auth.api.signInEmail({ body: { email: i.email, password }, asResponse: true })
    for (const c of res.headers.getSetCookie()) reply.header('set-cookie', c)
    return {}
  })
}

const list = (some: string[]) => (some.length > 3 ? `${some.slice(0, 2).join(', ')} and ${some.length - 2} more` : some.join(', ').replace(/, ([^,]*)$/, ' and $1'))
/** The addresses in a request, or a clear no. */
function wanted(v: unknown, most: number) {
  const { found, odd } = addresses(text(v, 20_000, 'The list of addresses'))
  if (odd.length) refuse(400, `${odd.slice(0, 3).join(', ')} ${odd.length === 1 ? 'doesn’t' : 'don’t'} look like email addresses.`)
  if (found.length > most) refuse(400, `That’s a lot at once. Name up to ${most} people at a time.`)
  return found
}
const ASKS = `SELECT a.*, b.name AS by_name, CASE WHEN a.state <> 'invited' THEN a.state WHEN u.id IS NOT NULL THEN 'joined' WHEN i.id IS NULL THEN 'lapsed' ELSE 'invited' END AS now
  FROM invite_ask a JOIN "user" b ON b.id = a.by_id LEFT JOIN "user" u ON u.email = a.email LEFT JOIN invite i ON i.email = a.email AND i.expires_at > now()`
const shown = (a: any): InviteAsk => ({ id: a.id, email: a.email, note: a.note, at: +a.at, by: { id: a.by_id, name: a.by_name }, state: a.now })
/** Someone invited these people, so nobody needs to decide about them any more. */
const settled = (emails: string[]) => rows(`UPDATE invite_ask SET state = 'invited', decided_at = now() WHERE state = 'open' AND email = ANY($1) RETURNING by_id, email`, [emails])

/** For everyone with an account: asking the admins to invite someone. */
export function askRoutes(app: FastifyInstance) {
  const member = (req: FastifyRequest) => (req.who.guest ? refuse(403, 'Guests can’t do that.') : req.who)
  app.get('/api/invite-asks', async (req): Promise<InviteAsk[]> => (await rows(`${ASKS} WHERE a.by_id = $1 ORDER BY a.at DESC, a.email LIMIT 200`, [member(req).id])).map(shown))

  app.post<{ Body: any }>('/api/invite-asks', async (req) => {
    const who = member(req)
    const found = wanted(body(req).emails, 20)
    const note = typeof body(req).note === 'string' ? body(req).note.trim().slice(0, 300) : ''
    const here = new Set((await rows('SELECT email FROM "user" WHERE email = ANY($1)', [found])).map((u) => u.email as string))
    const ask = found.filter((e) => !here.has(e))
    const waiting = (await row(`SELECT count(*)::int AS n FROM invite_ask WHERE by_id = $1 AND state = 'open' AND NOT email = ANY($2)`, [who.id, ask])).n
    if (waiting + ask.length > 50) refuse(400, 'You have 50 requests waiting already. Give the admins a moment.')
    // Someone who was turned down, or whose invite ran out, may be asked for again.
    const made = await rows(
      `INSERT INTO invite_ask(id, email, by_id, note) SELECT i, e, $3, $4 FROM unnest($1::text[], $2::text[]) AS x(i, e)
       ON CONFLICT (email, by_id) DO UPDATE SET note = $4, at = now(), decided_at = NULL, state = 'open' WHERE invite_ask.state <> 'open' RETURNING email`,
      [ask.map(() => newId()), ask, who.id, note])
    const sent = (await rows('SELECT email FROM invite WHERE email = ANY($1) AND expires_at > now()', [ask])).map((i) => i.email as string)
    if (sent.length) await settled(sent)
    const fresh = made.map((a) => a.email as string).filter((e) => !sent.includes(e))
    if (fresh.length) {
      const admins = await rows(`SELECT id FROM "user" WHERE role = 'admin' AND banned IS NOT TRUE AND id <> $1`, [who.id])
      await notify(admins.map((a) => a.id), `${who.name} would like to have ${list(fresh)} invited.`, null, '/settings/people')
      log('invite-asked', who.id, null, fresh.join(', '))
      treeChanged()
    }
    return { asked: fresh.length, known: [...here], invited: sent.length, waiting: ask.length - fresh.length - sent.length }
  })

  /** Withdraw a request, or clear a decided one from the list. */
  app.delete<{ Params: { id: string } }>('/api/invite-asks/:id', async (req) => {
    await rows('DELETE FROM invite_ask WHERE id = $1 AND by_id = $2', [req.params.id, member(req).id])
    treeChanged()
    return {}
  })
}

/** Admin only, see where this is called. */
export function inviteRoutes(app: FastifyInstance) {
  const shape = `i.id, i.email, i.token, i.admin, i.at, i.expires_at, i.sent_at, i.problem, f.name AS for_name`
  const mail = async (req: FastifyRequest, i: any): Promise<string | null> => {
    // Someone who was asked for hears from the person who asked, not from an admin they may not know.
    const by = i.for_id && (await row('SELECT name FROM "user" WHERE id = $1', [i.for_id]))?.name
    const problem = await send(i.email, inviteMail(by || req.who.name, link(req, i.token), DAYS))
    await rows('UPDATE invite SET problem = $2, sent_at = CASE WHEN $2::text IS NULL THEN now() ELSE sent_at END WHERE id = $1', [i.id, problem])
    return problem
  }

  /** Invite the people who don't have an account or an invite yet, and email them their links. Someone who was asked for joins the team of whoever asked. */
  const invite = async (req: FastifyRequest, some: { email: string; for: string | null }[], admin: boolean, byMail: boolean, team: string | null = null) => {
    await rows('DELETE FROM invite WHERE expires_at <= now() AND email = ANY($1)', [some.map((s) => s.email)])
    const fresh: any[] = []
    for (const s of some) {
      const i = await row(`INSERT INTO invite(id, email, token, admin, by_id, for_id, team_id, expires_at) SELECT $1, $2, $3, $4, $5, $6, $7, ${until}
        WHERE NOT EXISTS (SELECT 1 FROM "user" WHERE email = $2) ON CONFLICT (email) DO NOTHING RETURNING *`,
        [newId(), s.email, token(), admin, req.who.id, s.for, team ?? (TEAMS && s.for ? (await teamOf(s.for))?.id ?? null : null)])
      if (i) { fresh.push(i); log('user-invited', req.who.id, null, s.email) }
    }
    const problems = MAIL && byMail ? (await Promise.all(fresh.map((i) => mail(req, i)))).filter(Boolean) : []
    return { made: fresh.length, unsent: problems.length }
  }
  const tell = async (req: FastifyRequest, done: { by_id: string; email: string }[], what: (emails: string) => string) => {
    for (const id of new Set(done.map((a) => a.by_id))) {
      if (id !== req.who.id) await notify([id], what(list(done.filter((a) => a.by_id === id).map((a) => a.email))), null, '/settings/invite')
    }
    treeChanged()
  }

  /** Say yes or no to requests from other people, one or many. */
  app.post<{ Body: any }>('/api/admin/invite-asks', async (req) => {
    const ids = (Array.isArray(body(req).ids) ? body(req).ids : []).filter((x: unknown) => typeof x === 'string').slice(0, 200)
    const yes = body(req).approve === true
    const open = await rows(`SELECT * FROM invite_ask WHERE id = ANY($1) AND state = 'open' ORDER BY at`, [ids])
    if (!open.length) refuse(409, 'Someone has already dealt with that.')
    if (!yes) {
      const done = await rows<{ by_id: string; email: string }>(`UPDATE invite_ask SET state = 'declined', decided_at = now() WHERE id = ANY($1) AND state = 'open' RETURNING by_id, email`, [ids])
      await tell(req, done, (e) => `${req.who.name} decided not to invite ${e}.`)
      return { made: 0, unsent: 0 }
    }
    // Two people may have asked for the same person. The first one gets to do the inviting.
    const first = new Map(open.map((a) => [a.email as string, a.by_id as string]).reverse() as [string, string][])
    const r = await invite(req, [...first].map(([email, by]) => ({ email, for: by })), false, true)
    await tell(req, (await settled([...first.keys()])) as { by_id: string; email: string }[], (e) => `${req.who.name} invited ${e} for you.`)
    return r
  })

  app.get('/api/admin/invites', async (req): Promise<{ mail: boolean; mailProblem: string | null; base: string; list: Invite[]; asks: InviteAsk[] }> => ({
    asks: (await rows(`${ASKS} WHERE a.state = 'open' ORDER BY a.at DESC, a.email`)).map(shown),
    mail: MAIL,
    mailProblem: MAIL_PROBLEM,
    base: base(req),
    list: (await rows(`SELECT ${shape}, u.name AS by FROM invite i LEFT JOIN "user" u ON u.id = i.by_id LEFT JOIN "user" f ON f.id = i.for_id ORDER BY i.at DESC, i.email`)).map((i) => ({
      id: i.id, email: i.email, admin: i.admin, by: i.by, for: i.for_name, link: link(req, i.token),
      at: +i.at, until: +i.expires_at, sentAt: i.sent_at && +i.sent_at, problem: i.problem,
    })),
  }))

  /** Try the mail settings out. */
  app.post<{ Body: any }>('/api/admin/mail-test', async (req) => {
    const { found, odd } = addresses(text(body(req).to, 200, 'The address'))
    if (found.length !== 1 || odd.length) refuse(400, 'Give one email address.')
    const problem = await send(found[0], testMail(req.who.name))
    return { to: found[0], problem }
  })

  /** Invite any number of people at once. Whoever already has an account or an invite is left as they are. */
  app.post<{ Body: any }>('/api/admin/invites', async (req) => {
    const found = wanted(body(req).emails, 100)
    const team = TEAMS && typeof body(req).team === 'string' && body(req).team ? body(req).team as string : null
    if (team && !(await row('SELECT 1 FROM team WHERE id = $1', [team]))) refuse(404, 'No such team.')
    const known = new Set((await rows('SELECT email FROM "user" WHERE email = ANY($1)', [found])).map((u) => u.email))
    // A browser may send the same request twice when a connection drops. The second time counts as
    // the first, so nobody gets two emails and the admin isn't told these people were invited before.
    const again = (await row(`SELECT count(*)::int AS n FROM invite WHERE email = ANY($1) AND by_id = $2 AND expires_at > now() AND at > now() - interval '30 seconds'`, [found, req.who.id])).n
    const r = await invite(req, found.filter((e) => !known.has(e)).map((email) => ({ email, for: null })), body(req).admin === true, body(req).send !== false, team)
    const done = (await settled(found)) as { by_id: string; email: string }[]
    if (done.length) await tell(req, done, (e) => `${req.who.name} invited ${e}.`)
    return { made: r.made + again, known: [...known], waiting: found.length - known.size - r.made - again, unsent: r.unsent }
  })

  /** A new link that lasts its full time again. The old one stops working. */
  app.post<{ Params: { id: string }; Body: any }>('/api/admin/invites/:id', async (req) => {
    const i = (await row(`UPDATE invite SET token = $2, expires_at = ${until}, problem = NULL WHERE id = $1 RETURNING *`, [req.params.id, token()])) ?? refuse(404, 'That invite is gone. They may have joined already.')
    if (body(req).send === true) {
      const problem = await mail(req, i)
      if (problem) refuse(409, problem)
    }
    return { link: link(req, i.token) }
  })
  app.delete<{ Params: { id: string } }>('/api/admin/invites/:id', async (req) => {
    await rows('DELETE FROM invite WHERE id = $1', [req.params.id])
    return {}
  })
}
