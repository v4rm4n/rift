import { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto'
import type { FastifyInstance } from 'fastify'
import { branchName, keysIn, newId, type GitConnection, type GitPage, type GitProject, type GitReview, type GitWork, type Me } from '../shared/model.ts'
import { access, need, treeOf } from './access.ts'
import { row, rows } from './db.ts'
import { notify, tasked } from './docs.ts'
import { body, refuse, SITE, text } from './http.ts'
import { metrics } from './metrics.ts'
import { COLS, member, past, reaching, setState, titleOf, type By, type Row } from './tasks.ts'

/**
 * GitLab: tasks move by themselves as the code moves.
 *
 *  - An owner connects a project to a module, with an access token. It counts for that module and
 *    whatever is nested in it, unless something in there has a connection of its own.
 *  - A branch or merge request belongs to a task when it names its number, as in `rift-142-login`.
 *    It can only reach tasks where the project is connected.
 *  - Rift always asks GitLab how things are. What GitLab sends by itself only says that it is worth
 *    asking now. So news that comes late, twice or in the wrong order can't do harm.
 *  - Whatever a person did to a task's state later than something in GitLab stays.
 *  - Rift talks to one GitLab, whose address is set where Rift runs. Nobody using Rift can point it elsewhere.
 *  - People say themselves who they are in GitLab. That puts reviews in their queue, for tasks they can
 *    open anyway. It never gives anyone access, nor a task.
 */
const secret = process.env.RIFT_GITLAB_KEY?.trim() ?? ''
const home = URL.parse(process.env.RIFT_GITLAB_URL?.trim() || 'https://gitlab.com')
const HOST = home && /^https?:$/.test(home.protocol) && !home.username ? `${home.origin}${home.pathname.replace(/\/+$/, '')}` : ''
/** On once there is a key to keep tokens safe with. */
export const GITLAB = secret.length >= 16 && !!HOST
if (secret && secret.length < 16) console.warn('  GitLab stays off: RIFT_GITLAB_KEY has to be at least 16 characters. Make one with: openssl rand -hex 32')
else if (secret && !HOST) console.warn('  GitLab stays off: RIFT_GITLAB_URL is not a web address such as https://gitlab.example.com')
else if (GITLAB) console.log(`  GitLab is on, at ${HOST}${HOST.startsWith('http:') ? '. That address is not encrypted, so access tokens can be read on the way' : ''}`)

const ROBOT: By = { id: 'gitlab', name: 'GitLab' }

// ── Secrets ──────────────────────────────────────────────────────────────────

const key = createHash('sha256').update(`rift gitlab ${secret}`).digest()
/** `about` ties a secret to the row it is in, so it can't be used in another. */
function lock(v: string, about: string) {
  const iv = randomBytes(12)
  const c = createCipheriv('aes-256-gcm', key, iv).setAAD(Buffer.from(about))
  const out = Buffer.concat([c.update(v, 'utf8'), c.final()])
  return Buffer.concat([iv, c.getAuthTag(), out]).toString('base64')
}
function unlock(v: string, about: string) {
  const b = Buffer.from(v, 'base64')
  const d = createDecipheriv('aes-256-gcm', key, b.subarray(0, 12)).setAAD(Buffer.from(about))
  d.setAuthTag(b.subarray(12, 28))
  return Buffer.concat([d.update(b.subarray(28)), d.final()]).toString('utf8')
}
const same = (a: string, b: string) => { const [x, y] = [a, b].map((s) => createHash('sha256').update(s).digest()); return timingSafeEqual(x, y) }

// ── Talking to GitLab ────────────────────────────────────────────────────────

/** What GitLab said no to. The words are Rift's own, since GitLab's may hold more than people here should see. */
class No extends Error {
  code: number
  constructor(code: number) {
    super(code === 401 ? 'GitLab doesn’t accept the access token any more. It may have run out.'
      : code === 403 ? 'The access token isn’t allowed to do that.'
      : code === 404 ? 'GitLab can’t find the project, or the token can’t see it.'
      : code ? `GitLab answered with an error (${code}).` : `Can’t reach ${new URL(HOST).host}.`)
    this.code = code
  }
}
async function talk(token: string, method: 'GET' | 'POST' | 'DELETE', path: string, sent?: object): Promise<any> {
  let r: Response
  try {
    r = await fetch(`${HOST}/api/v4${path}`, {
      method, headers: { 'private-token': token, ...(sent ? { 'content-type': 'application/json' } : {}) }, body: sent && JSON.stringify(sent),
      // Following it could take the token somewhere else.
      redirect: 'error', signal: AbortSignal.timeout(15_000),
    })
    if (!r.ok) { await r.body?.cancel(); throw new No(r.status) }
    return r.status === 204 ? null : await r.json()
  } catch (e) {
    throw e instanceof No ? e : new No(0)
  }
}
/** Up to 500 of a list, and whether that was all of it. */
async function all(token: string, path: string): Promise<{ list: any[]; whole: boolean }> {
  const list: any[] = []
  for (let page = 1; page <= 5; page++) {
    const some = await talk(token, 'GET', `${path}${path.includes('?') ? '&' : '?'}per_page=100&page=${page}`)
    if (!Array.isArray(some)) return { list, whole: false }
    list.push(...some)
    if (some.length < 100) return { list, whole: true }
  }
  return { list, whole: false }
}
/** A web address from GitLab, if it does lead there. */
const urlOf = (v: unknown, or: string): string => (typeof v === 'string' && v.startsWith(`${HOST}/`) && v.length < 2000 ? v : or)
const words = (v: unknown, max = 300) => (typeof v === 'string' ? v.slice(0, max) : '')
const face = (u: any) => (u?.username ? { username: words(u.username, 255), name: words(u.name, 255) || words(u.username, 255) } : null)

// ── Which project counts where ───────────────────────────────────────────────

type Link = {
  id: string; module_id: string; host: string; project_id: number; path: string; name: string; url: string; main: string; token: string; hook_key: string
  token_until: string | null; hook_id: number | null; signed: boolean; notes: boolean; by_id: string; by_name: string; heard_at: Date | null; synced_at: Date | null; problem: string | null
}
const LINK = 'l.id, l.module_id, l.host, l.project_id, l.path, l.name, l.url, l.main, l.token, l.hook_key, l.token_until::text, l.hook_id, l.signed, l.notes, l.by_id, l.by_name, l.heard_at, l.synced_at, l.problem'

/** The connections that count in each of these modules: their own, or those of the nearest one around them that has any. */
async function linksIn(modules: string[]): Promise<Map<string, Link[]>> {
  const out = new Map<string, Link[]>()
  if (!GITLAB || !modules.length) return out
  const found = await rows<Link & { start: string }>(
    `WITH RECURSIVE up AS (
       SELECT id AS start, id, parent_id, 0 AS deep FROM module WHERE id = ANY($1) AND EXISTS (SELECT 1 FROM git_link)
       UNION ALL SELECT up.start, p.id, p.parent_id, up.deep + 1 FROM up JOIN module p ON p.id = up.parent_id
         WHERE up.deep < 1000 AND NOT EXISTS (SELECT 1 FROM git_link x WHERE x.module_id = up.id))
     SELECT up.start, ${LINK} FROM up JOIN git_link l ON l.module_id = up.id ORDER BY lower(l.name), l.id`, [[...new Set(modules)]])
  const shut = new Set<string>()
  for (const m of new Set(found.map((l) => l.module_id))) if ((await access('', m)).trashed) shut.add(m)
  for (const { start, ...l } of found) if (!shut.has(l.module_id)) out.set(start, [...(out.get(start) ?? []), l])
  return out
}
const project = (l: Link): GitProject => ({ id: l.id, module: l.module_id, name: l.name, path: l.path, url: l.url })

type Work = {
  id: string; task_id: string; link_id: string; branch: string; iid: number | null; title: string | null; url: string; target: string | null; state: GitWork['state']
  tip: string | null; worked: boolean; pipeline: string | null; pipeline_id: number | null; pipeline_url: string | null; told: number | null
  author: { username: string; name: string } | null; reviews: Omit<GitReview, 'me'>[]; noted: boolean; merged_at: Date | null
}
const WAITING = ['created', 'waiting_for_resource', 'preparing', 'waiting_for_callback', 'pending', 'running', 'canceling']
const pipe = (s: string | null): GitWork['pipeline'] => (s === 'failed' ? 'failed' : s === 'success' ? 'passed' : s && WAITING.includes(s) ? 'running' : null)

/** What GitLab has on each of these tasks, for somebody who can open them. */
export async function workOf(userId: string, tasks: { id: string; module_id: string }[]): Promise<Map<string, GitWork[]>> {
  const out = new Map<string, GitWork[]>()
  const links = await linksIn(tasks.map((t) => t.module_id))
  if (!links.size) return out
  const me = (await row<{ username: string }>('SELECT username FROM git_person WHERE user_id = $1', [userId]))?.username
  const at = new Map(tasks.map((t) => [t.id, t.module_id]))
  for (const w of await rows<Work>('SELECT * FROM git_work WHERE task_id = ANY($1) ORDER BY at, iid', [tasks.map((t) => t.id)])) {
    if (!links.get(at.get(w.task_id)!)?.some((l) => l.id === w.link_id)) continue
    out.set(w.task_id, [...(out.get(w.task_id) ?? []), {
      id: w.id, link: w.link_id, branch: w.branch, iid: w.iid, title: w.title ?? w.branch, url: w.url, into: w.target, state: w.state, worked: w.worked, pipeline: pipe(w.pipeline), pipelineUrl: w.pipeline_url,
      author: w.author, reviews: w.reviews.map((r) => ({ ...r, me: r.username.toLowerCase() === me })), mergedAt: w.merged_at && +w.merged_at,
    }])
  }
  return out
}
export const gitMe = async (userId: string): Promise<Pick<Me, 'gitlab'>> => (GITLAB ? { gitlab: { url: HOST, username: (await row('SELECT username FROM git_person WHERE user_id = $1', [userId]))?.username ?? null } } : {})

// ── What it does to tasks ────────────────────────────────────────────────────

const fresh = (id: string) => row<Row>(`SELECT ${COLS} FROM task t WHERE t.id = $1 AND t.gone_at IS NULL AND NOT t.past`, [id])
/** Whether a person has set the state since then. */
const decided = (id: string, since: Date) => row(`SELECT 1 FROM task_log WHERE task_id = $1 AND what = 'state' AND by_id IS DISTINCT FROM 'gitlab' AND at > $2 LIMIT 1`, [id, since])
const when = (v: unknown) => { const d = new Date(typeof v === 'string' ? v : NaN); return Number.isNaN(+d) ? new Date() : d }

/** Somebody is working on it. */
async function begun(id: string, branch: string, at: Date) {
  const t = await fresh(id)
  if (!t || t.state !== 'todo' || (await decided(id, at))) return
  await past(id, ROBOT, 'pushed', null, branch)
  await setState(t, 'doing', ROBOT)
}
/** Something was merged. That finishes the task, unless there is more to it. */
async function landed(id: string, name: string, author: string | undefined, at: Date) {
  const t = await fresh(id)
  if (!t) return
  await past(id, ROBOT, 'merged', null, name)
  if (t.state === 'done' || (await decided(id, at))) return
  const steps = await rows<Row>(`SELECT ${COLS} FROM task t WHERE t.parent_id = $1 AND t.gone_at IS NULL AND t.state <> 'done'`, [id])
  const more = await row(`SELECT 1 FROM git_work WHERE task_id = $1 AND state IN ('draft', 'open') LIMIT 1`, [id])
  if (!steps.length && !more) return setState(t, 'done', ROBOT)
  // The step of whoever wrote it, if that is beyond doubt.
  const people = author ? (await rows('SELECT user_id FROM git_person WHERE username = $1', [author.toLowerCase()])).map((r) => r.user_id as string) : []
  const theirs = people.length === 1 ? steps.filter((s) => s.who_id === people[0]) : []
  if (theirs.length === 1 && !more) await setState(theirs[0], 'done', ROBOT)
  else if (t.state === 'todo') await setState(t, 'doing', ROBOT)
}
/** Only whoever has the task hears that a pipeline failed, once for each pipeline. */
async function broke(id: string, w: Pick<Work, 'pipeline' | 'pipeline_id' | 'told' | 'id'>, name: string) {
  if (w.pipeline !== 'failed' || !w.pipeline_id || w.told === w.pipeline_id) return
  await rows('UPDATE git_work SET told = $2 WHERE id = $1', [w.id, w.pipeline_id])
  const t = await fresh(id)
  if (t) await notify(await reaching([t.who_id], t.module_id), `The pipeline of ${name} failed, for “${await titleOf(t)}”.`, t.module_id, `/t/${t.id}`)
}

// ── Asking GitLab ────────────────────────────────────────────────────────────

type Hint = { iids: Set<number>; whole: boolean }
const DAY = 86_400_000

async function look(l: Link, hint: Hint) {
  const token = unlock(l.token, l.id)
  const p = `/projects/${l.project_id}`
  const began = new Date()
  const changed = new Set<string>()
  // A little overlap, for clocks that don't agree. Seeing something twice does nothing.
  const since = new Date(l.synced_at ? +l.synced_at - 5 * 60_000 : +began - 30 * DAY).toISOString()
  /** Tasks by these numbers that this project counts for. */
  const named = async (ns: number[]) => {
    if (!ns.length) return []
    const found = await rows<Row>(`SELECT ${COLS} FROM task t WHERE t.n = ANY($1) AND NOT t.past AND t.gone_at IS NULL`, [ns])
    const links = await linksIn(found.map((t) => t.module_id))
    return found.filter((t) => links.get(t.module_id)?.some((x) => x.id === l.id))
  }
  const mine = () => rows<Work>('SELECT w.* FROM git_work w JOIN task t ON t.id = w.task_id WHERE w.link_id = $1 AND NOT t.past', [l.id])

  // Merge requests first, so that a branch that has one isn't taken for a branch alone.
  const news = await all(token, `${p}/merge_requests?state=all&scope=all&order_by=updated_at&updated_after=${encodeURIComponent(since)}`)
  let have = await mine()
  const iids = new Set(hint.iids)
  for (const m of news.list) if (keysIn(m.title, m.source_branch).length || have.some((w) => w.iid === m.iid)) iids.add(m.iid)
  if (hint.whole) for (const w of have) if (w.iid && (w.state === 'open' || w.state === 'draft')) iids.add(w.iid)
  for (const iid of iids) {
    const m = await talk(token, 'GET', `${p}/merge_requests/${iid}`).catch((e) => { if (e.code === 404) return null; throw e })
    // What comes from a fork is anybody's, so it can't move tasks here.
    const tasks = m && m.source_project_id === m.target_project_id ? await named(keysIn(m.title, m.source_branch)) : []
    for (const w of have) if (w.iid === iid && w.state !== 'merged' && !tasks.some((t) => t.id === w.task_id)) { await rows('DELETE FROM git_work WHERE id = $1', [w.id]); changed.add(w.task_id) }
    if (!tasks.length) continue
    const state: GitWork['state'] = m.state === 'merged' ? 'merged' : m.state === 'closed' ? 'closed' : m.draft ? 'draft' : 'open'
    const asked = state === 'open' || state === 'draft' ? await talk(token, 'GET', `${p}/merge_requests/${iid}/reviewers`).catch(() => null) : null
    const reviews = (Array.isArray(asked) ? asked : (m.reviewers ?? []).map((user: any) => ({ user }))).slice(0, 20).flatMap((r: any): Work['reviews'] => {
      const u = face(r.user)
      return u ? [{ ...u, said: r.state === 'approved' ? 'approved' : r.state === 'requested_changes' ? 'changes' : r.state === 'reviewed' ? 'seen' : 'waiting', since: +when(r.created_at ?? m.created_at) }] : []
    })
    for (const t of tasks) {
      const w = have.find((x) => x.task_id === t.id && x.iid === iid)
      const url = urlOf(m.web_url, `${l.url}/-/merge_requests/${iid}`)
      const h = m.head_pipeline
      // The branch it came from is part of it now.
      await rows('DELETE FROM git_work WHERE task_id = $1 AND link_id = $2 AND branch = $3 AND iid IS NULL', [t.id, l.id, words(m.source_branch)])
      const now = (await row<Work>(
        `INSERT INTO git_work(task_id, link_id, branch, iid, title, url, target, state, tip, worked, pipeline, pipeline_id, pipeline_url, author, reviews, at, merged_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, true, $10, $11, $12, $13, $14, $15, $16)
         ON CONFLICT (task_id, link_id, branch, COALESCE(iid, 0)) DO UPDATE SET title = $5, url = $6, target = $7, state = $8, tip = $9, pipeline = $10, pipeline_id = $11, pipeline_url = $12, author = $13,
           reviews = CASE WHEN $8 IN ('open', 'draft') THEN $14::jsonb ELSE git_work.reviews END, merged_at = $16 RETURNING *`,
        [t.id, l.id, words(m.source_branch), iid, words(m.title), url, words(m.target_branch), state, words(m.sha, 64), h ? words(h.status, 40) : null, h?.id ?? null, h ? urlOf(h.web_url, url) : null,
          JSON.stringify(face(m.author)), JSON.stringify(reviews), when(m.created_at), state === 'merged' ? when(m.merged_at) : null]))!
      if (!w || JSON.stringify({ ...w, told: 0, noted: 0 }) !== JSON.stringify({ ...now, told: 0, noted: 0 })) changed.add(t.id)
      if (state === 'merged' && w?.state !== 'merged') await landed(t.id, `!${iid}`, m.author?.username, when(m.merged_at))
      if ((state === 'open' || state === 'draft') && (!w || w.state === 'closed')) await begun(t.id, now.branch, when(w ? m.updated_at : m.created_at))
      if (state === 'open') {
        // Whoever is asked now and wasn't before.
        const open = (x: Work | undefined) => (x?.state === 'open' ? x.reviews.filter((r) => r.said === 'waiting').map((r) => r.username.toLowerCase()) : [])
        const news = open(now).filter((u) => !open(w).includes(u) && u !== now.author?.username.toLowerCase())
        const people = news.length ? (await rows('SELECT user_id FROM git_person WHERE username = ANY($1)', [news])).map((r) => r.user_id as string) : []
        if (people.length) await notify(await reaching(people, t.module_id), `${now.author?.name ?? 'Someone'} asks you to review “${await titleOf(t)}”.`, t.module_id, `/t/${t.id}`)
      }
      if (state !== 'merged' && state !== 'closed') await broke(t.id, now, `!${iid}`)
      if (l.notes && SITE && !now.noted && state !== 'closed' && state !== 'merged') {
        await rows('UPDATE git_work SET noted = true WHERE id = $1', [now.id])
        // Only the number: whoever reads it in GitLab may not be able to open the task.
        await talk(token, 'POST', `${p}/merge_requests/${iid}/notes`, { body: `Rift task: [rift-${t.n}](${SITE}/t/${t.id})` }).catch(() => {})
      }
    }
  }

  const main = (await talk(token, 'GET', `${p}/repository/branches/${encodeURIComponent(l.main)}`).catch((e) => { if (e.code === 404) return null; throw e }))?.commit?.id
  const branches = await all(token, `${p}/repository/branches?search=rift-`)
  have = await mine()
  const there = new Set<string>()
  for (const b of branches.list) {
    const name = words(b.name)
    if (name === l.main) continue
    there.add(name)
    for (const t of await named(keysIn(name))) {
      if (have.some((w) => w.task_id === t.id && w.branch === name && w.iid)) continue
      const w = have.find((x) => x.task_id === t.id && x.branch === name)
      if (w?.state === 'merged') continue
      const tip = words(b.commit?.id, 64)
      const done = b.merged === true || tip === main
      // A branch that was only just made has nothing on it yet, and GitLab may call that merged.
      const worked = w?.worked || (!done && tip !== w?.tip)
      const landing = done && !!w?.worked
      const moved = !w || w.tip !== tip || landing
      const url = urlOf(b.web_url, l.url)
      let h: any = null
      const ask = worked && !landing && (moved || hint.whole || (w && pipe(w.pipeline) === 'running') || !w?.pipeline)
      if (ask) h = (await talk(token, 'GET', `${p}/pipelines?ref=${encodeURIComponent(name)}&per_page=1`).catch(() => null))?.[0] ?? null
      if (!moved && (!ask || h?.status === w?.pipeline)) continue
      const now = (await row<Work>(
        `INSERT INTO git_work(task_id, link_id, branch, url, state, tip, worked, pipeline, pipeline_id, pipeline_url, merged_at) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
         ON CONFLICT (task_id, link_id, branch, COALESCE(iid, 0)) DO UPDATE SET state = $5, tip = $6, worked = $7, pipeline = $8, pipeline_id = $9, pipeline_url = $10, merged_at = $11 RETURNING *`,
        [t.id, l.id, name, url, landing ? 'merged' : 'branch', tip, worked, h ? words(h.status, 40) : null, h?.id ?? null, h ? urlOf(h.web_url, url) : null, landing ? began : null]))!
      changed.add(t.id)
      if (landing) await landed(t.id, name, undefined, began)
      else if (worked && moved) await begun(t.id, name, when(b.commit?.committed_date))
      await broke(t.id, now, name)
    }
  }
  if (branches.whole) for (const w of have) if (!w.iid && w.state === 'branch' && !there.has(w.branch)) { await rows('DELETE FROM git_work WHERE id = $1', [w.id]); changed.add(w.task_id) }

  // Work can also go straight to the main branch, with the number in the message.
  const commits = await all(token, `${p}/repository/commits?ref_name=${encodeURIComponent(l.main)}&since=${encodeURIComponent(since)}`).catch((e) => { if (e.code === 404) return { list: [] as any[] }; throw e })
  for (const c of commits.list) for (const t of await named(keysIn(c.message))) if (t.state === 'todo') { await begun(t.id, l.main, when(c.committed_date)); changed.add(t.id) }

  await rows('UPDATE git_link SET synced_at = $2, problem = NULL WHERE id = $1', [l.id, began])
  if (changed.size) for (const m of await rows('SELECT DISTINCT module_id FROM task WHERE id = ANY($1)', [[...changed]])) void tasked(m.module_id)
}

const find = (id: string) => row<Link>(`SELECT ${LINK} FROM git_link l WHERE l.id = $1`, [id])
const waiting = new Map<string, Hint>()
const busy = new Map<string, Promise<void>>()
/** Bring what Rift knows up to date. One at a time for each connection; what is asked meanwhile is done together afterwards. */
export function sync(id: string, hint: { iid?: number; whole?: boolean } = {}): Promise<void> {
  const h = waiting.get(id) ?? { iids: new Set<number>(), whole: false }
  if (hint.iid) h.iids.add(hint.iid)
  h.whole ||= !!hint.whole
  waiting.set(id, h)
  const run = (busy.get(id) ?? Promise.resolve()).then(async () => {
    const now = waiting.get(id)
    if (!now) return
    waiting.delete(id)
    const l = await find(id)
    if (!l || (await access('', l.module_id)).trashed) return
    await rows('UPDATE git_link SET tried_at = now() WHERE id = $1', [id])
    try {
      if (l.host !== HOST) throw new Error('This was made for another GitLab than the one Rift is set to now. Connect it again.')
      await look(l, now)
      if (l.problem) void tasked(l.module_id)
    } catch (e: any) {
      const words = e instanceof No || l.host !== HOST ? e.message : e.code === 'ERR_OSSL_EVP_BAD_DECRYPT' || /authenticate data/.test(e.message) ? 'RIFT_GITLAB_KEY has changed, so the access token can’t be read any more. Connect it again.' : null
      if (!words) metrics.error('gitlab', e)
      const why = words ?? 'Something went wrong on our side while looking at GitLab.'
      await rows('UPDATE git_link SET problem = $2 WHERE id = $1', [id, why])
      // Nothing gets better by itself here, so whoever connected it hears about it. A GitLab that is down comes back.
      if (l.problem !== why && (!(e instanceof No) || [401, 403, 404].includes(e.code))) await notify(await reaching([l.by_id], l.module_id), `${l.name} in GitLab has stopped updating tasks. ${why}`, l.module_id, '/settings/integrations/gitlab')
    }
  }).finally(() => { if (busy.get(id) === run) busy.delete(id) })
  busy.set(id, run)
  return run
}
/** Several things at once in GitLab are looked at together. */
const soon = new Map<string, NodeJS.Timeout>()
function poke(id: string, iid?: number) {
  const h = waiting.get(id) ?? { iids: new Set<number>(), whole: false }
  if (iid) h.iids.add(iid)
  waiting.set(id, h)
  if (!soon.has(id)) soon.set(id, setTimeout(() => { soon.delete(id); void sync(id) }, 700).unref())
}
/** Every minute where GitLab can't reach Rift, and now and then where it can, in case something got lost. */
async function round() {
  for (const { id } of await rows(`SELECT id FROM git_link WHERE tried_at IS NULL OR tried_at < now() - CASE WHEN problem IS NOT NULL OR hook_id IS NOT NULL THEN interval '10 minutes' ELSE interval '55 seconds' END`)) await sync(id, { whole: true })
}
if (GITLAB) setInterval(() => void round().catch((e) => metrics.error('gitlab', e)), 30_000).unref()

// ── What GitLab sends ────────────────────────────────────────────────────────

const b64 = (hex: Buffer) => hex.toString('base64')
/** For a GitLab older than 19, which can't sign: a word of its own, that says nothing about the key. */
const plain = (k: string) => createHmac('sha256', Buffer.from(k, 'base64')).update('plain').digest('hex')

export function gitlabDoor(app: FastifyInstance) {
  if (!GITLAB) return
  // The signature is over the exact bytes.
  app.removeAllContentTypeParsers()
  app.addContentTypeParser('*', { parseAs: 'buffer' }, (_req, sent, done) => done(null, sent))
  app.post<{ Params: { id: string } }>('/api/gitlab/:id', async (req) => {
    const l = (await find(req.params.id)) ?? refuse(404, 'Not found.')
    const raw = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0)
    const head = (k: string) => String(req.headers[k] ?? '')
    const no = () => refuse(401, 'That isn’t from the GitLab this was made for.')
    const k = (() => { try { return unlock(l.hook_key, l.id) } catch { return no() } })()
    if (head('webhook-signature')) {
      const [id, at] = [head('webhook-id'), head('webhook-timestamp')]
      if (!(Math.abs(Date.now() / 1000 - Number(at)) < 300)) no()
      const good = `v1,${b64(createHmac('sha256', Buffer.from(k, 'base64')).update(`${id}.${at}.`).update(raw).digest())}`
      if (!head('webhook-signature').split(' ').some((s) => same(s, good))) no()
    } else if (l.signed || !same(head('x-gitlab-token'), plain(k))) no()
    await rows('UPDATE git_link SET heard_at = now(), signed = signed OR $2 WHERE id = $1', [l.id, !!head('webhook-signature')])
    // Most of what happens in a project has nothing to do with tasks here.
    const said = raw.toString('utf8')
    if (!keysIn(said).length) return {}
    let m: any = null
    try { m = JSON.parse(said) } catch { return {} }
    const iid = m?.object_kind === 'merge_request' ? m.object_attributes?.iid : m?.merge_request?.iid
    poke(l.id, Number.isInteger(iid) && iid > 0 ? iid : undefined)
    return {}
  })
}

// ── Connecting ───────────────────────────────────────────────────────────────

/** `group/app` out of whatever was pasted: that, or any address inside the project. */
function pathOf(v: string): string {
  let s = v.trim()
  if (/^\w+:\/\//.test(s)) s = s.startsWith(`${HOST}/`) ? s.slice(HOST.length + 1) : refuse(400, `That isn’t on ${new URL(HOST).host}, the GitLab this Rift works with.`)
  s = s.split(/[?#]/)[0].split('/-/')[0].replace(/^\/+|\/+$/g, '').replace(/\.git$/, '')
  return /^[\w.-]+(\/[\w.-]+)+$/.test(s) ? s : refuse(400, 'Write the project as its address shows it, such as acme/website.')
}
/** GitLab's no becomes an answer that helps whoever is waiting for it. */
const asked = <T>(p: Promise<T>) => p.catch((e) => { if (e instanceof No) return refuse(400, e.message); throw e })
const reachable = () => !!SITE?.startsWith('https:')

function shown(l: Link): GitConnection {
  return { ...project(l), by: l.by_name, live: !!l.hook_id, heardAt: l.heard_at && +l.heard_at, syncedAt: l.synced_at && +l.synced_at, until: l.token_until, notes: l.notes, problem: l.problem }
}

export function gitlabRoutes(app: FastifyInstance) {
  /** What the page about it in Settings shows, also while it is off: the connections of every module somebody can open. */
  app.get('/api/integrations/gitlab', async (req): Promise<GitPage> => {
    const who = member(req)
    if (!GITLAB) return { on: false, why: who.admin ? (!secret ? 'none' : secret.length < 16 ? 'short' : 'address') : null, links: [] }
    const links = await rows<Link>(`SELECT ${LINK} FROM git_link l WHERE l.module_id = ANY($1) ORDER BY lower(l.path), l.id`, [(await treeOf(who.id)).map((m) => m.id)])
    return { on: true, why: null, links: links.map((l) => ({ ...shown(l), mine: l.by_id === who.id })) }
  })
  if (!GITLAB) return

  /** Which projects count in each module somebody can open. */
  app.get('/api/git', async (req): Promise<Record<string, GitProject[]>> => {
    if (req.who.guest) return {}
    const links = await linksIn((await treeOf(req.who.id)).map((m) => m.id))
    return Object.fromEntries([...links].map(([m, ls]) => [m, ls.map(project)]))
  })
  app.put<{ Body: any }>('/api/git/me', async (req) => {
    const who = member(req)
    const name = String(body(req).username ?? '').trim().replace(/^@/, '').toLowerCase()
    if (!name) await rows('DELETE FROM git_person WHERE user_id = $1', [who.id])
    else if (!/^[\w.-]{1,255}$/.test(name)) refuse(400, 'A GitLab username has letters, digits, dots, dashes and underscores.')
    else await rows('INSERT INTO git_person VALUES ($1, $2) ON CONFLICT (user_id) DO UPDATE SET username = $2', [who.id, name])
    return gitMe(who.id)
  })

  /** Connect a project, or give a connection that is there another token. */
  app.post<{ Params: { id: string }; Body: any }>('/api/modules/:id/git', async (req) => {
    const who = member(req)
    const module = req.params.id
    if (module.startsWith('home_')) refuse(400, 'Pick a module. Your home can’t be connected.')
    await need(who.id, module, 4)
    const b = body(req)
    const path = pathOf(text(b.project, 500, 'The project'))
    const token = text(b.token, 500, 'The access token')
    if (/[^\x21-\x7e]/.test(token)) refuse(400, 'That doesn’t look like an access token.')
    if (b.agreed !== true) refuse(400, 'Confirm first that everyone in the module may see this.')
    const p = await asked(talk(token, 'GET', `/projects/${encodeURIComponent(path)}`))
    if (!Number.isInteger(p?.id)) refuse(400, 'GitLab gave an answer Rift doesn’t understand.')
    const known = await talk(token, 'GET', '/personal_access_tokens/self').catch(() => null)
    const was = await row<Link>(`SELECT ${LINK} FROM git_link l WHERE l.module_id = $1 AND l.project_id = $2`, [module, p.id])
    if (!was && (await row('SELECT count(*)::int AS n FROM git_link WHERE module_id = $1', [module])).n >= 20) refuse(400, 'That’s a lot of projects for one module.')
    const id = was?.id ?? newId(24)
    const k = b64(randomBytes(32))
    // The same number at another GitLab is another project.
    if (was && was.host !== HOST) await rows('DELETE FROM git_work WHERE link_id = $1', [was.id])
    else if (was?.hook_id) await talk(token, 'DELETE', `/projects/${p.id}/hooks/${was.hook_id}`).catch(() => {})
    await rows(`INSERT INTO git_link(id, module_id, host, project_id, path, name, url, main, token, hook_key, token_until, notes, by_id, by_name) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)
      ON CONFLICT (module_id, project_id) DO UPDATE SET host = $3, path = $5, name = $6, url = $7, main = $8, token = $9, hook_key = $10, token_until = $11, notes = $12, by_id = $13, by_name = $14, hook_id = NULL, signed = false, problem = NULL`,
    [id, module, HOST, p.id, words(p.path_with_namespace, 500) || path, words(p.name) || path, urlOf(p.web_url, `${HOST}/${path}`), words(p.default_branch) || 'main', lock(token, id), lock(k, id),
      /^\d{4}-\d\d-\d\d$/.test(known?.expires_at) ? known.expires_at : null, b.notes !== false, who.id, who.name])
    // A token that may only read can't add this. Then Rift asks every minute instead.
    const at = (await row<{ id: string }>('SELECT id FROM git_link WHERE module_id = $1 AND project_id = $2', [module, p.id]))!.id
    const hook = reachable() && await talk(token, 'POST', `/projects/${p.id}/hooks`, {
      url: `${SITE}/api/gitlab/${at}`, name: 'Rift', push_events: true, merge_requests_events: true, pipeline_events: true, enable_ssl_verification: true, signing_token: `whsec_${k}`, token: plain(k),
    }).catch(() => null)
    if (hook?.id) await rows('UPDATE git_link SET hook_id = $2 WHERE id = $1', [at, hook.id])
    await sync(at, { whole: true })
    void tasked(module)
    return shown((await find(at))!)
  })

  const own = async (userId: string, id: string) => {
    const l = (await find(id)) ?? refuse(404, 'That connection is gone.')
    const a = await need(userId, l.module_id, 1)
    // Whoever gave the token can always take it back.
    if (a.rank < 4 && l.by_id !== userId) refuse(403, 'Only an owner of the module can change its connections.')
    return l
  }
  app.post<{ Params: { id: string } }>('/api/git/:id/check', async (req) => {
    const l = await own(member(req).id, req.params.id)
    await sync(l.id, { whole: true })
    return shown((await find(l.id))!)
  })
  app.delete<{ Params: { id: string } }>('/api/git/:id', async (req) => {
    const l = await own(member(req).id, req.params.id)
    if (l.hook_id && l.host === HOST) { try { await talk(unlock(l.token, l.id), 'DELETE', `/projects/${l.project_id}/hooks/${l.hook_id}`) } catch { /* It has nowhere to go any more. */ } }
    await rows('DELETE FROM git_link WHERE id = $1', [l.id])
    void tasked(l.module_id)
    return {}
  })

  /** Make a branch for a task, named after it. */
  app.post<{ Params: { id: string }; Body: any }>('/api/tasks/:id/branch', async (req) => {
    const who = member(req)
    const t = (await fresh(req.params.id)) ?? refuse(404, 'That task is gone, or it isn’t shared with you.')
    await need(who.id, t.module_id, 2)
    const links = (await linksIn([t.module_id])).get(t.module_id) ?? []
    const l = (body(req).link ? links.find((x) => x.id === body(req).link) : links[0]) ?? refuse(400, 'No GitLab project is connected here.')
    // Someone who was only let into a nested module doesn't get to write to the project of what is around it.
    if ((await access(who.id, l.module_id)).rank < 2) refuse(403, 'Only people who can work in the module that is connected to GitLab can make branches from here.')
    if (l.host !== HOST) refuse(400, l.problem ?? 'Connect GitLab again first.')
    const name = branchName(t.n, await titleOf(t))
    if (await row('SELECT 1 FROM git_work WHERE task_id = $1 AND link_id = $2 AND branch = $3', [t.id, l.id, name])) return { branch: name }
    const made = await asked(talk(unlock(l.token, l.id), 'POST', `/projects/${l.project_id}/repository/branches`, { branch: name, ref: l.main }).catch((e) => {
      if (e.code === 403) return refuse(400, `The access token may only read. Make the branch yourself and Rift finds it: git switch -c ${name}`)
      // It is there already.
      if (e.code === 400) return null
      throw e
    }))
    if (made) {
      await rows(`INSERT INTO git_work(task_id, link_id, branch, url, state, tip) VALUES ($1, $2, $3, $4, 'branch', $5) ON CONFLICT DO NOTHING`, [t.id, l.id, name, urlOf(made.web_url, l.url), words(made.commit?.id, 64)])
      await past(t.id, who, 'branch', null, name)
      void tasked(t.module_id)
    } else {
      await sync(l.id)
      if (!(await row('SELECT 1 FROM git_work WHERE task_id = $1 AND branch = $2', [t.id, name]))) refuse(400, `GitLab wouldn’t make a branch called ${name}.`)
    }
    return { branch: name }
  })
}
