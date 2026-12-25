import type { FastifyInstance } from 'fastify'
import { newId, type Binned } from '../shared/model.ts'
import { access, need, treeOf } from './access.ts'
import type { Who } from './auth.ts'
import { row, rows, tx } from './db.ts'
import { tasked } from './docs.ts'
import { body, refuse } from './http.ts'

/**
 * Tidying the record of plans and sprints. Whoever may delete a module may also take things out of
 * its record: a finished sprint, everything about a task that is over, or single lines. Tasks,
 * plans and drawings stay as they are, and until someone empties the trash it can all come back.
 */

const over = (id: string) => `EXISTS (SELECT 1 FROM binned x WHERE x.sprint_id = ${id})`
/** For sprints `s`: still in the record. */
export const KEPT_SPRINT = `NOT ${over('s.id')}`
/** For lines `l` of tasks `t`. */
export const KEPT_LINE = `NOT EXISTS (SELECT 1 FROM binned x WHERE x.log_id = l.id)
  AND NOT EXISTS (SELECT 1 FROM binned x JOIN bin b ON b.id = x.bin_id WHERE x.task_id IN (t.id, t.parent_id) AND l.at <= b.at)
  AND NOT (t.past AND ${over('t.sprint_id')})`
/** For tasks `t`. One that is still going shows up again with whatever happens to it next. */
export const KEPT_TASK = `NOT (t.past AND ${over('t.sprint_id')})
  AND NOT EXISTS (SELECT 1 FROM binned x JOIN bin b ON b.id = x.bin_id WHERE x.task_id IN (t.id, t.parent_id) AND NOT EXISTS (SELECT 1 FROM task_log n WHERE n.task_id = t.id AND n.at > b.at))`

const MOST = 2000
const ids = (v: unknown): string[] => (Array.isArray(v) ? [...new Set(v.map(String))].slice(0, MOST) : [])
const count = (n: number, one: string, many: string) => (n === 1 ? one : `${n} ${many}`)

const find = async (who: Who, id: string) => {
  const b = await row<{ id: string; module_id: string }>('SELECT id, module_id FROM bin WHERE id = $1 AND purged_at IS NULL', [id])
  if (!b || !(await access(who.id, b.module_id)).canDelete) return refuse(404, 'That isn’t in the trash any more, or not yours to decide about.')
  return b
}

export function binRoutes(app: FastifyInstance) {
  app.get('/api/record/trash', async (req): Promise<Binned[]> => {
    if (req.who.guest) return []
    const mine = [...(await treeOf(req.who.id)).filter((m) => m.canDelete).map((m) => m.id), `home_${req.who.id}`]
    const list = await rows(
      `SELECT b.id, b.name, b.by_name AS by, b.at, m.title, m.color, m.kind = 'home' AS home FROM bin b JOIN module m ON m.id = b.module_id
       WHERE b.module_id = ANY($1) AND b.purged_at IS NULL ORDER BY b.at DESC`, [mine])
    return list.map(({ title, home, ...b }) => ({ ...b, module: home ? null : title, at: +b.at }))
  })

  /** Take sprints, tasks that are over, or single lines out of the record. */
  app.post<{ Body: any }>('/api/record/trash', async (req) => {
    const { who } = req
    if (who.guest) refuse(403, 'Guests can’t change the record.')
    const b = body(req)
    const sprints = await rows<{ id: string; module: string; name: string; ended_at: Date | null }>(
      `SELECT s.id, p.module_id AS module, s.name || ' of ' || p.name AS name, s.ended_at FROM sprint s JOIN plan p ON p.id = s.plan_id WHERE s.id = ANY($1) AND ${KEPT_SPRINT}`, [ids(b.sprints)])
    if (sprints.some((s) => !s.ended_at)) refuse(400, 'A sprint has to be finished before it can be deleted.')
    const tasks = await rows<{ id: string; module: string; name: string; over: boolean }>(
      `SELECT t.id, t.module_id AS module, COALESCE(NULLIF(t.title, ''), p.title, 'A task') AS name, t.past OR t.gone_at IS NOT NULL OR t.state = 'done' AS over
       FROM task t LEFT JOIN task p ON p.id = t.parent_id WHERE t.id = ANY($1) AND ${KEPT_TASK}`, [ids(b.tasks)])
    if (tasks.some((t) => !t.over)) refuse(400, 'Something that still has to be done stays in the record.')
    const lines = await rows<{ id: string; module: string }>(
      `SELECT l.id, t.module_id AS module FROM task_log l JOIN task t ON t.id = l.task_id WHERE l.id::text = ANY($1) AND ${KEPT_LINE}`, [ids(b.lines)])
    const modules = [...new Set([...sprints, ...tasks, ...lines].map((x) => x.module))]
    if (!modules.length) refuse(404, 'That isn’t in the record any more.')
    for (const m of modules) await need(who.id, m, 1, 'canDelete')
    const made = await tx(async (c) => {
      const out: string[] = []
      for (const m of modules) {
        const [s, t, l] = [sprints, tasks, lines].map((list) => (list as { id: string; module: string; name?: string }[]).filter((x) => x.module === m))
        const names = [
          s.length && (s.length === 1 ? s[0].name! : `${s.length} sprints`),
          t.length && count(t.length, `“${t[0].name}”`, 'entries'),
          l.length && count(l.length, 'one line', 'lines'),
        ].filter(Boolean).join(', ')
        const id = newId()
        await rows('INSERT INTO bin(id, module_id, name, by_name) VALUES ($1, $2, $3, $4)', [id, m, names.slice(0, 300), who.name], c)
        await rows('INSERT INTO binned(bin_id, sprint_id) SELECT $1, unnest($2::text[])', [id, s.map((x) => x.id)], c)
        await rows('INSERT INTO binned(bin_id, task_id) SELECT $1, unnest($2::text[])', [id, t.map((x) => x.id)], c)
        await rows('INSERT INTO binned(bin_id, log_id) SELECT $1, unnest($2::bigint[])', [id, l.map((x) => x.id)], c)
        out.push(id)
      }
      return out
    })
    for (const m of modules) void tasked(m)
    return { ids: made }
  })

  app.post<{ Params: { id: string } }>('/api/record/trash/:id/restore', async (req) => {
    const b = await find(req.who, req.params.id)
    await rows('DELETE FROM bin WHERE id = $1', [b.id])
    void tasked(b.module_id)
    return {}
  })

  app.delete<{ Params: { id: string } }>('/api/record/trash/:id', async (req) => {
    const b = await find(req.who, req.params.id)
    await tx(async (c) => {
      const gone = '(SELECT sprint_id FROM binned WHERE bin_id = $1 AND sprint_id IS NOT NULL)'
      const over = '(SELECT task_id FROM binned WHERE bin_id = $1 AND task_id IS NOT NULL)'
      await rows('DELETE FROM task_log WHERE id IN (SELECT log_id FROM binned WHERE bin_id = $1)', [b.id], c)
      await rows(`DELETE FROM task_log l USING task t, bin b WHERE b.id = $1 AND l.task_id = t.id AND (t.id IN ${over} OR t.parent_id IN ${over}) AND l.at <= b.at`, [b.id], c)
      // Only what a finished sprint kept for the record is a row of its own. Anything else is still somebody's task, or may be again.
      await rows(`DELETE FROM task WHERE past AND (sprint_id IN ${gone} OR id IN ${over})`, [b.id], c)
      await rows(`DELETE FROM sprint WHERE id IN ${gone}`, [b.id], c)
      if ((await rows('SELECT 1 FROM binned WHERE bin_id = $1 LIMIT 1', [b.id], c)).length) await rows('UPDATE bin SET purged_at = now() WHERE id = $1', [b.id], c)
      else await rows('DELETE FROM bin WHERE id = $1', [b.id], c)
    })
    return {}
  })
}
