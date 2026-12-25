import type { FastifyInstance } from 'fastify'
import { newId, titleOf, type Thread } from '../shared/model.ts'
import { access, isGuest, need, treeOf } from './access.ts'
import type { Who } from './auth.ts'
import { row, rows } from './db.ts'
import { commented as redraw, notify, readModule, tasked, whereabouts } from './docs.ts'
import { body, refuse, text } from './http.ts'
import { log } from './metrics.ts'
import { colorOf } from './names.ts'

/**
 * Comments on objects. Everyone who can open a module reads them; contributors
 * and up write and settle them, also where they may not edit the drawing.
 *
 * A comment on a module's card belongs to that module itself (`object_id` null),
 * not to the canvas the card happens to sit on. So everyone who can open the
 * module finds it, wherever they keep its card.
 */

type Comment = { id: string; module_id: string; object_id: string | null; thread_id: string | null; by_id: string }
const find = async (id: string): Promise<Comment> => (await row<Comment>('SELECT * FROM comment WHERE id = $1', [id])) ?? refuse(404, 'That comment is gone.')

/** Tasks count the comments about them, so where there are tasks they are news too. */
async function commented(module: string) {
  await redraw(module)
  if (await row('SELECT 1 FROM task WHERE module_id = $1 AND gone_at IS NULL AND NOT past LIMIT 1', [module])) await tasked(module)
}

/** Wrapping objects in a module takes their comments along; undoing it brings them back. */
export async function carryComments(from: string, to: string) {
  const ids = (await rows('SELECT DISTINCT object_id AS id FROM comment WHERE module_id = $1 AND object_id IS NOT NULL', [from])).map((r) => r.id as string)
  if (!ids.length) return
  const there = new Set((await readModule(to)).objects.map((o) => o.id))
  const moved = ids.filter((id) => there.has(id))
  if (!moved.length) return
  await rows(
    `UPDATE comment SET module_id = $2 WHERE module_id = $1
       AND COALESCE(thread_id, id) IN (SELECT id FROM comment WHERE module_id = $1 AND object_id = ANY($3))`, [from, to, moved])
  void commented(from)
  void commented(to)
}

/** Objects that move to another canvas take their conversations along. `ids` maps each to its id over there. */
export async function moveComments(from: string, to: string, ids: Record<string, string>) {
  const r = await rows(
    `UPDATE comment c SET module_id = $2, object_id = n.id FROM comment t, unnest($3::text[], $4::text[]) AS n(was, id)
     WHERE t.id = COALESCE(c.thread_id, c.id) AND t.module_id = $1 AND t.object_id = n.was RETURNING c.id`, [from, to, Object.keys(ids), Object.values(ids)])
  if (!r.length) return
  void commented(from)
  void commented(to)
}

/** Tell the people a comment concerns: the conversation so far, or the module's owners when it starts one. */
async function tell(who: Who, moduleId: string, thread: string, isNew: boolean, words: string) {
  const { title } = await row('SELECT title FROM module WHERE id = $1', [moduleId])
  const concerned = isNew
    ? (await access(who.id, moduleId)).owners
    : (await rows('SELECT DISTINCT by_id FROM comment WHERE id = $1 OR thread_id = $1', [thread])).map((r) => r.by_id as string)
  // On a task it concerns whoever works on it and whoever follows it, from the first word on.
  const about = await rows<{ id: string }>(
    `WITH ts AS (SELECT t.id, t.who_id FROM comment c JOIN task t ON t.module_id = c.module_id AND t.object_id IS NOT DISTINCT FROM c.object_id AND t.parent_id IS NULL AND t.gone_at IS NULL AND NOT t.past WHERE c.id = $1)
     SELECT who_id AS id FROM ts WHERE who_id IS NOT NULL UNION SELECT who_id FROM task WHERE parent_id IN (SELECT id FROM ts) AND gone_at IS NULL AND who_id IS NOT NULL
     UNION SELECT user_id FROM task_follow WHERE task_id IN (SELECT id FROM ts)`, [thread])
  const looking = new Set(whereabouts().filter((p) => p.module === moduleId).map((p) => p.id))
  // Hiding a conversation also means not hearing about it.
  const deaf = new Set((await rows('SELECT user_id FROM comment_hidden WHERE thread_id = $1', [thread])).map((r) => r.user_id as string))
  const to: string[] = []
  for (const id of new Set([...concerned, ...about.map((r) => r.id)])) {
    if (id === who.id || isGuest(id) || looking.has(id) || deaf.has(id)) continue
    const a = await access(id, moduleId)
    if (a.rank && !a.trashed) to.push(id)
  }
  const short = words.replace(/\s+/g, ' ')
  await notify(to, `${who.name} ${isNew ? 'commented on' : 'replied in'} “${title}”: ${short.length > 90 ? `${short.slice(0, 88)}…` : short}`, moduleId, `/m/${moduleId}/c/${thread}`)
}

const SAID = `SELECT c.id, c.module_id, c.object_id, c.thread_id, c.by_id, COALESCE(u.name, c.by_name) AS name, c.text, c.at, c.edited_at, c.resolved_at, c.resolved_by,
    EXISTS (SELECT 1 FROM comment_hidden h WHERE h.thread_id = c.id AND h.user_id = $1) AS hidden
  FROM comment c JOIN comment t ON t.id = COALESCE(c.thread_id, c.id) LEFT JOIN "user" u ON u.id = c.by_id`
function threadsOf(all: any[]): Thread[] {
  const threads = new Map<string, Thread>()
  for (const c of all) {
    if (!c.thread_id) threads.set(c.id, { id: c.id, module: c.module_id, object: c.object_id, resolved: c.resolved_at && { at: +c.resolved_at, by: c.resolved_by }, hidden: c.hidden, comments: [] })
  }
  for (const c of all) {
    threads.get(c.thread_id ?? c.id)?.comments.push({
      id: c.id, by: { id: c.by_id, name: c.name, color: colorOf(c.by_id), guest: isGuest(c.by_id) }, text: c.text, at: +c.at, edited: !!c.edited_at,
    })
  }
  return [...threads.values()]
}

export function commentRoutes(app: FastifyInstance) {
  /** Conversations on this canvas: about its objects, about itself, and about the modules whose cards sit on it. */
  app.get<{ Params: { id: string } }>('/api/modules/:id/comments', async (req): Promise<Thread[]> => {
    const { who, params: { id } } = req
    await need(who.id, id, 1)
    const parent = id === `home_${who.id}` ? null : id
    const inside = (await treeOf(who.id)).filter((t) => t.parentId === parent).map((t) => t.id)
    return threadsOf(await rows(`${SAID} WHERE t.module_id = $2 OR (t.module_id = ANY($3) AND t.object_id IS NULL) ORDER BY c.at, c.id`, [who.id, id, inside]))
  })

  /** The latest conversations everywhere, or in one module and all that is nested in it. */
  app.get<{ Querystring: { module?: string } }>('/api/comments', async (req): Promise<Thread[]> => {
    const { who, query: { module } } = req
    const tree = await treeOf(who.id)
    const home = `home_${who.id}`
    const under = new Set([module])
    for (let n = -1; n < under.size;) { n = under.size; for (const m of tree) if (m.parentId && under.has(m.parentId)) under.add(m.id) }
    const modules = [...tree.map((m) => m.id), ...(who.guest ? [] : [home])].filter((m) => !module || module === home || under.has(m))
    const threads = threadsOf(await rows(
      `${SAID} WHERE t.id IN (SELECT COALESCE(thread_id, id) FROM comment WHERE module_id = ANY($2) GROUP BY 1 ORDER BY max(at) DESC LIMIT 100) ORDER BY c.at, c.id`, [who.id, modules]))
    // What each is about, by name. One about something that was deleted stays with it.
    const names = new Map<string, string>()
    await Promise.all([...new Set(threads.filter((t) => t.object).map((t) => t.module))].map(async (m) => { for (const o of (await readModule(m)).objects) names.set(`${m}/${o.id}`, titleOf(o)) }))
    return threads.flatMap((t) => (!t.object ? [t] : names.has(`${t.module}/${t.object}`) ? [{ ...t, title: names.get(`${t.module}/${t.object}`) }] : []))
  })

  /** Start a conversation, or add to one. */
  app.post<{ Params: { id: string }; Body: any }>('/api/modules/:id/comments', async (req) => {
    const { who, params: { id } } = req
    await need(who.id, id, 2)
    const b = body(req)
    const words = text(b.text, 4000, 'The comment')
    let object: string | null = null
    let thread: string | null = null
    if (b.thread != null) {
      const t = await find(String(b.thread))
      if (t.module_id !== id || t.thread_id) refuse(404, 'That conversation is gone.')
      thread = t.id
      // Answering something settled opens it again.
      await rows('UPDATE comment SET resolved_at = NULL, resolved_by = NULL WHERE id = $1', [thread])
    } else if (b.object != null) {
      object = String(b.object)
      if (!(await readModule(id)).objects.some((o) => o.id === object && o.type !== 'module')) refuse(404, 'That object is gone.')
    }
    const made = newId()
    await rows('INSERT INTO comment(id, module_id, object_id, thread_id, by_id, by_name, text) VALUES ($1, $2, $3, $4, $5, $6, $7)',
      [made, id, object, thread, who.id, who.name, words])
    log('comment', who.id, id)
    await tell(who, id, thread ?? made, !thread, words)
    void commented(id)
    return { id: made }
  })

  /** Reword your own comment, or settle or reopen a conversation. */
  app.patch<{ Params: { id: string }; Body: any }>('/api/comments/:id', async (req) => {
    const { who } = req
    const c = await find(req.params.id)
    await need(who.id, c.module_id, 2)
    const b = body(req)
    if (b.text !== undefined) {
      if (c.by_id !== who.id) refuse(403, 'Only the person who wrote a comment can change it.')
      await rows('UPDATE comment SET text = $2, edited_at = now() WHERE id = $1', [c.id, text(b.text, 4000, 'The comment')])
    }
    if (typeof b.resolved === 'boolean') {
      if (c.thread_id) refuse(400, 'Only a whole conversation can be resolved.')
      await rows('UPDATE comment SET resolved_at = CASE WHEN $2 THEN now() END, resolved_by = CASE WHEN $2 THEN $3 END WHERE id = $1', [c.id, b.resolved, who.name])
    }
    void commented(c.module_id)
    return {}
  })

  /** Put conversations out of your own sight, or back. */
  app.put<{ Body: any }>('/api/comments/hidden', async (req) => {
    const { who } = req
    const b = body(req)
    const ids = (Array.isArray(b.ids) ? b.ids : []).slice(0, 2000).map(String)
    if (!b.hidden) await rows('DELETE FROM comment_hidden WHERE user_id = $1 AND thread_id = ANY($2)', [who.id, ids])
    else for (const id of ids) {
      const c = await find(id)
      await need(who.id, c.module_id, 1)
      if (!c.thread_id) await rows('INSERT INTO comment_hidden VALUES ($1, $2) ON CONFLICT DO NOTHING', [id, who.id])
    }
    return {}
  })

  /** Your own comment, or anyone's as a maintainer. Deleting the first one deletes the conversation. */
  app.delete<{ Params: { id: string } }>('/api/comments/:id', async (req) => {
    const { who } = req
    const c = await find(req.params.id)
    const a = await need(who.id, c.module_id, 1)
    if (a.rank < 3) {
      if (c.by_id !== who.id) refuse(403, 'Only the person who wrote a comment, or a maintainer, can delete it.')
      if (await row('SELECT 1 FROM comment WHERE thread_id = $1 AND by_id <> $2', [c.id, who.id])) refuse(403, 'Others have replied. Resolve the conversation instead, or ask a maintainer to delete it.')
    }
    await rows('DELETE FROM comment WHERE id = $1', [c.id])
    void commented(c.module_id)
    return {}
  })
}
