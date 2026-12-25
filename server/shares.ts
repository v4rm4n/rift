import type { FastifyInstance, FastifyRequest } from 'fastify'
import { TRUST_FOR, type Rank, type Shares, type TrustFor } from '../shared/model.ts'
import { access, need, setOwners } from './access.ts'
import { row, rows, tx, type Sql } from './db.ts'
import { accessChanged, notify, treeChanged } from './docs.ts'
import { body, refuse } from './http.ts'
import { knocksFor } from './knocks.ts'
import { log } from './metrics.ts'

/**
 * Sharing never drops a module onto someone's canvas uninvited. It waits as a
 * request until they accept it, unless they chose to trust whoever shares it.
 * Being able to open a module and having it on your canvas are separate: the
 * shelf holds top-level modules a person keeps out of sight.
 */

export type Offer = { rank: Rank; canDelete: boolean; canManage: boolean }

/** Give someone a role on a module. */
export async function grant(moduleId: string, userId: string, o: Offer, owners: string[], on: Sql) {
  // A nested module that followed its parent gets its own list now, with everyone who already owned it.
  if (o.rank === 4) return setOwners(moduleId, [...new Set([...owners, userId])], on)
  await rows(
    `INSERT INTO member VALUES ($1, $2, $3, $4, $5)
     ON CONFLICT (module_id, user_id) DO UPDATE SET rank = $3, can_delete = $4, can_manage = $5`,
    [moduleId, userId, o.rank, o.canDelete, o.canManage], on)
}

/** Offer a module to someone who can't open it yet. True when they trust the sender and are in already. */
export async function offer(moduleId: string, userId: string, by: string, o: Offer, owners: string[], on: Sql): Promise<boolean> {
  const trusted = await row(
    `SELECT 1 FROM share_trust WHERE user_id = $1 AND from_id IN ($2, '*') AND (until IS NULL OR until > now())`, [userId, by], on)
  if (trusted) {
    await grant(moduleId, userId, o, owners, on)
    await rows('DELETE FROM share_request WHERE module_id = $1 AND user_id = $2', [moduleId, userId], on)
    await rows('DELETE FROM shelf WHERE module_id = $1 AND user_id = $2', [moduleId, userId], on)
    return true
  }
  await rows(
    `INSERT INTO share_request VALUES ($1, $2, $3, $4, $5, $6)
     ON CONFLICT (module_id, user_id) DO UPDATE SET rank = $3, can_delete = $4, can_manage = $5, by = $6, at = now()`,
    [moduleId, userId, o.rank, o.canDelete, o.canManage, by], on)
  return false
}

/** Keep modules someone didn't ask for off their canvas, but in their list. */
export async function shelve(userId: string, moduleIds: string[], on?: Sql) {
  await rows('INSERT INTO shelf SELECT $1, unnest($2::text[]) ON CONFLICT DO NOTHING', [userId, moduleIds], on)
}

const DAYS: Record<TrustFor, number | null> = { day: 1, week: 7, month: 30, always: null }
async function trust(userId: string, from: string, how: unknown, on?: Sql) {
  if (!TRUST_FOR.includes(how as TrustFor)) refuse(400, 'Pick how long.')
  await rows(
    `INSERT INTO share_trust VALUES ($1, $2, now() + make_interval(days => $3::int))
     ON CONFLICT (user_id, from_id) DO UPDATE SET until = EXCLUDED.until`, [userId, from, DAYS[how as TrustFor]], on)
}

const member = (req: FastifyRequest) => (req.who.guest ? refuse(403, 'Guests can’t do that.') : req.who)

type Request = { module_id: string; user_id: string; rank: Rank; can_delete: boolean; can_manage: boolean; by: string }

/** Whether whoever sent a request may still give what it offers. */
async function stands(r: Request, on?: Sql) {
  const a = await access(r.by, r.module_id, on)
  return !a.trashed && a.canManage && (r.rank < 4 || a.rank === 4) ? a : null
}

export function shareRoutes(app: FastifyInstance) {
  app.get('/api/shares', async (req): Promise<Shares> => {
    const { id } = member(req)
    const waiting = await rows(
      `SELECT r.*, m.title, m.color, m.objects, u.name FROM share_request r JOIN module m ON m.id = r.module_id JOIN "user" u ON u.id = r.by
       WHERE r.user_id = $1 ORDER BY r.at DESC`, [id])
    const requests: Shares['requests'] = []
    for (const r of waiting) {
      if (await stands(r)) requests.push({ module: r.module_id, title: r.title, color: r.color, objects: r.objects, rank: r.rank, by: { id: r.by, name: r.name }, at: +r.at })
    }
    const trusted = await rows(
      `SELECT t.from_id AS id, u.name, t.until FROM share_trust t LEFT JOIN "user" u ON u.id = t.from_id
       WHERE t.user_id = $1 AND (t.until IS NULL OR t.until > now()) AND (u.id IS NOT NULL OR t.from_id = '*') ORDER BY u.name NULLS FIRST`, [id])
    const asks = req.who.admin ? (await row(`SELECT count(*)::int AS n FROM invite_ask WHERE state = 'open'`)).n : 0
    return { requests, asks, ...(await knocksFor(id)), trust: trusted.map((t) => ({ ...t, until: t.until && +t.until })) }
  })

  app.post<{ Params: { module: string }; Body: any }>('/api/shares/:module/accept', async (req) => {
    const who = member(req)
    const { module } = req.params
    const how = body(req).trust
    const r = await tx(async (c) => {
      const r = (await row<Request>('DELETE FROM share_request WHERE module_id = $1 AND user_id = $2 RETURNING *', [module, who.id], c)) ?? refuse(404, 'That request was withdrawn.')
      const from = (await stands(r, c)) ?? refuse(410, 'That request no longer stands. Ask them to share it again.')
      // Someone who already got in another way never loses rights by accepting.
      const now = await row('SELECT rank FROM member WHERE module_id = $1 AND user_id = $2', [module, who.id], c)
      if ((now?.rank ?? 0) < r.rank) {
        const extras = from.rank === 4
        await grant(module, who.id, { rank: r.rank, canDelete: extras && r.can_delete, canManage: extras && r.can_manage }, from.owners, c)
      }
      await rows('DELETE FROM shelf WHERE module_id = $1 AND user_id = $2', [module, who.id], c)
      if (how) await trust(who.id, r.by, how, c)
      return r
    })
    const m = await row('SELECT title FROM module WHERE id = $1', [module])
    await notify([r.by], `${who.name} accepted “${m.title}”.`, module)
    log('accept', who.id, module)
    void accessChanged()
    return {}
  })

  app.delete<{ Params: { module: string } }>('/api/shares/:module', async (req) => {
    const who = member(req)
    const r = await row<Request>('DELETE FROM share_request WHERE module_id = $1 AND user_id = $2 RETURNING *', [req.params.module, who.id])
    if (!r) return {}
    const m = await row('SELECT title FROM module WHERE id = $1', [r.module_id])
    await notify([r.by], `${who.name} declined “${m.title}”.`, r.module_id)
    treeChanged()
    return {}
  })

  /** Accept what this person (or '*', everyone) shares from now on without asking. */
  app.put<{ Params: { from: string }; Body: any }>('/api/trust/:from', async (req) => {
    const who = member(req)
    const { from } = req.params
    if (from === who.id || (from !== '*' && !(await row('SELECT 1 FROM "user" WHERE id = $1', [from])))) refuse(404, 'No such person.')
    await trust(who.id, from, body(req).for)
    treeChanged()
    return {}
  })
  app.delete<{ Params: { from: string } }>('/api/trust/:from', async (req) => {
    await rows('DELETE FROM share_trust WHERE user_id = $1 AND from_id = $2', [member(req).id, req.params.from])
    treeChanged()
    return {}
  })

  /** Take a top-level module off your own canvas, or put it back. Nobody else notices. */
  app.put<{ Params: { id: string }; Body: any }>('/api/modules/:id/shelf', async (req) => {
    const who = member(req)
    await need(who.id, req.params.id, 1)
    if (body(req).off === true) await shelve(who.id, [req.params.id])
    else await rows('DELETE FROM shelf WHERE user_id = $1 AND module_id = $2', [who.id, req.params.id])
    treeChanged()
    return {}
  })
}
