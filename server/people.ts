import type { FastifyInstance, FastifyRequest } from 'fastify'
import { DEFAULT_PREFS, cleanLearned, newId, type Me, type Prefs } from '../shared/model.ts'
import { access, homeOf, treeOf } from './access.ts'
import { auth, identify, mustRenew, newGuest, temporary, type Who } from './auth.ts'
import { controlRoutes, controls, seatFree } from './controls.ts'
import { row, rows } from './db.ts'
import { disconnect, online, whereabouts } from './docs.ts'
import { gitMe } from './gitlab.ts'
import { body, refuse, text, toHeaders } from './http.ts'
import { askRoutes, inviteDoor, inviteRoutes } from './invites.ts'
import { comeBack, leave, leavingRoutes, sweep } from './leaving.ts'
import { clearPictures, countUse, limitRoutes } from './limits.ts'
import { tidyKnocks } from './knocks.ts'
import { flushLog, log, metrics } from './metrics.ts'
import { google } from './oauth.ts'
import { resetDoor, resetRoutes, tempPassword } from './passwords.ts'
import { SOURCE } from './source.ts'
import { growth, measure, sizes } from './storage.ts'
import { shelve } from './shares.ts'
import { lookForStrays } from './tasks.ts'
import { countSeats, reachable, TEAMS, teamAdminRoutes, teamOf } from './teams.ts'

const isZone = (v: unknown): v is string => { try { return typeof v === 'string' && v.length < 60 && !!new Intl.DateTimeFormat('en', { timeZone: v }) } catch { return false } }
const cleanPrefs = (p: any): Prefs => ({
  theme: typeof p?.theme === 'string' && /^[a-z-]{1,30}$/.test(p.theme) ? p.theme : DEFAULT_PREFS.theme,
  material: p?.material === 'solid' ? 'solid' : 'acrylic',
  motion: p?.motion === 'calm' ? 'calm' : 'full',
  grid: ['dots', 'lines', 'none'].includes(p?.grid) ? p.grid : DEFAULT_PREFS.grid,
  bubbles: p?.bubbles !== false,
  snap: p?.snap !== false,
  zone: isZone(p?.zone) ? p.zone : '',
  learned: cleanLearned(p?.learned),
})

async function meOf(who: Who): Promise<Me> {
  const saved = who.guest ? null : await row('SELECT data FROM prefs WHERE user_id = $1', [who.id])
  const password = !who.guest && !!(await row(`SELECT 1 FROM account WHERE "userId" = $1 AND "providerId" = 'credential'`, [who.id]))
  return { ...who, home: who.guest ? null : await homeOf(who.id), prefs: cleanPrefs(saved?.data), password, renew: mustRenew(who.id), ...(TEAMS && !who.guest ? { team: await teamOf(who.id) } : {}), ...(who.guest ? {} : await gitMe(who.id)) }
}

/** Routes that work before anyone is signed in. */
export function doorRoutes(app: FastifyInstance) {
  // Only the parts of the auth library Rift uses are reachable; accounts are managed through /api/admin.
  const open = new Set(['/sign-in/email', '/sign-out', '/change-password', '/update-user', '/get-session'])
  app.all('/api/auth/*', async (req, reply) => {
    const path = req.url.slice('/api/auth'.length).split('?')[0]
    const viaGoogle = path === '/sign-in/social' || path === '/callback/google'
    if (!open.has(path) && !(viaGoogle && google(req.headers.host))) return refuse(404, 'Not found.')
    const headers = toHeaders(req)
    headers.delete('content-length')
    const back = path === '/callback/google'
    if (back && req.method !== 'GET') return refuse(404, 'Not found.')
    let sent = req.body ?? {}
    if (path === '/sign-in/social') {
      // All a visitor may choose is which of Rift's own pages to return to.
      const { to } = body(req)
      sent = { provider: 'google', callbackURL: typeof to === 'string' && /^\/(m|t|settings)\/[\w/-]*$/.test(to) ? to : '/', errorCallbackURL: '/login' }
    }
    const json = req.method === 'GET' ? undefined : JSON.stringify(sent)
    if (json) headers.set('content-type', 'application/json')
    const url = `${req.protocol}://${req.headers.host}${req.url}`
    const before = path === '/sign-out' ? await identify(headers) : null
    const res = await auth.handler(new Request(url, { method: req.method, headers, body: json }))
    if (path === '/sign-in/email') {
      const email = String(body(req).email ?? '').toLowerCase()
      const u = await row('SELECT id FROM "user" WHERE email = $1', [email])
      if (res.ok) log('sign-in', u?.id)
      else log('sign-in-failed', u?.id ?? null, null, u ? null : 'unknown email')
    }
    if (before) log('sign-out', before.id)
    const cookies = res.headers.getSetCookie()
    for (const c of cookies) reply.header('set-cookie', c)
    const to = res.headers.get('location')
    if (back && to) {
      const who = await identify(new Headers({ cookie: cookies.map((c) => c.split(';')[0]).join('; ') }))
      if (who && !who.guest) log('sign-in', who.id)
      else log('sign-in-failed', null, null, `Google: ${new URL(to, url).searchParams.get('error') ?? 'unknown'}`)
      return reply.redirect(to, 302)
    }
    return reply.code(res.status).header('content-type', res.headers.get('content-type') ?? 'application/json').send(await res.text())
  })

  /** What the sign-in page offers. */
  app.get('/api/door', async (req) => ({ google: google(req.headers.host), source: SOURCE }))

  app.get('/api/me', async (req) => {
    const who = await identify(toHeaders(req))
    return who ? meOf(who) : null
  })

  /** Links are too long to guess; this keeps anyone from trying. */
  const recent = new Map<string, number>()
  setInterval(() => recent.clear(), 60_000).unref()
  const brake = (req: FastifyRequest) => {
    const tries = (recent.get(req.ip) ?? 0) + 1
    recent.set(req.ip, tries)
    if (tries > 60) refuse(429, 'Too many tries. Wait a minute.')
  }
  inviteDoor(app, brake)
  resetDoor(app, brake)

  /** Open a public link: members keep their account, everyone else becomes a named guest. */
  app.post<{ Params: { token: string } }>('/api/join/:token', async (req, reply) => {
    brake(req)
    const m = await row('SELECT id FROM module WHERE link_token = $1 AND archived_at IS NULL AND gone_with IS NULL', [req.params.token])
    if (!m) refuse(404, 'This link has been turned off, or was never real.')
    let who = await identify(toHeaders(req))
    if (!who) {
      const g = await newGuest()
      who = g.who
      reply.header('set-cookie', g.setCookie)
      log('guest', who.id, m.id, who.name)
    }
    // A link opens a module. It doesn't put it on your canvas; that stays your choice.
    if (!who.guest && !(await access(who.id, m.id)).rank) await shelve(who.id, [m.id])
    await rows('INSERT INTO link_grant VALUES ($1, $2, $3) ON CONFLICT (subject, module_id) DO UPDATE SET token = $3', [who.id, m.id, req.params.token])
    if (who.guest) await rows('UPDATE guest SET seen_at = now() WHERE id = $1', [who.id])
    return { module: m.id }
  })
}

const member = (req: FastifyRequest) => (req.who.guest ? refuse(403, 'Guests can’t do that.') : req.who)

export function peopleRoutes(app: FastifyInstance) {
  askRoutes(app)

  app.put<{ Body: any }>('/api/prefs', async (req) => {
    const who = member(req)
    const p = cleanPrefs(req.body)
    await rows('INSERT INTO prefs VALUES ($1, $2) ON CONFLICT (user_id) DO UPDATE SET data = $2', [who.id, p])
    return p
  })

  /** Everyone with an active account, for the share picker. Where there are teams, everyone in one's own. */
  app.get('/api/people', async (req) => {
    const { id } = member(req)
    if (TEAMS) return reachable(id)
    return rows('SELECT id, name, email FROM "user" WHERE banned IS NOT TRUE ORDER BY name')
  })

  /** Who is in the modules this person can see. */
  app.get('/api/here', async (req) => {
    const mine = new Set((await treeOf(req.who.id)).map((m) => m.id))
    return whereabouts().filter((p) => p.id !== req.who.id && mine.has(p.module))
  })

  app.get('/api/focus', async (req) => (req.who.guest ? [] : rows('SELECT id, name, modules FROM focus_group WHERE user_id = $1 ORDER BY name', [req.who.id])))
  app.post<{ Body: any }>('/api/focus', async (req) => {
    const who = member(req)
    const modules = (Array.isArray(body(req).modules) ? body(req).modules : []).filter((m: unknown) => typeof m === 'string').slice(0, 500)
    const id = newId()
    await rows('INSERT INTO focus_group VALUES ($1, $2, $3, $4)', [id, who.id, text(body(req).name, 60, 'The name'), modules])
    return { id }
  })
  app.delete<{ Params: { id: string } }>('/api/focus/:id', async (req) => {
    await rows('DELETE FROM focus_group WHERE id = $1 AND user_id = $2', [req.params.id, member(req).id])
    return {}
  })
}

export function adminRoutes(app: FastifyInstance) {
  app.addHook('preHandler', async (req) => {
    if (!req.who.admin) refuse(403, 'Only admins can do that.')
  })

  inviteRoutes(app)
  resetRoutes(app)
  leavingRoutes(app)
  limitRoutes(app)
  controlRoutes(app)
  if (TEAMS) teamAdminRoutes(app)

  app.get('/api/admin/users', async () => {
    await flushLog()
    return rows(`SELECT u.id, u.name, u.email, u.role = 'admin' AS admin, COALESCE(u.banned, false) AS off, u."createdAt" AS "createdAt",
        (SELECT at FROM seen s WHERE s.subject = u.id) AS "lastSeen",
        (SELECT count(*)::int FROM member mm JOIN module m ON m.id = mm.module_id
          WHERE mm.user_id = u.id AND mm.rank = 4 AND m.kind = 'module' AND m.archived_at IS NULL AND m.gone_with IS NULL) AS modules
      FROM "user" u ORDER BY off, u.name`)
  })

  app.post<{ Body: any }>('/api/admin/users', async (req) => {
    const name = text(body(req).name, 80, 'The name')
    const email = text(body(req).email, 200, 'The email').toLowerCase()
    if (!/^[^\s@]+@[^\s@]+$/.test(email)) refuse(400, "That doesn't look like an email address.")
    if (await row('SELECT 1 FROM "user" WHERE email = $1', [email])) refuse(409, 'Someone already has that email address.')
    if (!(await seatFree())) refuse(403, 'That is as many people as this Rift is set to. Raise it under Limits first.')
    const password = tempPassword()
    const { user } = await auth.api.createUser({ body: { name, email, password, role: body(req).admin === true ? 'admin' : 'user' } })
    await temporary(user.id, true)
    log('user-added', req.who.id, null, name)
    return { id: user.id, password }
  })

  const lastAdmin = async (id: string) =>
    !(await row(`SELECT 1 FROM "user" WHERE role = 'admin' AND banned IS NOT TRUE AND id <> $1`, [id]))

  app.patch<{ Params: { id: string }; Body: any }>('/api/admin/users/:id', async (req) => {
    const { id } = req.params
    const u = (await row('SELECT id, name, COALESCE(banned, false) AS off FROM "user" WHERE id = $1', [id])) ?? refuse(404, 'No such person.')
    const b = body(req)
    if ((b.off === true || b.admin === false) && (await lastAdmin(id))) refuse(400, 'Rift needs at least one active admin.')
    if (typeof b.admin === 'boolean') await rows('UPDATE "user" SET role = $2 WHERE id = $1', [id, b.admin ? 'admin' : 'user'])
    if (b.name !== undefined) await rows('UPDATE "user" SET name = $2 WHERE id = $1', [id, text(b.name, 80, 'The name')])
    if (typeof b.off === 'boolean' && b.off !== u.off) {
      if (!b.off && !(await seatFree())) refuse(403, 'That is as many people as this Rift is set to. Raise it under Limits first.')
      await rows('UPDATE "user" SET banned = $2 WHERE id = $1', [id, b.off])
      if (b.off) {
        await rows('DELETE FROM session WHERE "userId" = $1', [id])
        disconnect(id)
        await leave(id, u.name)
      } else await comeBack(id)
      log(b.off ? 'user-off' : 'user-on', req.who.id, null, u.name)
    }
    return {}
  })

  app.get('/api/admin/stats', async () => {
    await flushLog()
    const [totals, storage, grown, days, recent] = await Promise.all([
      row(`SELECT
          (SELECT count(*) FROM "user" WHERE banned IS NOT TRUE)::int AS users,
          (SELECT count(*) FROM guest)::int AS guests,
          (SELECT count(*) FROM module WHERE kind = 'module' AND archived_at IS NULL AND gone_with IS NULL)::int AS modules,
          (SELECT count(*) FROM module WHERE link_token IS NOT NULL AND archived_at IS NULL AND gone_with IS NULL)::int AS links,
          (SELECT COALESCE(sum(objects), 0) FROM module)::int AS objects,
          (SELECT count(*) FROM asset)::int AS images`),
      sizes(),
      growth(),
      rows(`SELECT to_char(d, 'YYYY-MM-DD') AS day,
          (SELECT count(*) FROM active a WHERE a.day = d::date)::int AS people,
          COALESCE((SELECT n FROM day_count c WHERE c.day = d::date AND c.kind = 'edit'), 0) AS edits
        FROM generate_series(current_date - 13, current_date, interval '1 day') d ORDER BY d`),
      // Module titles stay out of the log: admins see that work happens, not what it is.
      rows(`SELECT e.id, e.at, e.kind, e.n, COALESCE(u.name, g.name) AS who, g.id IS NOT NULL AS guest,
          CASE WHEN e.kind LIKE 'user%' OR e.kind IN ('password-reset', 'sign-in-failed') THEN e.detail END AS detail
        FROM event e LEFT JOIN "user" u ON u.id = e.subject LEFT JOIN guest g ON g.id = e.subject ORDER BY e.at DESC, e.id DESC LIMIT 60`),
    ])
    return {
      ...metrics.snapshot(),
      totals,
      storage: { ...storage, days: grown },
      days,
      recent,
      online: online().map((p) => ({ id: p.id, name: p.name, guest: p.guest, modules: p.modules.size })),
    }
  })
}

/** Forget guests who haven't been back for a month (freeing their names) and old log lines. */
export async function tidy() {
  await sweep()
  await measure()
  await lookForStrays()
  await rows('DELETE FROM password_reset WHERE expires_at < now()')
  await tidyKnocks()
  await rows(`DELETE FROM link_grant WHERE subject IN (SELECT id FROM guest WHERE seen_at < now() - interval '30 days')`)
  await rows(`DELETE FROM guest WHERE seen_at < now() - interval '30 days'`)
  await rows(`DELETE FROM invite WHERE expires_at < now() - interval '30 days'`)
  await rows(`DELETE FROM event WHERE at < now() - make_interval(days => $1)`, [controls().days])
  await rows('DELETE FROM active WHERE day < current_date - 400')
  await rows('DELETE FROM day_count WHERE day < current_date - 400')
  await rows('DELETE FROM seen WHERE NOT EXISTS (SELECT 1 FROM "user" u WHERE u.id = subject) AND NOT EXISTS (SELECT 1 FROM guest g WHERE g.id = subject)')
  await clearPictures()
  await countUse()
  await countSeats()
}
