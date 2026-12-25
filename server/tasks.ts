import type { FastifyInstance, FastifyRequest } from 'fastify'
import {
  cellsAt, isDay, newId, NO_FILTER, plusDays, daysBetween, STATES, ownTitle,
  type Day, type GitWork, type Obj, type PlanRecord, type Task, type TaskEntry, type TaskFilter, type TaskPast, type TaskState, type TaskView,
} from '../shared/model.ts'
import { freshName } from '../shared/names.ts'
import { KEPT_LINE, KEPT_TASK } from './bins.ts'
import { access, isGuest, need, treeOf } from './access.ts'
import type { Who } from './auth.ts'
import { row, rows } from './db.ts'
import { edit, notify, readModule, tasked, watch, type Content } from './docs.ts'
import { body, refuse, text } from './http.ts'
import { workOf } from './gitlab.ts'
import { base } from './invites.ts'
import { dayMail, MAIL, send } from './mail.ts'
import { metrics } from './metrics.ts'
import { colorOf } from './names.ts'

/**
 * Tasks: things on a canvas that somebody has to finish.
 *
 *  - Whoever can open a module sees its tasks. Contributors and up make them, change
 *    them and give them to anyone who can contribute there too. Guests only look.
 *  - One person has a task. When several should do it, it is split: each gets a step.
 *  - A checklist that is a task has its items as steps, and ticking an item on the
 *    canvas and finishing the step are the same thing. `kept` holds the two together.
 *  - Everything that happens is written to `task_log`, and never changed. A task that is
 *    dropped or deleted leaves the lists, not the record. Only tidying up takes things out of
 *    that, see `bins.ts`.
 *  - How someone arranges their own queue stays between them and Rift.
 */
export type Row = {
  id: string; n: number; module_id: string; object_id: string | null; row_id: string | null; parent_id: string | null
  title: string; named: boolean; state: TaskState; who_id: string | null; given_by: string | null; lost: boolean
  due: Day | null; due_first: Day | null; by_id: string; gone_at: Date | null; dropped: boolean; plan_id: string | null; sprint_id: string | null; past: boolean
}
/** Someone who does something, or null for Rift itself. */
export type By = { id: string; name: string } | null

export const COLS = 't.id, t.n, t.module_id, t.object_id, t.row_id, t.parent_id, t.title, t.named, t.state, t.who_id, t.given_by, t.lost, t.due::text, t.due_first::text, t.by_id, t.gone_at, t.dropped, t.plan_id, t.sprint_id, t.past'
const find = async (id: unknown): Promise<Row> =>
  (await row<Row>(`SELECT ${COLS} FROM task t WHERE t.id = $1 AND t.gone_at IS NULL AND NOT t.past`, [String(id)])) ?? refuse(404, 'That task is gone, or it isn’t shared with you.')
/** A task someone may work on. */
const mine = async (who: Who, id: unknown): Promise<Row> => {
  const t = await find(id)
  await need(who.id, t.module_id, 2)
  return t
}
export const member = (req: FastifyRequest<any>) => (req.who.guest ? refuse(403, 'Guests can see tasks, but not change them.') : req.who)
const linkTo = (id: string) => `/t/${id}`
type Named = { id: string; name: string } | null | undefined
/** Write a line in the record. */
export const past = (id: string, by: By, what: TaskEntry['what'], was: string | null | Named = null, now: string | null | Named = null, note: string | null = null) => {
  const [a, b] = [was, now].map((v) => (v && typeof v === 'object' ? [v.id, v.name] : [v ?? null, null]))
  return rows('INSERT INTO task_log(task_id, by_id, by_name, what, was, was_name, now, now_name, note) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)', [id, by?.id ?? null, by?.name ?? null, what, ...a, ...b, note])
}
/** For reading: people by name, the rest as it is. */
/** Lines of the record as someone may read them. What a branch or merge request is called is not for guests. */
export const linesFor = (who: { guest: boolean }, log: any[]): any[] => log.filter((l) => !who.guest || !['branch', 'pushed', 'merged'].includes(l.what)).map(({ by_id, ...l }) => ({ ...l, by: who.guest && by_id === 'gitlab' ? null : l.by, at: +l.at }))
export const ENTRY = 'l.id, l.at, l.by_id, l.by_name AS by, l.what, COALESCE(l.was_name, l.was) AS was, COALESCE(l.now_name, l.now) AS now, l.note'
/** A part of a split task goes by the name of the whole. */
export const titleOf = async (t: Row) => t.title || (await row('SELECT title FROM task WHERE id = $1', [t.parent_id]))?.title || 'a task'
const personOf = (id: string | null) => row<{ id: string; name: string }>('SELECT id, name FROM "user" WHERE id = $1 AND banned IS NOT TRUE', [id])
/** Those of `ids` who can still open a module. */
export async function reaching(ids: (string | null)[], module: string, rank = 1) {
  const out: string[] = []
  for (const id of new Set(ids)) {
    if (!id || isGuest(id)) continue
    const a = await access(id, module)
    if (a.rank >= rank && !a.trashed) out.push(id)
  }
  return out
}
/** Tell the person who has it and everyone following, except whoever did it. */
async function tellAll(t: Row, by: By, words: string) {
  const ids = (await rows('SELECT user_id FROM task_follow WHERE task_id = $1', [t.id])).map((r) => r.user_id as string)
  await notify((await reaching([t.who_id, ...ids], t.module_id)).filter((id) => id !== by?.id), words, t.module_id, linkTo(t.id))
}
export const sayDay = (d: Day) => new Date(d).toLocaleDateString('en-GB', { timeZone: 'UTC', weekday: 'short', day: 'numeric', month: 'short' })

// ── Changing things ──────────────────────────────────────────────────────────

export async function setState(t: Row, state: TaskState, by: By, ticked = false) {
  if (t.state === state) return
  await rows(`UPDATE task SET state = $2, done_at = CASE WHEN $2 = 'done' THEN now() END WHERE id = $1`, [t.id, state])
  await past(t.id, by, 'state', t.state, state)
  // Ticking it off, where it is an item of a checklist.
  if (t.row_id && !ticked && (state === 'done') !== (t.state === 'done')) {
    await edit(t.module_id, null, (objects) => {
      const o = objects.get(t.object_id!)
      const r = o?.get(`r:${t.row_id}`)
      if (Array.isArray(r)) o!.set(`r:${t.row_id}`, [r[0], r[1], state === 'done'])
    })
  }
  const title = await titleOf(t)
  if (t.parent_id) {
    const p = await find(t.parent_id).catch(() => null)
    if (p && p.state === 'todo' && state !== 'todo') {
      await rows(`UPDATE task SET state = 'doing' WHERE id = $1`, [p.id])
      await past(p.id, by, 'state', 'todo', 'doing')
    }
    const left = p && p.state !== 'done' && state === 'done' && (await row(`SELECT count(*)::int AS n FROM task WHERE parent_id = $1 AND gone_at IS NULL AND state <> 'done'`, [p.id])).n
    if (left === 0) await tellAll(p!, by, `Every step of “${p!.title}” is done. Is it finished?`)
  }
  if (state !== 'done') return
  if (by) await tellAll(t, by, by.id === 'gitlab' ? `“${title}” was merged in GitLab, so it is done.` : `${by.name} finished “${title}”.`)
  // Whoever was only waiting for this can start.
  for (const n of await rows<Row>(
    `SELECT ${COLS} FROM task t JOIN task_wait w ON w.task_id = t.id WHERE w.on_id = $1 AND t.state <> 'done' AND t.gone_at IS NULL AND NOT t.past
       AND NOT EXISTS (SELECT 1 FROM task_wait x JOIN task o ON o.id = x.on_id WHERE x.task_id = t.id AND o.state <> 'done' AND o.gone_at IS NULL AND NOT o.past)`, [t.id])) {
    void tasked(n.module_id)
    const to = (await reaching([n.who_id], n.module_id)).filter((id) => id !== by?.id)
    // They hear what is done only if they could look it up themselves.
    const open = to.length > 0 && (await reaching(to, t.module_id)).length > 0
    await notify(to, `Your turn: ${open ? `“${title}” is done, so “${await titleOf(n)}” can start` : `everything before “${await titleOf(n)}” is done`}.`, n.module_id, linkTo(n.id))
  }
}

/** Reminders that would repeat what someone is being told right now are marked as sent. */
async function heard(id: string, due: Day | null, userId: string | null) {
  const soon = due && userId && due <= plusDays(clock(await zoneOf(userId)).day, 1)
  await rows('UPDATE task SET told = $2 WHERE id = $1', [id, soon ? `soon:${due}` : null])
}

async function give(t: Row, to: string | null, by: { id: string; name: string }, note: string | null = null, back = false) {
  if (t.who_id === to) return
  const next = to ? (await personOf(to)) ?? refuse(404, 'That person has no active account.') : null
  if (next && !(await reaching([next.id], t.module_id, 2)).length) refuse(400, `${next.name} can’t change anything in that module. Share it with them as a contributor first.`)
  const was = t.who_id ? await row<{ id: string; name: string }>('SELECT id, name FROM "user" WHERE id = $1', [t.who_id]) : null
  await rows('UPDATE task SET who_id = $2, given_by = $3, lost = false WHERE id = $1', [t.id, to, by.id])
  await rows('DELETE FROM task_mine WHERE task_id = $1', [t.id])
  await past(t.id, by, back ? 'back' : 'who', was, next, note)
  await heard(t.id, t.due, to)
  const title = await titleOf(t)
  const said = note ? `: ${note}` : '.'
  if (next && next.id !== by.id) {
    await rows('INSERT INTO task_mine(task_id, user_id, fresh) VALUES ($1, $2, true)', [t.id, next.id])
    // Whoever hands something out wants to hear when it is done.
    await rows('INSERT INTO task_follow VALUES ($1, $2) ON CONFLICT DO NOTHING', [t.id, by.id])
    await notify([next.id], back ? `${by.name} handed “${title}” back${said}` : `${by.name} gave you “${title}”${t.due ? `, for ${sayDay(t.due)}` : ''}${said}`, t.module_id, linkTo(t.id))
  }
  if (t.who_id && t.who_id !== by.id) {
    await notify(await reaching([t.who_id], t.module_id), next ? `${by.name} moved “${title}” from you to ${next.id === by.id ? 'themselves' : next.name}${said}` : `${by.name} took “${title}” off your list${said}`, t.module_id, linkTo(t.id))
  }
}

async function setDue(t: Row, due: Day | null, by: By) {
  if (t.due === due) return
  await rows('UPDATE task SET due = $2, due_first = COALESCE(due_first, $2) WHERE id = $1', [t.id, due])
  await heard(t.id, due, t.who_id)
  await past(t.id, by, 'due', t.due, due)
}

/** One part for each person, under a task that stays whole. */
async function split(t: Row, ids: string[], by: Who) {
  if (t.parent_id) refuse(400, 'A step belongs to one person. Split the task it is part of instead.')
  const people = [...new Set(ids)].slice(0, 50)
  if (people.length < 2) refuse(400, 'Pick at least two people.')
  const able = await reaching(people, t.module_id, 2)
  if (able.length < people.length) refuse(400, 'Someone you picked can’t change anything in that module. Share it with them as a contributor first.')
  if (t.who_id && people.includes(t.who_id)) {
    await rows('UPDATE task SET who_id = NULL WHERE id = $1', [t.id])
    await past(t.id, by, 'who', await personOf(t.who_id), null)
  }
  await rows('DELETE FROM task_mine WHERE task_id = $1', [t.id])
  await rows('INSERT INTO task_follow VALUES ($1, $2) ON CONFLICT DO NOTHING', [t.id, by.id])
  const have = new Set((await rows('SELECT who_id FROM task WHERE parent_id = $1 AND gone_at IS NULL', [t.id])).map((r) => r.who_id))
  await past(t.id, by, 'split', null, String(people.length))
  for (const p of people) if (!have.has(p)) await give(await step(t, '', by, t.due), p, by)
}

async function step(p: Row, title: string, by: Who, due: Day | null = null): Promise<Row> {
  const id = newId()
  await rows(`INSERT INTO task(id, module_id, parent_id, title, named, by_id, plan_id, sprint_id, sort)
    VALUES ($1, $2, $3, $4, true, $5, $6, $7, (SELECT COALESCE(max(sort), 0) + 1 FROM task WHERE parent_id = $3))`, [id, p.module_id, p.id, title, by.id, p.plan_id, p.sprint_id])
  await past(id, by, 'made')
  await setDue(await find(id), due, by)
  return find(id)
}

const relate = {
  /** The other comes first, this comes first, or they only belong together. */
  first: (t: string, o: string) => rows('INSERT INTO task_wait VALUES ($1, $2) ON CONFLICT DO NOTHING', [t, o]),
  after: (t: string, o: string) => rows('INSERT INTO task_wait VALUES ($2, $1) ON CONFLICT DO NOTHING', [t, o]),
  link: (t: string, o: string) => rows('INSERT INTO task_link VALUES (LEAST($1, $2), GREATEST($1, $2)) ON CONFLICT DO NOTHING', [t, o]),
}
/** Link two tasks, change how they are linked, or with `as` null undo it. They have one link at most. */
async function link(t: Row, id: string, as: unknown, who: Who) {
  if (as !== null && !Object.hasOwn(relate, String(as))) refuse(400, 'There is no such link.')
  const o = await row<Row>(`SELECT ${COLS} FROM task t WHERE t.id = $1`, [id])
  const was = (await row<{ as: keyof typeof relate }>(
    `SELECT 'first' AS as FROM task_wait WHERE task_id = $1 AND on_id = $2 UNION SELECT 'after' FROM task_wait WHERE task_id = $2 AND on_id = $1
     UNION SELECT 'link' FROM task_link WHERE a = LEAST($1, $2) AND b = GREATEST($1, $2)`, [t.id, id]))?.as ?? null
  if (!o || (as !== null && (o.gone_at || o.past))) return refuse(404, 'That task is gone, or it isn’t shared with you.')
  if (as === was) return
  if (as !== null) {
    await need(who.id, o.module_id, 1)
    if (o.id === t.id || o.parent_id === t.id || t.parent_id === o.id) refuse(400, 'A task is already tied to its own steps.')
    // Whoever works on one should be able to see the other, and that is settled where the whole tree is shared.
    if (was === null && (await topOf(t.module_id)) !== (await topOf(o.module_id))) refuse(400, 'Only tasks within the same top module can be linked, so that everyone who sees one can see the other.')
  }
  // Whoever makes the other one follow, or lets it go, changes that one as well.
  if (as === 'after' || was === 'after') await need(who.id, o.module_id, 2)
  await rows('DELETE FROM task_wait WHERE (task_id = $1 AND on_id = $2) OR (task_id = $2 AND on_id = $1)', [t.id, o.id])
  await rows('DELETE FROM task_link WHERE a = LEAST($1, $2) AND b = GREATEST($1, $2)', [t.id, o.id])
  if (as !== null) {
    if (as === 'first' ? await circles(t.id, o.id) : as === 'after' && await circles(o.id, t.id)) {
      if (was) await relate[was](t.id, o.id)
      refuse(400, 'Those two already follow each other through other tasks, so neither could ever start.')
    }
    await relate[as as keyof typeof relate](t.id, o.id)
  }
  const [one, other] = as === 'after' || (as === null && was === 'after') ? [o, t] : [t, o]
  if (as === null) await past(one.id, who, was === 'link' ? 'unlink' : 'unwait', other.id)
  else await past(one.id, who, as === 'link' ? 'link' : 'wait', null, other.id)
  void tasked(o.module_id)
}

/** A module and all it is nested in, from the inside out. */
const upFrom = async (module: string) => (await rows<{ id: string }>(
  'WITH RECURSIVE up AS (SELECT id, parent_id, 0 AS n FROM module WHERE id = $1 UNION ALL SELECT p.id, p.parent_id, n + 1 FROM module p JOIN up ON p.id = up.parent_id WHERE n < 1000) SELECT id FROM up ORDER BY n', [module])).map((r) => r.id)
const topOf = async (module: string) => (await upFrom(module)).at(-1)

/** A plan that a task of `module` can be in, and the sprint that is running. */
async function planFor(who: Who, id: string, module: string): Promise<{ id: string; sprint: string | null }> {
  const p = await row<{ id: string; module_id: string; sprint: string | null }>('SELECT p.id, p.module_id, s.id AS sprint FROM plan p LEFT JOIN sprint s ON s.plan_id = p.id AND s.ended_at IS NULL WHERE p.id = $1 AND p.gone_at IS NULL', [id])
  if (!p) return refuse(404, 'That plan is gone, or it isn’t shared with you.')
  await need(who.id, p.module_id, 2)
  if (!(await upFrom(module)).includes(p.module_id)) refuse(400, 'A plan holds tasks of its own module and of what is nested in it.')
  return p
}
/** Put a task and its steps in another plan, or in none. */
export async function setPlan(t: Row, to: string | null, who: Who) {
  if (t.plan_id === to) return
  if (t.parent_id) refuse(400, 'A step is in the same plan as the task it is part of.')
  const now = t.plan_id && await row<{ module_id: string }>('SELECT module_id FROM plan WHERE id = $1 AND gone_at IS NULL', [t.plan_id])
  if (now) await need(who.id, now.module_id, 2)
  const next = to ? await planFor(who, to, t.module_id) : null
  // What is on the canvas can be in each plan once.
  const twins = await rows<{ id: string; gone_at: Date | null }>(
    `SELECT o.id, o.gone_at FROM task t JOIN task o ON o.id <> t.id AND NOT o.past AND o.module_id = t.module_id AND COALESCE(o.plan_id, '') = $2
       AND CASE WHEN t.object_id IS NULL THEN t.parent_id IS NULL AND o.object_id IS NULL AND o.parent_id IS NULL ELSE o.object_id = t.object_id AND o.row_id IS NOT DISTINCT FROM t.row_id END
     WHERE (t.id = $1 OR t.parent_id = $1) AND NOT t.past`, [t.id, to ?? ''])
  if (twins.some((x) => !x.gone_at)) refuse(400, to ? 'That is in this plan already.' : 'There is a task for that outside of any plan already.')
  await rows('UPDATE task SET past = true WHERE id = ANY($1)', [twins.map((x) => x.id)])
  await rows('UPDATE task SET plan_id = $2, sprint_id = $3 WHERE (id = $1 OR parent_id = $1) AND NOT past', [t.id, to, next?.sprint ?? null])
  await past(t.id, who, 'plan', t.plan_id, to)
}

/** Would `id` end up waiting for itself? */
const circles = (id: string, on: string) => row(
  `WITH RECURSIVE w AS (SELECT $2::text AS id UNION SELECT x.on_id FROM task_wait x JOIN w ON x.task_id = w.id) SELECT 1 FROM w WHERE id = $1`, [id, on])

// ── Keeping in step with the canvas ──────────────────────────────────────────

const queues = new Map<string, Promise<void>>()
/** One at a time for each module, so a save and a click can't make the same step twice. */
function inTurn(module: string, fn: () => Promise<void>) {
  const run = (queues.get(module) ?? Promise.resolve()).catch(() => {}).then(fn)
  queues.set(module, run)
  return run.finally(() => { if (queues.get(module) === run) queues.delete(module) })
}

/** After a drawing changed: titles follow the words, ticks are states, and what was deleted leaves the lists. */
export function kept(module: string, read: () => Content | Promise<Content>, by: By) {
  return inTurn(module, async () => {
    const all = await rows<Row>(`SELECT ${COLS} FROM task t WHERE t.module_id = $1 AND t.object_id IS NOT NULL AND NOT t.past`, [module])
    if (!all.length) return
    const objects = new Map((await read()).objects.map((o) => [o.id, o]))
    let news = false
    const change = async (sql: string, args: unknown[]) => { news = true; await rows(sql, args) }
    const key = (plan: string | null, object: string | null, item: string | null) => `${plan ?? ''} ${object} ${item ?? ''}`
    const known = new Map(all.map((t) => [key(t.plan_id, t.object_id, t.row_id), t]))
    for (const t of all) {
      const o = objects.get(t.object_id!)
      const item = o && t.row_id ? cellsAt(o, t.row_id) : null
      const there = !!o && (!t.row_id || !!item)
      if (!t.dropped && there === !!t.gone_at) {
        await change(`UPDATE task SET gone_at = CASE WHEN $2 THEN NULL ELSE now() END WHERE id = $1`, [t.id, there])
        await past(t.id, by, there ? 'again' : 'gone')
      }
      if (!there || t.dropped) continue
      // Without words of its own it keeps the name it has.
      const title = item ? item.text : ownTitle(o!)
      if (!t.named && title && title !== t.title) await change('UPDATE task SET title = $2 WHERE id = $1', [t.id, title.slice(0, 200)])
      if (item && item.done !== (t.state === 'done')) { news = true; await setState(t, item.done ? 'done' : 'todo', by, true) }
      if (!t.row_id && !t.parent_id && o!.type === 'list') {
        for (const [i, r] of rowsOf(o!).entries()) {
          const s = known.get(key(t.plan_id, o!.id, r.id))
          if (s) {
            // An item that was a task by itself becomes a step, unless it has steps of its own.
            if (!s.parent_id && !(await row('SELECT 1 FROM task WHERE parent_id = $1', [s.id]))) await change('UPDATE task SET parent_id = $2 WHERE id = $1', [s.id, t.id])
            await rows('UPDATE task SET sort = $2 WHERE id = $1 AND sort <> $2', [s.id, i])
          } else if (r.text) {
            const id = newId()
            await change(`INSERT INTO task(id, module_id, object_id, row_id, parent_id, title, state, by_id, sort, plan_id, sprint_id, done_at) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, CASE WHEN $7 = 'done' THEN now() END) ON CONFLICT DO NOTHING`,
              [id, module, o!.id, r.id, t.id, r.text.slice(0, 200), r.done ? 'done' : 'todo', by?.id ?? t.by_id, i, t.plan_id, t.sprint_id])
            await past(id, by, 'made')
            if (r.done) await past(id, by, 'state', 'todo', 'done')
          }
        }
      }
    }
    if (news) void tasked(module)
  })
}
const rowsOf = (o: Obj) => Object.keys(o).filter((k) => k.startsWith('r:'))
  .map((k) => ({ id: k.slice(2), at: o[k as `r:${string}`]![0], ...cellsAt(o, k.slice(2))! })).sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : a.id < b.id ? -1 : 1))
watch.saved = (module, read, by) => kept(module, read, by ?? null)

/** A module that is a task goes by its own title. */
export async function retitle(module: string) {
  if ((await rows('UPDATE task t SET title = m.title FROM module m WHERE m.id = $1 AND t.module_id = m.id AND t.object_id IS NULL AND t.parent_id IS NULL AND NOT t.named AND NOT t.past RETURNING t.id', [module])).length) void tasked(module)
}

/** Wrapping objects in a module takes their tasks along; undoing it brings them back. */
export async function carryTasks(from: string, to: string) {
  if (!(await row('SELECT 1 FROM task WHERE module_id = $1 AND object_id IS NOT NULL', [from]))) return
  const there = (await readModule(to)).objects.map((o) => o.id)
  await moveTasks(from, to, Object.fromEntries(there.map((id) => [id, id])))
}
/** Objects that move to another canvas take their tasks along. `ids` maps each to its id over there. */
export async function moveTasks(from: string, to: string, ids: Record<string, string>) {
  const r = await rows(`UPDATE task t SET module_id = $2, object_id = n.id FROM unnest($3::text[], $4::text[]) AS n(was, id)
    WHERE t.module_id = $1 AND t.object_id = n.was RETURNING t.id`, [from, to, Object.keys(ids), Object.values(ids)])
  if (!r.length) return
  await rows('UPDATE task s SET module_id = $1 FROM task p WHERE s.parent_id = p.id AND p.module_id = $1 AND s.module_id <> $1', [to])
  void tasked(from)
  void tasked(to)
  strays()
}

let straying: NodeJS.Timeout | null = null
/** Whoever can't open a task any more doesn't have it either, until they can again. */
function strays() {
  straying ??= setTimeout(() => { straying = null; void lookForStrays().catch((e) => metrics.error('tasks', e)) }, 400)
  straying.unref()
}
watch.access = strays
export async function lookForStrays() {
  for (const p of await rows<{ who_id: string; module_id: string; off: boolean }>(
    `SELECT DISTINCT t.who_id, t.module_id, COALESCE(u.banned, false) AS off FROM task t JOIN "user" u ON u.id = t.who_id WHERE t.state <> 'done' AND t.gone_at IS NULL AND NOT t.past`)) {
    const a = await access(p.who_id, p.module_id)
    if (a.trashed) continue
    const lost = p.off || a.rank < 2
    const changed = await rows<Row & { name: string }>(`UPDATE task t SET lost = $3 FROM "user" u WHERE u.id = t.who_id AND t.who_id = $1 AND t.module_id = $2 AND t.lost <> $3 AND t.state <> 'done' AND NOT t.past RETURNING ${COLS}, u.name`, [p.who_id, p.module_id, lost])
    if (!changed.length) continue
    void tasked(p.module_id)
    for (const t of changed) await past(t.id, null, lost ? 'lost' : 'found', { id: p.who_id, name: t.name })
    if (lost) for (const t of changed) await notify((await reaching([t.given_by], t.module_id)).filter((id) => id !== t.who_id), `${t.name} can’t work on “${await titleOf(t)}” any more. It needs someone else.`, t.module_id, linkTo(t.id))
  }
}

// ── Reminders ────────────────────────────────────────────────────────────────

const zoneOf = async (userId: string): Promise<string> => (await row('SELECT data FROM prefs WHERE user_id = $1', [userId]))?.data?.zone || 'UTC'
/** What the calendar and the clock on someone's wall say. */
export function clock(zone: string, at = new Date()): { day: Day; hour: number } {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', hourCycle: 'h23' }).formatToParts(at).map((x) => [x.type, x.value]))
  return { day: `${p.year}-${p.month}-${p.day}`, hour: +p.hour }
}
const list = (names: string[]) => names.slice(0, 3).map((n) => `“${n}”`).join(', ') + (names.length > 3 ? ` and ${names.length - 3} more` : '')

/** Once a day for each person, in the morning where they are: what is due tomorrow, and what is late. */
export async function remind(at = new Date()) {
  const people = await rows<{ id: string }>(`SELECT DISTINCT u.id FROM task t JOIN "user" u ON u.id = t.who_id WHERE t.state <> 'done' AND t.due IS NOT NULL AND t.gone_at IS NULL AND NOT t.past AND u.banned IS NOT TRUE`)
  for (const { id } of people) {
    const { day, hour } = clock(await zoneOf(id), at)
    if (hour < 8) continue
    const near = (await visible(id)).filter((t) => t.who?.id === id && t.state !== 'done' && t.due && t.due <= plusDays(day, 1) && t.due !== day)
    const told = new Map((await rows('SELECT id, told FROM task WHERE id = ANY($1)', [near.map((t) => t.id)])).map((r) => [r.id, r.told as string | null]))
    for (const kind of ['late', 'soon'] as const) {
      const now = near.filter((t) => (kind === 'late') === t.due! < day && told.get(t.id) !== `${kind}:${t.due}`)
      if (!now.length) continue
      const names = now.map((t) => t.title)
      const words = now.length === 1 ? (kind === 'late' ? `${list(names)} is overdue.` : `${list(names)} is due tomorrow.`) : (kind === 'late' ? `${now.length} tasks are overdue: ${list(names)}.` : `${now.length} tasks are due tomorrow: ${list(names)}.`)
      await notify([id], words, null, now.length === 1 ? linkTo(now[0].id) : '/t/queue')
      await rows(`UPDATE task SET told = $2 || due WHERE id = ANY($1)`, [now.map((t) => t.id), `${kind}:`])
    }
  }
  if (!MAIL) return
  for (const m of await rows<{ user_id: string; site: string; sent: Day | null; name: string; email: string }>(
    'SELECT m.user_id, m.site, m.sent::text, u.name, u.email FROM task_mail m JOIN "user" u ON u.id = m.user_id WHERE u.banned IS NOT TRUE')) {
    const { day, hour } = clock(await zoneOf(m.user_id), at)
    if (hour < 7 || hour > 11 || m.sent === day) continue
    await rows('UPDATE task_mail SET sent = $2 WHERE user_id = $1', [m.user_id, day])
    const open = (await visible(m.user_id)).filter((t) => t.who?.id === m.user_id && t.state !== 'done')
    const parts = {
      late: open.filter((t) => t.due && t.due < day), today: open.filter((t) => t.due === day),
      fresh: open.filter((t) => t.fresh && !(t.due && t.due <= day)),
    }
    // Nothing to say is nothing sent.
    if (parts.late.length + parts.today.length + parts.fresh.length) await send(m.email, dayMail(m.name, m.site, parts))
  }
}
setInterval(() => void remind().catch((e) => metrics.error('reminders', e)), 10 * 60_000).unref()

// ── Reading ──────────────────────────────────────────────────────────────────

/** Every task someone can see, in one module or anywhere, with what only concerns themselves. */
async function visible(userId: string, module?: string): Promise<Task[]> {
  const modules = [...(await treeOf(userId)).map((m) => m.id), ...(isGuest(userId) ? [] : [`home_${userId}`])]
  const all = await rows<Row & { who: string | null; at: Date; done_at: Date | null; waits: Task['waits']; links: string[]; said: number; following: boolean; fresh: boolean | null; place: number | null; whole: string | null; plan: string | null }>(
    `SELECT ${COLS}, u.name AS who, t.at, t.done_at, p.title AS whole, (SELECT l.id FROM plan l WHERE l.id = t.plan_id AND l.gone_at IS NULL) AS plan, m.fresh, m.place,
       COALESCE((SELECT json_agg(json_build_object('id', o.id, 'done', o.state = 'done') ORDER BY o.at) FROM task_wait w JOIN task o ON o.id = w.on_id AND o.gone_at IS NULL AND NOT o.past WHERE w.task_id = t.id), '[]') AS waits,
       COALESCE((SELECT json_agg(o.id ORDER BY o.at) FROM task_link k JOIN task o ON o.id = CASE WHEN k.a = t.id THEN k.b ELSE k.a END AND o.gone_at IS NULL AND NOT o.past WHERE t.id IN (k.a, k.b)), '[]') AS links,
       CASE WHEN t.parent_id IS NULL THEN (SELECT count(*)::int FROM comment r JOIN comment c ON COALESCE(c.thread_id, c.id) = r.id
         WHERE r.module_id = t.module_id AND r.object_id IS NOT DISTINCT FROM t.object_id AND r.thread_id IS NULL AND r.resolved_at IS NULL) ELSE 0 END AS said,
       EXISTS (SELECT 1 FROM task_follow f WHERE f.task_id = t.id AND f.user_id = $2) AS following
     FROM task t LEFT JOIN task p ON p.id = t.parent_id LEFT JOIN "user" u ON u.id = t.who_id LEFT JOIN task_mine m ON m.task_id = t.id AND m.user_id = $2
     WHERE t.module_id = ANY($1) AND t.gone_at IS NULL AND p.gone_at IS NULL AND NOT t.past ORDER BY t.parent_id NULLS FIRST, t.sort, t.at, t.id`,
    [module === undefined ? modules : modules.filter((m) => m === module), userId])
  const git = isGuest(userId) ? new Map<string, GitWork[]>() : await workOf(userId, all)
  return all.map((t) => ({
    id: t.id, n: t.n, git: git.get(t.id) ?? [], module: t.module_id, object: t.object_id, row: t.row_id, plan: t.plan, sprint: t.plan && t.sprint_id, parent: t.parent_id, title: t.title, state: t.state,
    who: t.who_id ? { id: t.who_id, name: t.who!, color: colorOf(t.who_id) } : null, lost: t.lost, by: t.by_id, due: t.due,
    at: +t.at, doneAt: t.done_at && +t.done_at, waits: t.waits, links: t.links, said: t.said, following: t.following, fresh: !!t.fresh, place: t.place,
  }))
}

const cleanFilter = (f: any): TaskFilter => ({
  who: typeof f?.who === 'string' ? f.who.slice(0, 64) : 'any',
  state: ['open', 'any', ...STATES.map((s) => s.value)].includes(f?.state) ? f.state : 'open',
  when: ['any', 'late', 'today', 'week', 'later', 'none', 'range'].includes(f?.when) ? f.when : 'any',
  from: isDay(f?.from) ? f.from : null, to: isDay(f?.to) ? f.to : null,
  module: typeof f?.module === 'string' ? f.module.slice(0, 64) : null,
  plan: typeof f?.plan === 'string' ? f.plan.slice(0, 64) : null,
  waiting: f?.waiting === true,
})

export function taskRoutes(app: FastifyInstance) {
  app.get<{ Querystring: { module?: string } }>('/api/tasks', async (req) => visible(req.who.id, req.query.module))

  /** What happened to a task so far. */
  app.get<{ Params: { id: string } }>('/api/tasks/:id', async (req): Promise<TaskPast & { module: string }> => {
    const t = await find(req.params.id)
    const a = await access(req.who.id, t.module_id)
    if (!a.rank || a.trashed) refuse(404, 'That task is gone, or it isn’t shared with you.')
    const log = await rows(`SELECT ${ENTRY} FROM task_log l JOIN task t ON t.id = l.task_id WHERE l.task_id = $1 AND ${KEPT_LINE} ORDER BY l.id DESC LIMIT 300`, [t.id])
    return {
      module: t.module_id, first: t.due_first !== t.due ? t.due_first : null,
      by: (await row('SELECT name FROM "user" WHERE id = $1', [t.by_id]))?.name ?? null, log: linesFor(req.who, log),
    }
  })

  /** Everyone a task in this module can be given to. */
  app.get<{ Params: { id: string } }>('/api/modules/:id/able', async (req) => {
    const { id } = member(req)
    await need(id, req.params.id, 2)
    const near = await rows<{ id: string; name: string }>(
      `WITH RECURSIVE up AS (SELECT id, parent_id FROM module WHERE id = $1 UNION SELECT p.id, p.parent_id FROM module p JOIN up ON p.id = up.parent_id)
       SELECT u.id, u.name FROM "user" u WHERE u.banned IS NOT TRUE AND u.id IN
         (SELECT user_id FROM member WHERE module_id IN (SELECT id FROM up) UNION SELECT subject FROM link_grant WHERE module_id IN (SELECT id FROM up)) ORDER BY u.name`, [req.params.id])
    const able = new Set(await reaching(near.map((p) => p.id), req.params.id, 2))
    return near.filter((p) => able.has(p.id)).map((p) => ({ ...p, color: colorOf(p.id) }))
  })

  /**
   * What was planned for a period and how it turned out, read back from the record. With a
   * module, everything nested in it counts too. Only places the viewer can open show up.
   */
  app.get<{ Querystring: { from?: string; to?: string; module?: string } }>('/api/plan', async (req): Promise<PlanRecord> => {
    const { from, to } = req.query
    if (!isDay(from) || !isDay(to) || to < from || daysBetween(from, to) > 3700) return refuse(400, 'Pick a period of at most ten years.')
    const tree = await treeOf(req.who.id)
    const home = `home_${req.who.id}`
    const under = new Set([req.query.module])
    for (let n = -1; n < under.size;) { n = under.size; for (const m of tree) if (m.parentId && under.has(m.parentId)) under.add(m.id) }
    const modules = [...tree.map((m) => m.id), ...(req.who.guest ? [] : [home])].filter((m) => !req.query.module || req.query.module === home || under.has(m))
    const [start, end] = [Date.parse(from), Date.parse(plusDays(to, 1))]
    const tasks = await rows<Row & { whole: string | null; who: string | null; done_at: Date | null }>(
      `SELECT ${COLS}, p.title AS whole, u.name AS who, t.done_at FROM task t LEFT JOIN task p ON p.id = t.parent_id LEFT JOIN "user" u ON u.id = t.who_id
       WHERE t.module_id = ANY($1) AND (t.done_at >= $2 AND t.done_at < $3
         OR EXISTS (SELECT 1 FROM task_log l WHERE l.task_id = t.id AND l.what = 'due' AND l.now BETWEEN $4 AND $5)) AND ${KEPT_TASK} ORDER BY t.at, t.id`,
      [modules, new Date(start), new Date(end), from, to])
    type Line = { task_id: string; what: string; at: Date; now: string | null; now_name: string | null }
    const lines = new Map<string, Line[]>()
    for (const l of await rows<Line>(`SELECT task_id, what, at, now, now_name FROM task_log WHERE task_id = ANY($1) AND what IN ('due', 'who', 'back') ORDER BY id`, [tasks.map((t) => t.id)])) lines.set(l.task_id, [...(lines.get(l.task_id) ?? []), l])
    const log = await rows(`SELECT ${ENTRY}, t.id AS task, COALESCE(NULLIF(t.title, ''), p.title) AS title, t.module_id AS module FROM task_log l JOIN task t ON t.id = l.task_id LEFT JOIN task p ON p.id = t.parent_id
      WHERE t.module_id = ANY($1) AND l.at >= $2 AND l.at < $3 AND ${KEPT_LINE} ORDER BY l.id DESC LIMIT 500`, [modules, new Date(start), new Date(end)])
    const inside = (d: Day | null) => !!d && d >= from && d <= to
    return {
      tasks: tasks.flatMap((t) => {
        // How things stood when the period began, and what was added while it went on.
        type Had = PlanRecord['tasks'][number]['who']
        let [due, who, first] = [null as Day | null, null as Had, null as { due: Day; who: Had } | null]
        const look = () => { if (!first && inside(due)) first = { due: due!, who }; else if (first && !first.who) first.who = who }
        let begun = false
        for (const l of lines.get(t.id) ?? []) {
          if (+l.at >= end) break
          if (!begun && +l.at >= start) { begun = true; look() }
          if (l.what === 'due') due = l.now
          else who = l.now ? { id: l.now, name: l.now_name ?? '' } : null
          if (begun) look()
        }
        if (!begun) look()
        const done = !!t.done_at && +t.done_at >= start && +t.done_at < end
        if (!first && !done) return []
        return [{
          id: t.id, module: t.module_id, title: t.title || t.whole || '', due: first?.due ?? null, who: first ? first.who : who,
          now: { state: t.state, due: t.due, who: t.who_id ? { id: t.who_id, name: t.who! } : null, doneAt: t.done_at && +t.done_at, gone: !!t.gone_at },
          over: t.past || !!t.gone_at || t.state === 'done',
        }]
      }),
      log: linesFor(req.who, log),
    }
  })

  app.post<{ Body: any }>('/api/tasks', async (req) => {
    const who = member(req)
    const b = body(req)
    const due = isDay(b.due) ? b.due : null
    if (b.parent != null) {
      const p = await mine(who, b.parent)
      if (p.parent_id) refuse(400, 'Steps don’t have steps of their own.')
      const s = await step(p, text(b.title, 200, 'The title'), who, due)
      if (b.who) await give(s, String(b.who), who)
      void tasked(p.module_id)
      return { id: s.id }
    }
    const module = String(b.module)
    await need(who.id, module, 2)
    const object = b.object == null ? null : String(b.object)
    const item = object && b.row != null ? String(b.row) : null
    let title = ''
    if (object) {
      const o = (await readModule(module)).objects.find((x) => x.id === object && x.type !== 'module') ?? refuse(404, 'That object is gone.')
      const cell = item ? cellsAt(o, item) ?? refuse(404, 'That item is gone.') : null
      title = (cell ? cell.text : ownTitle(o))
        || freshName((await rows<{ title: string }>('SELECT title FROM task WHERE module_id = $1 AND NOT past AND gone_at IS NULL', [module])).map((t) => t.title))
    } else {
      if (module.startsWith('home_')) refuse(400, 'Your home can’t be a task. Pick something in it.')
      title = (await row('SELECT title FROM module WHERE id = $1', [module])).title
    }
    const inPlan = b.plan ? await planFor(who, String(b.plan), module) : null
    const made = newId()
    const r = await row(`INSERT INTO task(id, module_id, object_id, row_id, title, by_id, plan_id, sprint_id) VALUES ($1, $2, $3, $4, $5, $6, $7, $8) ON CONFLICT DO NOTHING RETURNING id`,
      [made, module, object, item, title.slice(0, 200), who.id, inPlan?.id ?? null, inPlan?.sprint ?? null])
    if (!r) {
      // It is one already.
      const t = await row(`SELECT id, gone_at FROM task WHERE module_id = $1 AND object_id IS NOT DISTINCT FROM $2 AND row_id IS NOT DISTINCT FROM $3 AND (object_id IS NOT NULL OR parent_id IS NULL) AND NOT past AND COALESCE(plan_id, '') = $4`, [module, object, item, inPlan?.id ?? ''])
      if (t.gone_at) {
        // Its record goes on where it stopped.
        await rows('UPDATE task SET gone_at = NULL, dropped = false, sprint_id = $2 WHERE id = $1', [t.id, inPlan?.sprint ?? null])
        await past(t.id, who, 'again')
        await kept(module, () => readModule(module), who)
        void tasked(module)
      }
      return { id: t.id }
    }
    await past(made, who, 'made')
    if (object) await kept(module, () => readModule(module), who)
    await setDue(await find(made), due, who)
    const t = await find(made)
    if (b.who) await give(t, String(b.who), who)
    void tasked(module)
    return { id: made }
  })

  app.patch<{ Params: { id: string }; Body: any }>('/api/tasks/:id', async (req) => {
    const who = member(req)
    const t = await mine(who, req.params.id)
    const b = body(req)
    if (b.title !== undefined) {
      const title = text(b.title, 200, 'The title')
      if (title !== t.title) { await rows('UPDATE task SET title = $2, named = true WHERE id = $1', [t.id, title]); await past(t.id, who, 'title', t.title || null, title) }
    }
    if (b.plan !== undefined) await setPlan(t, b.plan === null ? null : String(b.plan), who)
    if (b.who !== undefined) await give(t, b.who === null ? null : String(b.who), who, typeof b.note === 'string' && b.note.trim() ? b.note.trim().slice(0, 500) : null)
    if (b.due !== undefined) {
      const due = b.due === null ? null : isDay(b.due) ? b.due : refuse(400, 'That isn’t a date.')
      const by = due && t.due ? daysBetween(t.due, due) : 0
      await setDue(t, due, who)
      const title = await titleOf(t)
      if (due) await tellAll({ ...t, due }, who, `${who.name} moved “${title}” to ${sayDay(due)}.`)
      // Others that should move along by as many days.
      for (const id of by && Array.isArray(b.also) ? b.also.slice(0, 500) : []) {
        const o = await mine(who, id)
        if (!o.due || o.id === t.id) continue
        const to = plusDays(o.due, by)
        await setDue(o, to, who)
        await tellAll({ ...o, due: to }, who, `${who.name} moved “${await titleOf(o)}” to ${sayDay(to)}, along with “${title}”.`)
        void tasked(o.module_id)
      }
    }
    if (b.state !== undefined) {
      if (!STATES.some((s) => s.value === b.state)) refuse(400, 'There is no such state.')
      if (b.state === 'done' && b.steps === true) for (const s of await rows<Row>(`SELECT ${COLS} FROM task t WHERE t.parent_id = $1 AND t.gone_at IS NULL AND t.state <> 'done'`, [t.id])) await setState(s, 'done', who)
      await setState((await find(t.id)), b.state, who)
    }
    if (typeof b.link === 'string') await link(t, b.link, b.as, who)
    void tasked(t.module_id)
    return {}
  })

  app.post<{ Params: { id: string }; Body: any }>('/api/tasks/:id/split', async (req) => {
    const who = member(req)
    const t = await mine(who, req.params.id)
    await split(t, (Array.isArray(body(req).who) ? body(req).who : []).map(String), who)
    void tasked(t.module_id)
    return {}
  })

  /** Return it to whoever gave it, or to nobody if they are out of reach. */
  app.post<{ Params: { id: string }; Body: any }>('/api/tasks/:id/back', async (req) => {
    const who = member(req)
    const t = await mine(who, req.params.id)
    if (t.who_id !== who.id) refuse(403, 'Only the person who has a task can hand it back.')
    const to = t.given_by !== who.id && (await personOf(t.given_by)) ? (await reaching([t.given_by], t.module_id, 2))[0] ?? null : null
    await give(t, to, who, typeof body(req).note === 'string' ? body(req).note.trim().slice(0, 500) || null : null, true)
    void tasked(t.module_id)
    return {}
  })

  app.put<{ Params: { id: string }; Body: any }>('/api/tasks/:id/follow', async (req) => {
    const who = member(req)
    const t = await find(req.params.id)
    await need(who.id, t.module_id, 1)
    await rows(body(req).on === true ? 'INSERT INTO task_follow VALUES ($1, $2) ON CONFLICT DO NOTHING' : 'DELETE FROM task_follow WHERE task_id = $1 AND user_id = $2', [t.id, who.id])
    return {}
  })

  /** Take a new task into one's own queue. */
  app.put<{ Params: { id: string } }>('/api/tasks/:id/mine', async (req) => {
    const who = member(req)
    const t = await find(req.params.id)
    if (t.who_id !== who.id) refuse(403, 'That one isn’t in your queue.')
    await rows('UPDATE task_mine SET fresh = false WHERE task_id = $1 AND user_id = $2', [t.id, who.id])
    return {}
  })
  /** The order somebody wants to do things in. */
  app.put<{ Body: any }>('/api/task-order', async (req) => {
    const { id } = member(req)
    const ids = (Array.isArray(body(req).ids) ? body(req).ids : []).slice(0, 5000).map(String)
    await rows(`INSERT INTO task_mine(task_id, user_id, place) SELECT t.id, $1, min(x.place) FROM unnest($2::text[]) WITH ORDINALITY AS x(id, place) JOIN task t ON t.id = x.id AND t.who_id = $1 GROUP BY t.id
      ON CONFLICT (task_id, user_id) DO UPDATE SET place = EXCLUDED.place`, [id, ids])
    return {}
  })

  /** Take something out of the plan. What is on the canvas stays, and so does the record. */
  app.delete<{ Params: { id: string } }>('/api/tasks/:id', async (req) => {
    const who = member(req)
    const t = await mine(who, req.params.id)
    if (t.by_id !== who.id && (await access(who.id, t.module_id)).rank < 3) refuse(403, 'Only whoever made this a task, or a maintainer, can undo that.')
    if (t.row_id && t.parent_id) refuse(400, 'This step is an item of a checklist. Delete the item there.')
    await rows('UPDATE task SET gone_at = now(), dropped = true WHERE id = $1', [t.id])
    await past(t.id, who, 'dropped')
    void tasked(t.module_id)
    return {}
  })

  app.get('/api/task-views', async (req): Promise<TaskView[]> => (await rows('SELECT id, name, filter FROM task_view WHERE user_id = $1 ORDER BY name', [req.who.id])).map((v) => ({ ...v, filter: { ...NO_FILTER, ...v.filter } })))
  app.post<{ Body: any }>('/api/task-views', async (req) => {
    const who = member(req)
    if ((await row('SELECT count(*)::int AS n FROM task_view WHERE user_id = $1', [who.id])).n >= 50) refuse(400, 'That’s a lot of views. Delete one first.')
    const id = newId()
    await rows('INSERT INTO task_view VALUES ($1, $2, $3, $4)', [id, who.id, text(body(req).name, 60, 'The name'), cleanFilter(body(req).filter)])
    return { id }
  })
  app.delete<{ Params: { id: string } }>('/api/task-views/:id', async (req) => {
    await rows('DELETE FROM task_view WHERE id = $1 AND user_id = $2', [req.params.id, member(req).id])
    return {}
  })

  app.get('/api/task-mail', async (req) => ({ can: MAIL, on: !!(await row('SELECT 1 FROM task_mail WHERE user_id = $1', [member(req).id]))}))
  app.put<{ Body: any }>('/api/task-mail', async (req) => {
    const who = member(req)
    if (body(req).on === true) await rows('INSERT INTO task_mail(user_id, site) VALUES ($1, $2) ON CONFLICT (user_id) DO UPDATE SET site = $2', [who.id, base(req)])
    else await rows('DELETE FROM task_mail WHERE user_id = $1', [who.id])
    return {}
  })
}
