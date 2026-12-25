import type { FastifyInstance, FastifyRequest } from 'fastify'
import { access, setOwners } from './access.ts'
import { row, rows, tx, type Sql } from './db.ts'
import { accessChanged, notify } from './docs.ts'
import { body, refuse } from './http.ts'
import { erase } from './modules.ts'
import { shelve } from './shares.ts'

/**
 * What happens to someone's modules when an admin deactivates their account.
 * No admin has a say in it: a module never goes to anyone its owner didn't let in.
 *
 *  - A module with another active owner stays with them.
 *  - One nested in other people's space goes to the owners of that space, who
 *    can see and edit it already.
 *  - The rest goes to whoever the person chose, if they are still active.
 *  - With nobody chosen it is gone, for everyone. It comes back if the account
 *    does within 30 days, and is deleted after that.
 */
const DAYS = 30

type Fate = { id: string; title: string; to: 'owners' | 'space' | 'heir' | 'gone'; owners: string[] }

const heirOf = (userId: string, on?: Sql) =>
  row<{ id: string; name: string }>('SELECT u.id, u.name FROM heir h JOIN "user" u ON u.id = h.to_id WHERE h.user_id = $1 AND u.banned IS NOT TRUE', [userId], on)

async function fates(userId: string, on?: Sql): Promise<Fate[]> {
  const heir = await heirOf(userId, on)
  const active = async (ids: string[]) =>
    (await rows('SELECT id FROM "user" WHERE id = ANY($1) AND id <> $2 AND banned IS NOT TRUE', [ids, userId], on)).map((u) => u.id as string)
  const mine = await rows(
    `SELECT m.id, m.title, m.parent_id, ARRAY(SELECT user_id FROM member o WHERE o.module_id = m.id AND o.rank = 4) AS owners
     FROM module m JOIN member mm ON mm.module_id = m.id AND mm.user_id = $1 AND mm.rank = 4
     WHERE m.kind = 'module' AND m.gone_with IS NULL`, [userId], on)
  const out: Fate[] = []
  for (const m of mine) {
    const others = await active(m.owners)
    if (others.length) { out.push({ id: m.id, title: m.title, to: 'owners', owners: others }); continue }
    const around = m.parent_id ? await access('', m.parent_id, on) : null
    const space = around && !around.trashed ? await active(around.owners) : []
    out.push({ id: m.id, title: m.title, ...(space.length ? { to: 'space', owners: space } : heir ? { to: 'heir', owners: [heir.id] } : { to: 'gone', owners: [] }) })
  }
  return out
}

/** Carry it out, right after the account was switched off. */
export async function leave(userId: string, name: string) {
  const news = await tx(async (c) => {
    const all = await fates(userId, c)
    for (const f of all) {
      if (f.to === 'owners') continue
      if (f.to === 'gone') {
        await rows('UPDATE module SET gone_with = $2, gone_at = now() WHERE id = $1', [f.id, userId], c)
        await rows('DELETE FROM share_request WHERE module_id = $1', [f.id], c)
        continue
      }
      for (const o of f.owners) if (!(await access(o, f.id, c)).rank) await shelve(o, [f.id], c)
      await rows('DELETE FROM member WHERE module_id = $1 AND rank = 4', [f.id], c)
      // In someone's space it simply follows that space from now on.
      if (f.to === 'heir') await setOwners(f.id, f.owners, c)
      await rows('INSERT INTO passed_on VALUES ($1, $2) ON CONFLICT (module_id, user_id) DO UPDATE SET at = now()', [f.id, userId], c)
    }
    return all
  })
  const heirs = news.filter((f) => f.to === 'heir')
  if (heirs.length) {
    await notify(heirs[0].owners, `${name}’s account was deactivated, and they chose you to look after ${heirs.length === 1 ? `“${heirs[0].title}”` : `their ${heirs.length} modules`}.`, null, '/settings/sharing')
  }
  for (const f of news) if (f.to === 'space') await notify(f.owners, `${name}’s account was deactivated. “${f.title}”, in your space, is yours now.`, f.id)
  void accessChanged()
}

/** They are back: what went with them returns, and they own what others took over again, together. */
export async function comeBack(userId: string) {
  await tx(async (c) => {
    await rows('UPDATE module SET gone_with = NULL, gone_at = NULL WHERE gone_with = $1', [userId], c)
    for (const { module_id: id } of await rows(`DELETE FROM passed_on WHERE user_id = $1 AND at > now() - interval '${DAYS} days' RETURNING module_id`, [userId], c)) {
      await setOwners(id, [...new Set([...(await access('', id, c)).owners, userId])], c)
    }
  })
  void accessChanged()
}

/** Delete what has been gone for long enough. */
export async function sweep() {
  for (const { id } of await rows(`SELECT id FROM module WHERE gone_at < now() - interval '${DAYS} days'`)) {
    await tx(async (c) => {
      // Someone may have been reactivated, or a module around it deleted, a moment ago.
      if (await row('SELECT 1 FROM module WHERE id = $1 AND gone_with IS NOT NULL FOR UPDATE', [id], c)) await erase(id, c)
    })
  }
  await rows(`DELETE FROM passed_on WHERE at < now() - interval '${DAYS} days'`)
}

export function heirRoutes(app: FastifyInstance) {
  const member = (req: FastifyRequest) => (req.who.guest ? refuse(403, 'Guests can’t do that.') : req.who)
  app.get('/api/heir', async (req) => ({ to: (await heirOf(member(req).id))?.id ?? null }))
  app.put<{ Body: any }>('/api/heir', async (req) => {
    const { id } = member(req)
    const { to } = body(req)
    if (to == null) await rows('DELETE FROM heir WHERE user_id = $1', [id])
    else {
      if (to === id) refuse(400, 'Pick someone else.')
      if (!(await row('SELECT 1 FROM "user" WHERE id = $1 AND banned IS NOT TRUE', [String(to)]))) refuse(404, 'That person has no active account.')
      await rows('INSERT INTO heir VALUES ($1, $2) ON CONFLICT (user_id) DO UPDATE SET to_id = $2', [id, to])
    }
    return {}
  })
}

/** What deactivating someone would do, for the admin about to do it: numbers, never names or titles. */
export function leavingRoutes(app: FastifyInstance) {
  app.get<{ Params: { id: string } }>('/api/admin/users/:id/leaving', async (req) => {
    const all = await fates(req.params.id)
    const n = (to: Fate['to']) => all.filter((f) => f.to === to).length
    return { stay: n('owners') + n('space'), pass: n('heir'), gone: n('gone'), chosen: !!(await heirOf(req.params.id)) }
  })
}
