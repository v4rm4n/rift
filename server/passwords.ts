import { createHash, randomBytes } from 'node:crypto'
import type { FastifyInstance, FastifyRequest } from 'fastify'
import { auth, mustRenew, setPassword, temporary } from './auth.ts'
import { row, rows } from './db.ts'
import { disconnect } from './docs.ts'
import { body, refuse } from './http.ts'
import { base } from './invites.ts'
import { MAIL, resetMail, send } from './mail.ts'
import { log } from './metrics.ts'

/**
 * New passwords for people who lost theirs. An admin starts it, but only the
 * person gets the link. Without email the admin has to pass on a temporary
 * password, which stops being good for anything but choosing a new one.
 */
const HOURS = 24
const hash = (t: string) => createHash('sha256').update(t).digest('hex')
export const tempPassword = () => randomBytes(9).toString('base64url')

const chosen = (req: FastifyRequest): string => {
  const { password } = body(req)
  if (typeof password !== 'string' || password.length < 8 || password.length > 128) refuse(400, 'Pick a password of 8 to 128 characters.')
  return password
}
/** Everywhere else this account is open closes. */
async function signOutAll(id: string) {
  await rows('DELETE FROM session WHERE "userId" = $1', [id])
  disconnect(id)
}

export function resetDoor(app: FastifyInstance, brake: (req: FastifyRequest) => void) {
  const open = async (t: string) =>
    (await row(`SELECT u.id, u.name, u.email FROM password_reset r JOIN "user" u ON u.id = r.user_id
      WHERE r.hash = $1 AND r.expires_at > now() AND u.banned IS NOT TRUE`, [hash(t)])) ?? refuse(404, 'This link has been used or has run out. Ask your admin for a new one.')
  app.get<{ Params: { token: string } }>('/api/reset/:token', async (req) => {
    brake(req)
    const { name, email } = await open(req.params.token)
    return { name, email }
  })
  app.post<{ Params: { token: string }; Body: any }>('/api/reset/:token', async (req, reply) => {
    brake(req)
    const password = chosen(req)
    const u = await open(req.params.token)
    if (!(await row('DELETE FROM password_reset WHERE hash = $1 RETURNING 1', [hash(req.params.token)]))) refuse(404, 'This link has just been used.')
    await renew(u.id, password)
    log('password-chosen', u.id)
    const res = await auth.api.signInEmail({ body: { email: u.email, password }, asResponse: true })
    for (const c of res.headers.getSetCookie()) reply.header('set-cookie', c)
    return {}
  })
}
async function renew(id: string, password: string) {
  await setPassword(id, password)
  await temporary(id, false)
  await rows('DELETE FROM password_reset WHERE user_id = $1', [id])
  await signOutAll(id)
}

export function passwordRoutes(app: FastifyInstance) {
  /** Replace a temporary password. Anyone else changes theirs in the profile, where the old one is asked for. */
  app.post<{ Body: any }>('/api/password', async (req, reply) => {
    const { who } = req
    if (!mustRenew(who.id)) refuse(400, 'Change your password in your profile.')
    const password = chosen(req)
    await renew(who.id, password)
    const res = await auth.api.signInEmail({ body: { email: who.email!, password }, asResponse: true })
    for (const c of res.headers.getSetCookie()) reply.header('set-cookie', c)
    return {}
  })
}

export function resetRoutes(app: FastifyInstance) {
  app.post<{ Params: { id: string } }>('/api/admin/users/:id/password', async (req): Promise<{ sentTo: string } | { password: string }> => {
    const u = (await row('SELECT id, name, email FROM "user" WHERE id = $1 AND banned IS NOT TRUE', [req.params.id])) ?? refuse(404, 'That person has no active account.')
    if (MAIL) {
      const t = randomBytes(24).toString('base64url')
      await rows(`DELETE FROM password_reset WHERE user_id = $1 OR expires_at < now()`, [u.id])
      await rows(`INSERT INTO password_reset VALUES ($1, $2, now() + interval '${HOURS} hours')`, [hash(t), u.id])
      // Nothing changes until they use it, so nobody can be locked out this way.
      const problem = await send(u.email, resetMail(u.name, `${base(req)}/reset/${t}`, HOURS))
      if (problem) refuse(409, problem)
      log('password-reset', req.who.id, null, u.name)
      return { sentTo: u.email }
    }
    const password = tempPassword()
    await setPassword(u.id, password)
    await temporary(u.id, true)
    await signOutAll(u.id)
    log('password-reset', req.who.id, null, u.name)
    return { password }
  })
}
