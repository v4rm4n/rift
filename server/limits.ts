import type { FastifyInstance } from 'fastify'
import { PICTURE_MAX, USUAL_LIMITS, VIDEO_MAX, assetsOf, sayBytes, type LimitKey, type Limits, type RiftModule, type Used } from '../shared/model.ts'
import type { Who } from './auth.ts'
import { access } from './access.ts'
import { row, rows, tx, type Sql } from './db.ts'
import { notify, readModule } from './docs.ts'
import { body, refuse } from './http.ts'

/**
 * How much somebody may use, and how much they do.
 *
 *  - A module counts for one person: whoever made it, if they still own it, or else one of
 *    its owners. What is nested in it without owners of its own counts for the same person.
 *    That goes for the trash too, until it is emptied.
 *  - A limit stops new things: pictures, modules, imports, saved versions and links. It
 *    never stops anyone from drawing in what is there, and never takes anything away.
 *  - Where no admin has set anything, `USUAL_LIMITS` apply. They suit a small server.
 *  - Admins see amounts, and never which modules they are made of.
 */
export const KEYS: LimitKey[] = ['storage', 'picture', 'video', 'modules', 'links']

/** What the rules add up to for one person. */
export async function limitsOf(userId: string): Promise<Limits> {
  const rules = await rows<{ key: LimitKey; value: number | null }>(
    `SELECT DISTINCT ON (key) key, value FROM limit_rule
     WHERE scope = 'all' OR (scope = 'person' AND subject = $1) OR (scope = 'team' AND subject = (SELECT team_id FROM team_person WHERE user_id = $1))
     ORDER BY key, CASE scope WHEN 'person' THEN 0 WHEN 'team' THEN 1 ELSE 2 END`, [userId])
  return { ...USUAL_LIMITS, ...Object.fromEntries(rules.map((r) => [r.key, r.value])) }
}

/** What people take up, for one person or for everyone who owns something. */
async function measureUse(userId: string | null): Promise<(Used & { id: string })[]> {
  return rows(
    `WITH RECURSIVE own AS (
       SELECT m.id, p.payer FROM ${userId ? 'member mine JOIN module m ON m.id = mine.module_id' : 'module m'} JOIN LATERAL (
         SELECT CASE WHEN bool_or(o.user_id = m.created_by) THEN m.created_by ELSE min(o.user_id) END AS payer FROM member o WHERE o.module_id = m.id AND o.rank = 4 HAVING count(*) > 0) p ON true
       ${userId ? 'WHERE mine.user_id = $1 AND mine.rank = 4 AND p.payer = $1' : ''}),
     all_of AS (
       SELECT id, payer FROM own
       UNION ALL SELECT m.id, a.payer FROM module m JOIN all_of a ON m.parent_id = a.id WHERE NOT EXISTS (SELECT 1 FROM member o WHERE o.module_id = m.id AND o.rank = 4)),
     drawn AS (
       SELECT a.payer, sum(COALESCE(octet_length(m.doc), 0) + COALESCE(pg_column_size(m.base), 0)) AS bytes,
         count(*) FILTER (WHERE m.kind = 'module') AS modules, count(m.link_token) AS links
       FROM all_of a JOIN module m ON m.id = a.id GROUP BY 1),
     kept AS (SELECT a.payer, sum(pg_column_size(v.content)) AS bytes FROM all_of a JOIN version v ON v.module_id = a.id GROUP BY 1),
     shown AS (SELECT x.payer, sum(s.size) AS bytes FROM (SELECT DISTINCT a.payer, u.asset_id FROM all_of a JOIN asset_use u ON u.module_id = a.id) x JOIN asset s ON s.id = x.asset_id GROUP BY 1)
     SELECT d.payer AS id, (d.bytes + COALESCE(k.bytes, 0) + COALESCE(s.bytes, 0))::bigint AS bytes, d.modules::int, d.links::int
     FROM drawn d LEFT JOIN kept k USING (payer) LEFT JOIN shown s USING (payer)`, userId ? [userId] : [])
}
export const usedBy = async (userId: string): Promise<Used> => {
  const [u] = await measureUse(userId)
  return u ? { bytes: u.bytes, modules: u.modules, links: u.links } : { bytes: 0, modules: 0, links: 0 }
}

/** Whoever a module counts for. */
const payerOf = async (moduleId: string): Promise<string | null> => (await row(
  `WITH RECURSIVE up AS (
     SELECT id, parent_id, created_by, 0 AS n FROM module WHERE id = $1 UNION ALL SELECT m.id, m.parent_id, m.created_by, up.n + 1 FROM module m JOIN up ON m.id = up.parent_id)
   SELECT CASE WHEN bool_or(o.user_id = up.created_by) THEN up.created_by ELSE min(o.user_id) END AS id
   FROM up JOIN member o ON o.module_id = up.id AND o.rank = 4 GROUP BY up.n, up.created_by ORDER BY up.n LIMIT 1`, [moduleId]))?.id ?? null

type More = Partial<Used> & { picture?: number; video?: number }
/**
 * Refuse what would go over a limit. `moduleId` is where it goes, or nothing for the person's
 * own top level.
 */
export async function roomFor(who: Who, moduleId: string | null, more: More) {
  // A new module in someone else's space belongs to whoever made it, unless that is a guest.
  const mine = !moduleId || (!!more.modules && !who.guest && (await access(who.id, moduleId)).rank < 4)
  const payer = mine ? who.id : await payerOf(moduleId!)
  if (!payer) return
  const most = await limitsOf(payer)
  const own = payer === who.id
  if (more.picture && most.picture !== null && more.picture > most.picture) refuse(413, `Pictures can be up to ${sayBytes(most.picture)} here.`)
  if (more.video && most.video !== null && more.video > most.video) refuse(413, most.video ? `Videos can be up to ${sayBytes(most.video)} here.` : 'Videos are switched off here.')
  const check = (['storage', 'modules', 'links'] as const).filter((k) => most[k] !== null && more[k === 'storage' ? 'bytes' : k])
  if (!check.length) return
  const now = await usedBy(payer)
  for (const k of check) {
    const [used, add] = k === 'storage' ? [now.bytes, more.bytes!] : [now[k], more[k]!]
    const max = most[k]!
    if (used + add <= max) continue
    const what = k === 'storage' ? `${sayBytes(max)} of space` : `${max} ${k === 'modules' ? (max === 1 ? 'module' : 'modules') : max === 1 ? 'public link' : 'public links'}`
    refuse(403, own ? `That would be more than your ${what}. Make room first, or ask an admin for more.` : `The owner of this module has no room left for that (${what}).`)
  }
}

/** What one upload into a module may weigh. Null: no limit. */
export async function mostAt(moduleId: string): Promise<{ picture: number | null; video: number | null }> {
  const payer = await payerOf(moduleId)
  if (!payer) return { picture: null, video: null }
  const { picture, video } = await limitsOf(payer)
  return { picture, video }
}

/** The same for whole modules, on their way in from a copy or a file. */
export async function roomForCopy(who: Who, parentId: string | null, some: RiftModule[], pictures: Iterable<string> = []) {
  if (!some.length) return
  let [modules, bytes] = [0, 0]
  const go = (m: RiftModule) => { modules++; bytes += JSON.stringify(m?.objects ?? []).length; for (const k of Array.isArray(m?.modules) ? m.modules : []) go(k) }
  some.forEach(go)
  const { size } = await row('SELECT COALESCE(sum(size), 0)::bigint AS size FROM asset WHERE id = ANY($1)', [[...pictures]])
  await roomFor(who, parentId, { modules, bytes: bytes + size })
}

/** Note what everyone uses, and tell people once when their space is nearly full. */
export async function countUse() {
  const all = await measureUse(null)
  await rows(`INSERT INTO usage(user_id, bytes, modules, links) SELECT x.* FROM unnest($1::text[], $2::bigint[], $3::int[], $4::int[]) AS x(id, b, m, l) JOIN "user" u ON u.id = x.id
    ON CONFLICT (user_id) DO UPDATE SET bytes = EXCLUDED.bytes, modules = EXCLUDED.modules, links = EXCLUDED.links, at = now()`,
    [all.map((u) => u.id), all.map((u) => u.bytes), all.map((u) => u.modules), all.map((u) => u.links)])
  await rows('UPDATE usage SET bytes = 0, modules = 0, links = 0, at = now() WHERE NOT user_id = ANY($1)', [all.map((u) => u.id)])
  const warned = new Set((await rows('SELECT user_id FROM usage WHERE warned')).map((r) => r.user_id as string))
  for (const u of all) {
    const { storage } = await limitsOf(u.id)
    const near = storage !== null && u.bytes >= storage * 0.9
    if (near === warned.has(u.id)) continue
    await rows('UPDATE usage SET warned = $2 WHERE user_id = $1', [u.id, near])
    if (near) await notify([u.id], `You’ve used ${sayBytes(u.bytes)} of your ${sayBytes(storage)}. Once it is full you can still draw, but not add pictures, videos or modules.`, null, '/settings/profile')
  }
}

/** Pictures and videos that were taken off every canvas give their room back after a week, unless a saved version still shows them. */
export async function clearPictures() {
  for (const { module_id: id } of await rows('SELECT DISTINCT module_id FROM asset_use')) {
    const there = (await readModule(id)).objects.flatMap(assetsOf)
    await rows(
      `WITH kept AS (
         SELECT unnest($2::text[]) AS a UNION SELECT unnest(ARRAY[o->>'asset', o->>'film']) FROM version v, jsonb_array_elements(v.content->'objects') o WHERE v.module_id = $1
         UNION SELECT unnest(ARRAY[o->>'asset', o->>'film']) FROM module m, jsonb_array_elements(m.base->'objects') o WHERE m.id = $1
         UNION SELECT split_part(s #>> '{}', '/', 4) FROM (
           SELECT jsonb_path_query(v.content, '$.objects[*].body.**.src') s FROM version v WHERE v.module_id = $1
           UNION SELECT jsonb_path_query(v.content, '$.objects[*].body.**.poster') FROM version v WHERE v.module_id = $1
           UNION SELECT jsonb_path_query(m.base, '$.objects[*].body.**.src') FROM module m WHERE m.id = $1
           UNION SELECT jsonb_path_query(m.base, '$.objects[*].body.**.poster') FROM module m WHERE m.id = $1) x WHERE s #>> '{}' LIKE '/api/assets/%')
       UPDATE asset_use u SET idle_since = CASE WHEN asset_id IN (SELECT a FROM kept WHERE a IS NOT NULL) THEN NULL ELSE COALESCE(idle_since, now()) END WHERE module_id = $1`, [id, there])
  }
  await rows(`DELETE FROM asset_use WHERE idle_since < now() - interval '7 days'`)
  await dropUnused()
}
/** Uploads nobody uses. A fresh one may still be on its way into a module. */
export const dropUnused = (on?: Sql) => rows(`DELETE FROM asset a WHERE created_at < now() - interval '1 hour' AND NOT EXISTS (SELECT 1 FROM asset_use u WHERE u.asset_id = a.id)`, [], on)

export function usageRoutes(app: FastifyInstance) {
  /** One's own. */
  app.get('/api/usage', async (req) => {
    const { id, guest } = req.who
    if (guest) return refuse(403, 'Guests have no space of their own.')
    return { used: await usedBy(id), limits: await limitsOf(id) }
  })
}

const cleanRules = (b: any) => Object.entries(b && typeof b === 'object' ? b : {}).flatMap(([key, value]): { key: string; value: number | null | undefined }[] => {
  if (!KEYS.includes(key as LimitKey)) return []
  // `inherit` goes back to what applies one level up.
  if (value === 'inherit') return [{ key, value: undefined }]
  if (value === null) return [{ key, value: null }]
  const most = { picture: PICTURE_MAX, video: VIDEO_MAX }[key]
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0 || (key === 'picture' && value === 0)) return refuse(400, 'A limit is a whole number, 0 or more.')
  if (most && value > most) return refuse(400, `${key === 'video' ? 'Videos' : 'Pictures'} can be up to ${sayBytes(most)}.`)
  return [{ key, value }]
})
export async function setRules(scope: 'all' | 'team' | 'person', subject: string, b: unknown) {
  const rules = cleanRules(b)
  await tx(async (c) => {
    for (const r of rules) {
      if (r.value === undefined) await rows('DELETE FROM limit_rule WHERE scope = $1 AND subject = $2 AND key = $3', [scope, subject, r.key], c)
      else await rows('INSERT INTO limit_rule VALUES ($1, $2, $3, $4) ON CONFLICT (scope, subject, key) DO UPDATE SET value = $4', [scope, subject, r.key, r.value], c)
    }
  })
}
export const rulesFor = async (scope: string, subject = ''): Promise<Partial<Limits>> =>
  Object.fromEntries((await rows('SELECT key, value FROM limit_rule WHERE scope = $1 AND subject = $2', [scope, subject])).map((r) => [r.key, r.value]))

/** Admin only, see where this is called. */
export function limitRoutes(app: FastifyInstance) {
  app.get('/api/admin/limits', async () => ({ all: await rulesFor('all'), usual: USUAL_LIMITS }))
  app.put<{ Body: any }>('/api/admin/limits', async (req) => { await setRules('all', '', body(req)); return {} })

  /** People by what they use, the most first. */
  app.get<{ Querystring: { q?: string } }>('/api/admin/usage', async (req) => {
    const last = await row(`SELECT max(at) < now() - interval '1 minute' AS old FROM usage`)
    if (last?.old !== false) await countUse()
    const q = String(req.query.q ?? '').slice(0, 80).replace(/[\\%_]/g, '\\$&')
    const all = await rows(
      `SELECT u.id, u.name, u.email, COALESCE(x.bytes, 0) AS bytes, COALESCE(x.modules, 0) AS modules, COALESCE(x.links, 0) AS links,
         (SELECT json_build_object('is', value) FROM limit_rule l WHERE key = 'storage' AND (scope = 'all' OR (scope = 'person' AND subject = u.id) OR (scope = 'team' AND subject = (SELECT team_id FROM team_person WHERE user_id = u.id)))
           ORDER BY CASE scope WHEN 'person' THEN 0 WHEN 'team' THEN 1 ELSE 2 END LIMIT 1) AS cap,
         COALESCE((SELECT json_object_agg(key, value) FROM limit_rule WHERE scope = 'person' AND subject = u.id), '{}') AS own
       FROM "user" u LEFT JOIN usage x ON x.user_id = u.id
       WHERE u.banned IS NOT TRUE AND (u.name ILIKE '%' || $1 || '%' OR u.email ILIKE '%' || $1 || '%') ORDER BY bytes DESC, u.name LIMIT 100`, [q])
    return all.map((u) => ({ ...u, cap: u.cap ? u.cap.is : USUAL_LIMITS.storage }))
  })
  app.put<{ Params: { id: string }; Body: any }>('/api/admin/usage/:id', async (req) => {
    if (!(await row('SELECT 1 FROM "user" WHERE id = $1', [req.params.id]))) refuse(404, 'No such person.')
    await setRules('person', req.params.id, body(req))
    return {}
  })
}
