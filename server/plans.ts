import type { FastifyInstance } from 'fastify'
import { cellsAt, daysBetween, isDay, newId, plusDays, type Day, type Plan, type PlanRecord, type Sprint } from '../shared/model.ts'
import { KEPT_LINE, KEPT_SPRINT, KEPT_TASK } from './bins.ts'
import { access, need, treeOf } from './access.ts'
import type { Who } from './auth.ts'
import { row, rows, tx } from './db.ts'
import { edit, notify, readModule, tasked } from './docs.ts'
import { workOf } from './gitlab.ts'
import { body, refuse, text } from './http.ts'
import { COLS, ENTRY, kept, linesFor, member, past, reaching, sayDay, setPlan, type Row } from './tasks.ts'

/**
 * Plans and sprints.
 *
 *  - A plan is a name for a group of tasks, in its own module and what is nested in it.
 *  - Carrying a plan out from one day to another is a sprint. While it runs, whatever is in
 *    the plan is in the sprint.
 *  - When a sprint ends, its tasks stop where they are and stay for the record. What wasn't
 *    done can go back into the plan, as new tasks.
 *  - Running a sprint again copies its tasks with nothing done yet, moved to the new dates.
 *    So a drawing can be planned and carried out over and over.
 */
type Info = { id: string; module_id: string; name: string; by_id: string }
type Run = { id: string; plan_id: string; n: number; name: string; from_day: Day; to_day: Day; ended_at: Date | null; done: number | null; total: number | null }
const RUN = 's.id, s.plan_id, s.n, s.name, s.from_day::text, s.to_day::text, s.ended_at, s.done, s.total'

const find = async (who: Who, id: unknown, rank: 1 | 2 = 2): Promise<Info> => {
  const p = (await row<Info>('SELECT id, module_id, name, by_id FROM plan WHERE id = $1 AND gone_at IS NULL', [String(id)])) ?? refuse(404, 'That plan is gone, or it isn’t shared with you.')
  await need(who.id, p.module_id, rank)
  return p
}
const findRun = async (id: unknown) => (await row<Run>(`SELECT ${RUN} FROM sprint s WHERE s.id = $1 AND ${KEPT_SPRINT}`, [String(id)])) ?? refuse(404, 'That sprint is gone.')
const running = (plan: string) => row<Run>(`SELECT ${RUN} FROM sprint s WHERE s.plan_id = $1 AND s.ended_at IS NULL`, [plan])
const toSprint = (s: Run): Sprint => ({ id: s.id, n: s.n, name: s.name, from: s.from_day, to: s.to_day, ended: s.ended_at && +s.ended_at, done: s.done, all: s.total })
const days = (b: any): [Day, Day] => {
  if (!isDay(b.from) || !isDay(b.to) || b.to < b.from) return refuse(400, 'A sprint needs a first and a last day.')
  if (daysBetween(b.from, b.to) > 730) return refuse(400, 'A sprint can last two years at most.')
  return [b.from, b.to]
}

/** Everyone who looks at any of these modules finds out. */
const news = (p: Info, tasks: { module_id: string }[] = []) => { for (const m of new Set([p.module_id, ...tasks.map((t) => t.module_id)])) void tasked(m) }

/** New tasks like these, for the plan they came from: as they are, or `again` from the start and as many days later. */
async function renew(list: Row[], sprint: string | null, by: { id: string; name: string }, again: { shift: number } | null) {
  const ids = new Map(list.map((t) => [t.id, newId()]))
  const who = (t: Row) => (t.lost ? null : t.who_id)
  const due = (t: Row) => (again && t.due_first ? plusDays(t.due_first, again.shift) : null)
  await tx(async (c) => {
    // Steps need the task they are part of to be there first.
    for (const t of [...list].sort((a, b) => +!!a.parent_id - +!!b.parent_id)) {
      await rows(`INSERT INTO task(id, n, module_id, object_id, row_id, parent_id, sort, title, named, state, who_id, given_by, due, due_first, by_id, done_at, plan_id, sprint_id)
        SELECT $2, CASE WHEN $4 THEN nextval('task_n') ELSE n END, module_id, object_id, row_id, $3, sort, title, named, CASE WHEN $4 THEN 'todo' ELSE state END, $5, $6, $7, $7, $8, CASE WHEN $4 THEN NULL ELSE done_at END, plan_id, $9 FROM task WHERE id = $1`,
      [t.id, ids.get(t.id), t.parent_id && ids.get(t.parent_id), !!again, who(t), t.given_by && by.id, due(t), by.id, sprint], c)
    }
    const [was, now] = [[...ids.keys()], [...ids.values()]]
    const swap = 'unnest($1::text[], $2::text[])'
    await rows(`INSERT INTO task_wait SELECT a.now, b.now FROM task_wait w JOIN ${swap} AS a(was, now) ON a.was = w.task_id JOIN ${swap} AS b(was, now) ON b.was = w.on_id`, [was, now], c)
    await rows(`INSERT INTO task_link SELECT LEAST(a.now, b.now), GREATEST(a.now, b.now) FROM task_link k JOIN ${swap} AS a(was, now) ON a.was = k.a JOIN ${swap} AS b(was, now) ON b.was = k.b`, [was, now], c)
    await rows(`INSERT INTO task_follow SELECT x.now, f.user_id FROM task_follow f JOIN ${swap} AS x(was, now) ON x.was = f.task_id`, [was, now], c)
    if (!again) {
      // It is the same work with the same number, so what GitLab has on it goes along.
      await rows(`INSERT INTO git_work(task_id, link_id, branch, iid, title, url, target, state, tip, worked, pipeline, pipeline_id, pipeline_url, told, author, reviews, noted, at, merged_at)
        SELECT x.now, w.link_id, w.branch, w.iid, w.title, w.url, w.target, w.state, w.tip, w.worked, w.pipeline, w.pipeline_id, w.pipeline_url, w.told, w.author, w.reviews, w.noted, w.at, w.merged_at FROM git_work w JOIN ${swap} AS x(was, now) ON x.was = w.task_id`, [was, now], c)
      // Tasks elsewhere that were tied to one of these are tied to what replaces it.
      await rows(`UPDATE task_wait w SET on_id = x.now FROM ${swap} AS x(was, now), task t WHERE w.on_id = x.was AND t.id = w.task_id AND NOT t.past`, [was, now], c)
      await rows(`INSERT INTO task_wait SELECT x.now, w.on_id FROM task_wait w JOIN ${swap} AS x(was, now) ON x.was = w.task_id JOIN task o ON o.id = w.on_id AND NOT o.past ON CONFLICT DO NOTHING`, [was, now], c)
      await rows(`INSERT INTO task_link SELECT LEAST(x.now, o.id), GREATEST(x.now, o.id) FROM task_link k JOIN ${swap} AS x(was, now) ON x.was IN (k.a, k.b) JOIN task o ON o.id = CASE WHEN k.a = x.was THEN k.b ELSE k.a END AND NOT o.past ON CONFLICT DO NOTHING`, [was, now], c)
      await rows(`INSERT INTO task_mine SELECT x.now, m.user_id, m.place, m.fresh FROM task_mine m JOIN ${swap} AS x(was, now) ON x.was = m.task_id`, [was, now], c)
    }
  })
  for (const t of list) {
    const id = ids.get(t.id)!
    await past(id, by, 'made')
    if (who(t)) await past(id, by, 'who', null, await row('SELECT id, name FROM "user" WHERE id = $1', [who(t)]))
    if (due(t)) await past(id, by, 'due', null, due(t))
  }
}

/** Tell everyone who has something in it, in one message each. */
async function tellPeople(p: Info, by: { id: string }, tasks: { who_id: string | null; module_id: string }[], words: (n: number, open: boolean) => string) {
  const has = new Map<string, number>()
  for (const t of tasks) if (t.who_id && t.who_id !== by.id) has.set(t.who_id, (has.get(t.who_id) ?? 0) + 1)
  const open = new Set(await reaching([...has.keys()], p.module_id))
  // Someone who only sees a part of the tree isn't told what the plan is called.
  for (const [id, n] of has) await notify([id], words(n, open.has(id)), open.has(id) ? p.module_id : null, '/t/queue')
}

/** The tasks of a sprint stop where they are. */
async function finish(p: Info, s: Run, by: { id: string; name: string }, keep: boolean) {
  const all = await rows<Row>(`SELECT ${COLS} FROM task t WHERE t.plan_id = $1 AND t.sprint_id = $2 AND NOT t.past ORDER BY t.sort, t.at`, [p.id, s.id])
  const here = all.filter((t) => !t.gone_at)
  const wholes = here.filter((t) => !t.parent_id)
  const left = new Set(wholes.filter((t) => t.state !== 'done').map((t) => t.id))
  const done = wholes.length - left.size
  await tx(async (c) => {
    const r = await rows('UPDATE sprint SET ended_at = now(), done = $2, total = $3 WHERE id = $1 AND ended_at IS NULL RETURNING id', [s.id, done, wholes.length], c)
    if (!r.length) refuse(400, 'That sprint is over already.')
    await rows('UPDATE task SET past = true WHERE id = ANY($1)', [all.map((t) => t.id)], c)
  })
  if (keep) await renew(here.filter((t) => left.has(t.parent_id ?? t.id)), null, by, null)
  news(p, all)
  await tellPeople(p, by, wholes, (_, open) => `${by.name} finished ${open ? `“${p.name}”, ${s.name}` : 'a sprint you were in'}: ${done} of ${wholes.length} done.`)
}

/** Everything a sprint had, from the start again. */
async function repeat(p: Info, from: Run, to: Run, by: { id: string; name: string }) {
  const all = await rows<Row>(`SELECT ${COLS} FROM task t WHERE t.sprint_id = $1 AND t.past AND t.gone_at IS NULL ORDER BY t.sort, t.at`, [from.id])
  const key = (t: Row) => `${t.module_id} ${t.object_id ?? ''} ${t.row_id ?? ''}`
  const now = new Set((await rows<Row>(`SELECT ${COLS} FROM task t WHERE t.plan_id = $1 AND NOT t.past`, [p.id])).filter((t) => t.object_id || !t.parent_id).map(key))
  // What is no longer on the canvas doesn't come back.
  const there = new Set<string>()
  for (const m of new Set(all.map((t) => t.module_id))) {
    const objects = (await readModule(m)).objects
    there.add(`${m}  `)
    for (const o of objects) { there.add(`${m} ${o.id} `); if (o.type === 'list') for (const k of Object.keys(o)) if (k.startsWith('r:') && cellsAt(o, k.slice(2))) there.add(`${m} ${o.id} ${k.slice(2)}`) }
  }
  const wholes = new Set(all.filter((t) => !t.parent_id && there.has(key(t)) && !now.has(key(t))).map((t) => t.id))
  const list = all.filter((t) => wholes.has(t.parent_id ?? t.id) && (!t.parent_id || !t.object_id || (there.has(key(t)) && !now.has(key(t)))))
  // Checklists start with nothing ticked.
  for (const m of new Set(list.map((t) => t.module_id))) {
    const items = list.filter((t) => t.module_id === m && t.row_id)
    if (items.length) await edit(m, null, (objects) => {
      for (const t of items) { const o = objects.get(t.object_id!); const r = o?.get(`r:${t.row_id}`); if (Array.isArray(r) && r[2]) o!.set(`r:${t.row_id}`, [r[0], r[1], false]) }
    })
  }
  await renew(list, to.id, by, { shift: daysBetween(from.from_day, to.from_day) })
  for (const m of new Set(list.map((t) => t.module_id))) await kept(m, () => readModule(m), by)
}

/** A module and what is nested in it, as far as this person can change it. */
async function workable(who: Who, module: string): Promise<string[]> {
  const tree = await treeOf(who.id)
  const inside = new Set([module])
  for (const p of inside) for (const m of tree) if (m.parentId === p) inside.add(m.id)
  return [module, ...tree.filter((m) => m.id !== module && inside.has(m.id) && m.rank >= 2).map((m) => m.id)]
}

/** Clicking twice shouldn't start or finish twice. */
const busy = new Set<string>()
async function once<T>(plan: string, fn: () => Promise<T>): Promise<T> {
  if (busy.has(plan)) refuse(409, 'Someone is starting or finishing a sprint of this plan right now.')
  busy.add(plan)
  try { return await fn() } finally { busy.delete(plan) }
}

export function planRoutes(app: FastifyInstance) {
  app.get('/api/plans', async (req): Promise<Plan[]> => {
    const modules = [...(await treeOf(req.who.id)).map((m) => m.id), ...(req.who.guest ? [] : [`home_${req.who.id}`])]
    const plans = await rows<Info>('SELECT id, module_id, name, by_id FROM plan WHERE module_id = ANY($1) AND gone_at IS NULL ORDER BY lower(name), at', [modules])
    const runs = await rows<Run>(`SELECT ${RUN} FROM sprint s WHERE s.plan_id = ANY($1) AND ${KEPT_SPRINT} ORDER BY s.n DESC`, [plans.map((p) => p.id)])
    return plans.map((p) => ({ id: p.id, module: p.module_id, name: p.name, by: p.by_id, sprints: runs.filter((s) => s.plan_id === p.id).map(toSprint) }))
  })

  app.post<{ Body: any }>('/api/plans', async (req) => {
    const who = member(req)
    const b = body(req)
    const module = String(b.module)
    await need(who.id, module, 2)
    if ((await row('SELECT count(*)::int AS n FROM plan WHERE module_id = $1 AND gone_at IS NULL', [module])).n >= 200) refuse(400, 'That’s a lot of plans for one module. Delete one first.')
    const id = newId()
    await rows('INSERT INTO plan(id, module_id, name, by_id) VALUES ($1, $2, $3, $4)', [id, module, text(b.name, 80, 'The name'), who.id])
    // `loose` starts it with every task in the module, and nested in it, that is in no plan yet.
    const loose = b.loose !== true ? [] : await rows<Row>(
      `SELECT ${COLS} FROM task t WHERE t.module_id = ANY($1) AND t.parent_id IS NULL AND NOT t.past AND t.gone_at IS NULL AND NOT EXISTS (SELECT 1 FROM plan p WHERE p.id = t.plan_id AND p.gone_at IS NULL) ORDER BY t.at LIMIT 5000`, [await workable(who, module)])
    for (const t of loose) await setPlan(t, id, who).catch(() => {}) // the same thing twice, once from a plan that is gone
    news({ id, module_id: module, name: '', by_id: who.id }, loose)
    return { id }
  })
  app.patch<{ Params: { id: string }; Body: any }>('/api/plans/:id', async (req) => {
    const p = await find(member(req), req.params.id)
    await rows('UPDATE plan SET name = $2 WHERE id = $1', [p.id, text(body(req).name, 80, 'The name')])
    void tasked(p.module_id)
    return {}
  })
  /** Its tasks stay, outside of any plan. What its sprints had stays in the record. */
  app.delete<{ Params: { id: string } }>('/api/plans/:id', async (req) => {
    const who = member(req)
    const p = await find(who, req.params.id)
    if (p.by_id !== who.id && (await access(who.id, p.module_id)).rank < 3) refuse(403, 'Only whoever made this plan, or a maintainer, can delete it.')
    if (await running(p.id)) refuse(400, 'A sprint of this plan is running. Finish it first.')
    await rows('UPDATE plan SET gone_at = now() WHERE id = $1', [p.id])
    news(p, await rows('SELECT DISTINCT module_id FROM task WHERE plan_id = $1 AND NOT past', [p.id]))
    return {}
  })

  /** Start a sprint with what is in the plan, and with `again` everything an earlier sprint had. */
  app.post<{ Params: { id: string }; Body: any }>('/api/plans/:id/sprints', async (req) => {
    const who = member(req)
    const p = await find(who, req.params.id)
    const b = body(req)
    const [from, to] = days(b)
    return once(p.id, async () => {
      if (await running(p.id)) refuse(400, 'A sprint of this plan is running already. Finish it first.')
      const again = b.again ? await findRun(b.again) : null
      if (again && again.plan_id !== p.id) refuse(400, 'That sprint belongs to another plan.')
      const { n } = await row('SELECT COALESCE(max(n), 0) + 1 AS n FROM sprint WHERE plan_id = $1', [p.id])
      const id = newId()
      const name = typeof b.name === 'string' && b.name.trim() ? b.name.trim().slice(0, 80) : `Sprint ${n}`
      await rows('INSERT INTO sprint(id, plan_id, n, name, from_day, to_day, by_id) VALUES ($1, $2, $3, $4, $5, $6, $7)', [id, p.id, n, name, from, to, who.id])
      await rows('UPDATE task SET sprint_id = $2 WHERE plan_id = $1 AND NOT past', [p.id, id])
      if (again) await repeat(p, again, (await findRun(id)), who)
      const tasks = await rows<Row>(`SELECT ${COLS} FROM task t WHERE t.sprint_id = $1 AND t.gone_at IS NULL AND t.state <> 'done'`, [id])
      news(p, tasks)
      await tellPeople(p, who, tasks, (k, open) => `${who.name} started ${open ? `“${p.name}”, ${name}` : 'a sprint'}, ${sayDay(from)} to ${sayDay(to)}. You have ${k === 1 ? 'one task' : `${k} tasks`} in it.`)
      return { id }
    })
  })
  app.patch<{ Params: { id: string }; Body: any }>('/api/sprints/:id', async (req) => {
    const s = await findRun(req.params.id)
    const p = await find(member(req), s.plan_id)
    const b = body(req)
    if (s.ended_at && (b.from !== undefined || b.to !== undefined)) refuse(400, 'That sprint is over. Its dates stay as they were.')
    const [from, to] = days({ from: b.from ?? s.from_day, to: b.to ?? s.to_day })
    await rows('UPDATE sprint SET name = $2, from_day = $3, to_day = $4 WHERE id = $1', [s.id, b.name === undefined ? s.name : text(b.name, 80, 'The name'), from, to])
    void tasked(p.module_id)
    return {}
  })
  app.post<{ Params: { id: string }; Body: any }>('/api/sprints/:id/finish', async (req) => {
    const who = member(req)
    const s = await findRun(req.params.id)
    const p = await find(who, s.plan_id)
    await once(p.id, () => finish(p, s, who, body(req).keep !== false))
    return {}
  })

  /** What a sprint had in it and how it went. */
  app.get<{ Params: { id: string } }>('/api/sprints/:id', async (req): Promise<PlanRecord> => {
    const s = await findRun(req.params.id)
    await find(req.who, s.plan_id, 1)
    const modules = [...(await treeOf(req.who.id)).map((m) => m.id), ...(req.who.guest ? [] : [`home_${req.who.id}`])]
    const tasks = await rows<Row & { whole: string | null; who: string | null; done_at: Date | null }>(
      `SELECT ${COLS}, p.title AS whole, u.name AS who, t.done_at FROM task t LEFT JOIN task p ON p.id = t.parent_id LEFT JOIN "user" u ON u.id = t.who_id
       WHERE t.sprint_id = $1 AND t.module_id = ANY($2) AND (t.parent_id IS NULL OR t.who_id IS NOT NULL OR t.due IS NOT NULL) AND ${KEPT_TASK} ORDER BY t.at, t.id`, [s.id, modules])
    const git = req.who.guest ? null : await workOf(req.who.id, tasks)
    const log = await rows(`SELECT ${ENTRY}, t.id AS task, COALESCE(NULLIF(t.title, ''), p.title) AS title, t.module_id AS module FROM task_log l JOIN task t ON t.id = l.task_id LEFT JOIN task p ON p.id = t.parent_id
      WHERE t.sprint_id = $1 AND t.module_id = ANY($2) AND ${KEPT_LINE} ORDER BY l.id DESC LIMIT 500`, [s.id, modules])
    return {
      tasks: tasks.map((t) => {
        const who = t.who_id ? { id: t.who_id, name: t.who! } : null
        return { id: t.id, module: t.module_id, title: t.title || t.whole || '', due: t.due_first, who, merged: git?.get(t.id)?.filter((w) => w.state === 'merged') ?? [], now: { state: t.state, due: t.due, who, doneAt: t.done_at && +t.done_at, gone: !!t.gone_at }, over: t.past || !!t.gone_at || t.state === 'done' }
      }),
      log: linesFor(req.who, log),
    }
  })
}
