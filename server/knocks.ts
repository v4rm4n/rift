import type { FastifyInstance, FastifyRequest } from 'fastify'
import { cleanHref, placeOf, type Knock, type Out } from '../shared/model.ts'
import { access, need, treeOf } from './access.ts'
import { row, rows, tx, type Sql } from './db.ts'
import { accessChanged, notify, treeChanged } from './docs.ts'
import { body, refuse } from './http.ts'
import { log } from './metrics.ts'
import { nowAt } from './modules.ts'
import { readersOf } from './pages.ts'
import { grant } from './shares.ts'

/**
 * Links into places that not everyone can open. Whoever adds one hears who is left out, and
 * whoever is left out can ask to be let in. Until an owner says yes, they are told nothing about
 * what is there, not even whether there is anything.
 */

/** After a no, asking again has to wait this long. Requests nobody answers go away by themselves. */
const REST = `interval '7 days'`
const KEPT = `interval '30 days'`
const MOST = 20

const member = (req: FastifyRequest) => (req.who.guest ? refuse(403, 'Asking takes an account.') : req.who)

/** The module something has to be opened in to be seen. */
async function placeBehind(ref: string, who: string): Promise<string | null> {
  if (ref.startsWith('task:')) return (await row('SELECT module_id FROM task WHERE id = $1 AND gone_at IS NULL', [ref.slice(5)]))?.module_id ?? null
  const p = placeOf(ref)
  if (!p) return refuse(400, 'That doesn’t lead anywhere in Rift.')
  if (p.object?.startsWith('p:')) return p.object.slice(2)
  if (!p.object) return p.module
  return (await nowAt(p.module ?? `home_${who}`, p.object)).module
}

/** The nearest module at or above this one that is open to anyone with its link. */
const linkOver = async (module: string) => (await row<{ id: string }>(
  `WITH RECURSIVE up AS (SELECT id, parent_id, private, link_token, 0 AS n FROM module WHERE id = $1
     UNION ALL SELECT p.id, p.parent_id, p.private, p.link_token, n + 1 FROM module p JOIN up ON p.id = up.parent_id AND NOT up.private)
   SELECT id FROM up WHERE link_token IS NOT NULL ORDER BY n`, [module]))?.id

/** What is waiting for this person to decide, and what they asked for themselves. */
export async function knocksFor(id: string): Promise<{ knocks: Knock[]; asked: { ref: string; declined: boolean }[] }> {
  const mine = (await treeOf(id)).filter((m) => m.rank === 4).map((m) => m.id)
  const list = await rows(
    `SELECT k.*, m.title, m.color, u.name FROM knock k JOIN module m ON m.id = k.module_id JOIN "user" u ON u.id = k.user_id
     WHERE k.module_id = ANY($1) AND k.declined_at IS NULL AND k.at > now() - ${KEPT} AND u.banned IS NOT TRUE
       AND NOT EXISTS (SELECT 1 FROM knock o WHERE o.user_id = k.user_id AND o.module_id = k.module_id AND o.declined_at IS NULL AND (o.at, o.ref) > (k.at, k.ref))
     ORDER BY k.at DESC`, [mine])
  const knocks: Knock[] = []
  for (const k of list) {
    if ((await access(k.user_id, k.module_id)).rank) continue
    // The place they come from is only named to someone who can open it too.
    const from = k.from_id && (await access(id, k.from_id)).rank ? (await row('SELECT title FROM module WHERE id = $1', [k.from_id]))?.title ?? null : null
    knocks.push({ module: k.module_id, title: k.title, color: k.color, by: { id: k.user_id, name: k.name }, from, note: k.note, at: +k.at })
  }
  const asked = await rows(`SELECT ref, declined_at IS NOT NULL AS declined FROM knock WHERE user_id = $1 AND COALESCE(declined_at + ${REST}, at + ${KEPT}) > now()`, [id])
  return { knocks, asked }
}

export const tidyKnocks = () => rows(`DELETE FROM knock WHERE COALESCE(declined_at + ${REST}, at + ${KEPT}) < now()`)

export function knockRoutes(app: FastifyInstance) {
  /** Who can open this module, but not the place a link in it leads to. */
  app.get<{ Params: { id: string }; Querystring: { to?: string } }>('/api/modules/:id/shut-out', async (req): Promise<Out> => {
    const [who, here] = [member(req), req.params.id]
    await need(who.id, here, 2)
    const to = req.query.to || `home_${who.id}`
    if (req.query.to) await need(who.id, to, 1)
    if (to === here) return { people: [], link: false }
    const [near, far] = [await readersOf(here, who.id), new Set((await readersOf(to, who.id)).map((p) => p.id))]
    const link = await linkOver(here)
    return { people: near.filter((p) => !far.has(p.id)).map((p) => p.name), link: !!link && (await linkOver(to)) !== link }
  })

  /** Ask to be let in. The answer is the same whatever is behind the link. */
  app.post<{ Body: any }>('/api/knocks', async (req) => {
    const who = member(req)
    const b = body(req)
    const ref = typeof b.ref === 'string' && b.ref.length < 200 ? (b.ref.startsWith('task:') ? b.ref : cleanHref(b.ref)) : null
    if (!ref) refuse(400, 'That doesn’t lead anywhere in Rift.')
    const from = typeof b.from === 'string' && !b.from.startsWith('home_') && (await access(who.id, b.from)).rank ? b.from : null
    const note = typeof b.note === 'string' ? b.note.trim().slice(0, 200) : ''
    const module = await placeBehind(ref!, who.id)
    const a = module ? await access(who.id, module) : null
    // Nothing to ask for: they can look for themselves.
    if (a?.rank && !a.trashed) return { open: true }
    const fresh = await tx(async (c) => {
      await rows('SELECT 1 FROM "user" WHERE id = $1 FOR UPDATE', [who.id], c)
      await rows(`DELETE FROM knock WHERE user_id = $1 AND COALESCE(declined_at + ${REST}, at + ${KEPT}) < now()`, [who.id], c)
      const mine = await rows('SELECT ref, module_id, declined_at FROM knock WHERE user_id = $1', [who.id], c)
      if (mine.some((k) => k.ref === ref)) return false
      if (mine.filter((k) => !k.declined_at).length >= MOST) refuse(429, `You are waiting for ${MOST} answers already. Give people a little time.`)
      // Another link to the same place is the same question.
      const same = module ? mine.find((k) => k.module_id === module) : undefined
      await rows('INSERT INTO knock(user_id, ref, module_id, from_id, note, declined_at) VALUES ($1, $2, $3, $4, $5, $6)', [who.id, ref, module, from, note, same?.declined_at ?? null], c)
      return !same
    })
    if (fresh && a?.owners.length && !a.trashed) {
      const m = await row('SELECT title FROM module WHERE id = $1', [module])
      await notify(a.owners, `${who.name} would like to open “${m.title}”.`, module, '/settings/sharing')
    }
    treeChanged()
    return { open: false }
  })

  type Asked = { Params: { module: string; person: string }; Body: any }
  const answered = (module: string, person: string, how: string, c?: Sql) =>
    rows(`${how} WHERE module_id = $1 AND user_id = $2 AND declined_at IS NULL RETURNING ref, from_id`, [module, person], c)

  /** Let someone in, with a role an owner picks. */
  app.post<Asked>('/api/knocks/:module/:person', async (req) => {
    const { who, params: { module, person } } = req
    const rank = [1, 2, 3].includes(body(req).rank) ? body(req).rank as 1 | 2 | 3 : refuse(400, 'Pick a role.')
    const [k] = await tx(async (c) => {
      const me = await need(who.id, module, 4, undefined, c)
      const list = await answered(module, person, 'DELETE FROM knock', c)
      if (!list.length || !(await row('SELECT 1 FROM "user" WHERE id = $1 AND banned IS NOT TRUE', [person], c))) refuse(404, 'That was answered already.')
      // Whoever got in another way meanwhile keeps what they have.
      if (!(await access(person, module, c)).rank) {
        await grant(module, person, { rank, canDelete: false, canManage: false }, me.owners, c)
        await rows('DELETE FROM share_request WHERE module_id = $1 AND user_id = $2', [module, person], c)
        // They wanted to follow a link, not have it on their canvas.
        await rows('INSERT INTO shelf VALUES ($1, $2) ON CONFLICT DO NOTHING', [person, module], c)
      }
      return list
    })
    const { title } = await row('SELECT title FROM module WHERE id = $1', [module])
    await notify([person], `${who.name} let you into “${title}”.`, module, k.ref.startsWith('/m/') ? k.ref : `/m/${module}`)
    log('share', who.id, module)
    void accessChanged()
    return {}
  })

  /** Say no. All they hear is that much. */
  app.delete<Asked>('/api/knocks/:module/:person', async (req) => {
    const { who, params: { module, person } } = req
    await need(who.id, module, 4)
    const [k] = await answered(module, person, 'UPDATE knock SET declined_at = now()')
    if (!k) return {}
    const place = k.from_id && (await access(person, k.from_id)).rank ? await row('SELECT title FROM module WHERE id = $1', [k.from_id]) : null
    await notify([person], `Your request to open a link${place ? ` in “${place.title}”` : ''} was declined.`, place ? k.from_id : null)
    treeChanged()
    return {}
  })
}
