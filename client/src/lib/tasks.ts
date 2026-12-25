import { daysBetween, NO_FILTER, plusDays, type Day, type Obj, type Plan, type Sprint, type Task, type TaskFilter, type TaskState, type TaskView } from '../../../shared/model.ts'
import { api } from './api.ts'
import { dayOf, today, weekStart, type Span } from './days.ts'
import { nav } from './nav.ts'
import { ask, oops, say } from './notes.ts'
import { shutOut, whoIsOut } from './reach.ts'
import { homeId, jump, space } from './session.ts'
import { Store } from './store.ts'
import { visit } from './trail.ts'
import { mod, world } from './world.ts'

/** Every task this person can see, and how they are looking at them. */
export const plan = new Store({
  tasks: [] as Task[],
  byId: new Map<string, Task>(),
  steps: new Map<string, Task[]>(),
  /** The one whose card is open. */
  open: null as string | null,
  /** The large view, over the canvas. */
  full: false,
  scope: 'mine' as 'mine' | 'plan' | 'plans' | 'talk' | 'record',
  plans: [] as Plan[],
  /** The plan being looked at and added to, and where it was picked: an id, or 'none' for what is in no plan. */
  chosen: null as { plan: string; module: string } | null,
  /** A sprint that is about to start, or a plan that is about to. */
  asking: null as { plan: string; again?: string } | null,
  /** The sprint the record is about, instead of a time. */
  recall: null as string | null,
  /** The task that others are being picked for, and whether that began in the large view. */
  linking: null as { id: string; full: boolean } | null,
  /** Where the calendar is. The panel, the plan and the record share it. */
  view: { span: 'week' as Span, at: today() },
  filter: NO_FILTER,
  views: [] as TaskView[],
})
function put(tasks: Task[]) {
  const steps = new Map<string, Task[]>()
  for (const t of tasks) if (t.parent) steps.set(t.parent, [...(steps.get(t.parent) ?? []), t])
  const byId = new Map(tasks.map((t) => [t.id, t]))
  plan.set((v) => ({ tasks, byId, steps, open: v.open && byId.has(v.open) ? v.open : null, linking: v.linking && byId.has(v.linking.id) ? v.linking : null }))
}

let turn = 0
let full = 0
const turns = new Map<string, number>()
/** Load everything, or only what changed in one module. */
let whole: Promise<void> = Promise.resolve()
export const loadTasks = (module?: string): Promise<void> => (module ? fetchTasks(module) : (whole = fetchTasks()))
/** Answers can arrive out of order, so each module only takes news that was asked for later than what it has. */
async function fetchTasks(module?: string): Promise<void> {
  const mine = ++turn
  if (module) turns.set(module, mine)
  else full = mine
  try {
    const got = await api.get<Task[]>(`/tasks${module ? `?module=${module}` : ''}`)
    if (module) {
      if (turns.get(module) === mine) put([...plan.get().tasks.filter((t) => t.module !== module), ...got])
      return
    }
    if (full !== mine) return whole
    const newer = (t: Task) => (turns.get(t.module) ?? 0) > mine
    put([...plan.get().tasks.filter(newer), ...got.filter((t) => !newer(t))])
  } catch { /* The next change or reconnect brings them. */ }
}
export const loadViews = () => api.get<TaskView[]>('/task-views').then((views) => plan.set({ views })).catch(() => {})

let asked = 0
export async function loadPlans(): Promise<void> {
  const mine = ++asked
  try {
    const plans = await api.get<Plan[]>('/plans')
    // Every task that moves asks again, so nothing is drawn anew when nothing changed.
    if (mine === asked && JSON.stringify(plans) !== JSON.stringify(plan.get().plans)) plan.set({ plans })
  } catch { /* The next change or reconnect brings them. */ }
}

// ── Reading ──────────────────────────────────────────────────────────────────

export const task = (id: string | null | undefined) => (id ? plan.get().byId.get(id) : undefined)
export const stepsOf = (t: Task) => plan.get().steps.get(t.id) ?? []
export const waits = (t: Task) => t.state !== 'done' && t.waits.some((w) => !w.done)
export const isMe = (id?: string) => id === world.get().me?.id
export const canWork = (t: Task) => !world.get().me?.guest && (t.module === homeId() || (mod(t.module)?.rank ?? 0) >= 2)
/** A part of a split task goes by the name of the whole, or by whose part it is when that is plain already. */
export const called = (t: Task, inside = false) => t.title || (inside ? (t.who ? `${t.who.name}’s part` : 'A part nobody has') : task(t.parent)?.title ?? 'A part')
export const whereIs = (t: Task) => (t.module === homeId() ? 'Home' : mod(t.module)?.title ?? '')
export const wholeModule = (t: Task) => !t.object && !t.parent
/** The task and what its steps say about it, from 0 to 1. */
export const share = (t: Task) => { const s = stepsOf(t); return t.state === 'done' ? 1 : s.length ? s.filter((x) => x.state === 'done').length / s.length : t.state === 'doing' ? 0.5 : 0 }

/** The outermost module something is in, as far as one can see. Home is one of its own. */
export function topOf(module: string): string {
  let at = module
  for (let n = 0, m = mod(at); m?.parentId && mod(m.parentId) && n < 1000; m = mod(at), n++) at = m.parentId
  return at
}
const inside = (module: string, of: string) => {
  let at: string | null = module
  for (let n = 0; at && at !== of && n < 1000; n++) at = mod(at)?.parentId ?? null
  return at === of
}
export const planOf = (id: string | null | undefined): Plan | undefined => (id ? plan.get().plans.find((p) => p.id === id) : undefined)
/** Plans that reach a module: its own, and those of what it is nested in. */
export const plansOver = (module: string) => plan.get().plans.filter((p) => inside(module, p.module))
/** The ones that have to do with a module, nested ones included. */
export const plansAbout = (module: string) => plan.get().plans.filter((p) => inside(module, p.module) || inside(p.module, module))
export const runOf = (p: Plan | undefined): Sprint | undefined => p?.sprints.find((s) => !s.ended)
/** The plan in view in a module: an id, 'none', or null for all of them. */
export function chosenAt(module: string): string | null {
  const { chosen } = plan.get()
  if (!chosen) return null
  if (chosen.plan === 'none') return inside(module, chosen.module) ? 'none' : null
  return plansAbout(module).some((p) => p.id === chosen.plan) ? chosen.plan : null
}
export const inPlan = (t: Task, which: string | null) => which === null || (which === 'none' ? !t.plan : t.plan === which)

type Sum = { done: number; all: number }
let sums: { tasks: Task[]; tree: unknown; which: string | null; by: Map<string, Sum> }[] = []
/** What there is to do in a module and everything nested in it, not counting the module itself. `which` is one plan, or all. */
export function sumOf(module: string, which: string | null = null): Sum | undefined {
  const { tasks } = plan.get()
  const { tree } = world.get()
  sums = sums.filter((s) => s.tasks === tasks && s.tree === tree)
  let known = sums.find((s) => s.which === which)
  if (!known) {
    const by = new Map<string, Sum>()
    for (const t of tasks) {
      if (t.parent || !inPlan(t, which)) continue
      const from = wholeModule(t) ? mod(t.module)?.parentId : t.module
      for (let m = mod(from), n = 0; m && n < 1000; m = mod(m.parentId), n++) {
        const s = by.get(m.id) ?? { done: 0, all: 0 }
        by.set(m.id, { done: s.done + +(t.state === 'done'), all: s.all + 1 })
      }
    }
    sums.push(known = { tasks, tree, which, by })
  }
  return known.by.get(module)
}

export function matches(t: Task, f: TaskFilter): boolean {
  const me = world.get().me!.id
  if (f.who === 'me' ? t.who?.id !== me : f.who === 'none' ? !!t.who && !t.lost || stepsOf(t).length > 0 : f.who === 'follow' ? !t.following : f.who !== 'any' && t.who?.id !== f.who) return false
  if (f.state === 'open' ? t.state === 'done' : f.state !== 'any' && t.state !== f.state) return false
  if (f.waiting && !waits(t)) return false
  if (f.module && !inside(t.module, f.module)) return false
  if (!inPlan(t, f.plan ?? null)) return false
  const [d, now] = [t.due, today()]
  switch (f.when) {
    case 'any': return true
    case 'none': return !d
    case 'late': return !!d && d < now && t.state !== 'done'
    case 'today': return !!d && (d === now || (d < now && t.state !== 'done'))
    case 'week': return !!d && d >= weekStart(now) && d <= plusDays(weekStart(now), 6)
    case 'later': return !!d && d > plusDays(weekStart(now), 6)
    case 'range': return !!d && (!f.from || d >= f.from) && (!f.to || d <= f.to)
  }
}

export type Part = { key: string; label: string; tasks: Task[] }
const byDate = (a: Task, b: Task) => (a.due ?? '9').localeCompare(b.due ?? '9') || a.at - b.at
const byPlace = (a: Task, b: Task) => (a.place ?? 1e9) - (b.place ?? 1e9) || byDate(a, b)
/** Lists by date. `own` is someone's queue: new ones first, in the order they dragged them into. */
export function parted(tasks: Task[], own: boolean): Part[] {
  const now = today()
  const end = plusDays(weekStart(now), 6)
  const parts: Part[] = [
    { key: 'fresh', label: 'New from others', tasks: [] }, { key: 'late', label: 'Overdue', tasks: [] }, { key: 'today', label: 'Today', tasks: [] },
    { key: 'week', label: 'This week', tasks: [] }, { key: 'later', label: 'Later', tasks: [] }, { key: 'none', label: 'No date', tasks: [] }, { key: 'done', label: 'Done', tasks: [] },
  ]
  const at = (t: Task) => (t.state === 'done' ? 6 : own && t.fresh ? 0 : !t.due ? 5 : t.due < now ? 1 : t.due === now ? 2 : t.due <= end ? 3 : 4)
  for (const t of tasks) parts[at(t)].tasks.push(t)
  for (const p of parts) p.tasks.sort(p.key === 'done' ? (a, b) => (b.doneAt ?? 0) - (a.doneAt ?? 0) : own ? byPlace : byDate)
  return parts.filter((p) => p.tasks.length)
}
export const newOnes = (tasks: Task[]) => tasks.filter((t) => t.fresh && t.state !== 'done' && isMe(t.who?.id)).length

// ── Changing ─────────────────────────────────────────────────────────────────

/** Show a change at once, and let the server have the last word. */
async function change(t: Task, look: Partial<Task>, what: Promise<unknown>) {
  put(plan.get().tasks.map((x) => (x.id === t.id ? { ...x, ...look } : x)))
  try { await what; return true } catch (e) { oops(e); return false } finally { void loadTasks(t.module) }
}
export async function setState(t: Task, state: TaskState) {
  if (t.state === state) return
  const open = stepsOf(t).filter((s) => s.state !== 'done').length
  let all = false
  if (state === 'done' && open) {
    const how = await ask({ title: `Finish “${called(t)}”?`, body: `${open === 1 ? 'One step is' : `${open} steps are`} still open.`, yes: open === 1 ? 'Finish that too' : 'Finish them too', other: 'Leave open' })
    if (how === null) return
    all = how !== 'other'
  }
  if (!(await change(t, { state, doneAt: state === 'done' ? Date.now() : null }, api.patch(`/tasks/${t.id}`, { state, steps: all })))) return
  const whole = task(t.parent)
  if (state === 'done' && whole && whole.state !== 'done' && stepsOf(whole).every((s) => s.state === 'done' || s.id === t.id)) {
    say(`That was the last step of “${whole.title}”.`, { action: { label: 'Finish it', run: () => void setState(whole, 'done') } })
  }
}
export const nextState = (s: TaskState): TaskState => (s === 'todo' ? 'doing' : s === 'doing' ? 'done' : 'todo')
export const retitle = (t: Task, title: string) => title.trim() && title.trim() !== t.title && void change(t, { title: title.trim() }, api.patch(`/tasks/${t.id}`, { title: title.trim() }))
export type Able = { id: string; name: string; color: string }
export const able = (module: string) => api.get<Able[]>(`/modules/${module}/able`)
export async function give(t: Task, to: Able | null) {
  if (t.who?.id === to?.id) return
  let note = ''
  // Taking over from someone, or passing on, deserves a word; the first time needs none.
  if (t.who && to && !t.lost) {
    const said = await ask({ title: `Move “${called(t)}” to ${isMe(to.id) ? 'yourself' : to.name}?`, body: isMe(t.who.id) ? '' : `${t.who.name} hears about it too.`, yes: 'Move it', input: { label: 'A note, if you like', value: '', optional: true } })
    if (said === null) return
    note = said
  }
  await change(t, { who: to, lost: false, fresh: false }, api.patch(`/tasks/${t.id}`, { who: to?.id ?? null, note }))
}
export async function handBack(t: Task) {
  const note = await ask({ title: `Hand “${called(t)}” back?`, body: 'It returns to whoever gave it to you.', yes: 'Hand back', input: { label: 'Why, if you like', value: '', optional: true } })
  if (note !== null) await change(t, { who: null }, api.post(`/tasks/${t.id}/back`, { note }))
}
export const putIn = (t: Task, to: string | null) => change(t, { plan: to }, api.patch(`/tasks/${t.id}`, { plan: to }))
export const split = (t: Task, who: string[]) => change(t, {}, api.post(`/tasks/${t.id}/split`, { who }))
export const takeIn = (t: Task) => change(t, { fresh: false }, api.put(`/tasks/${t.id}/mine`))
export const follow = (t: Task, on: boolean) => change(t, { following: on }, api.put(`/tasks/${t.id}/follow`, { on }))
export const setDue = (t: Task, due: Day | null, also: Task[] = []) => change(t, { due }, api.patch(`/tasks/${t.id}`, { due, also: also.map((o) => o.id) })).then((ok) => { for (const m of new Set(also.map((o) => o.module))) if (m !== t.module) void loadTasks(m); return ok })
/** Both tasks show the link, and someone may only be able to open one of them. */
async function leftOut(here: string, there: string) {
  const out = (await shutOut(here, there)) ?? (await shutOut(there, here))
  if (out) say(`${whoIsOut(out)} can only see one of these two tasks.`, { slow: true })
}
/** How another task is tied to this one: it comes first, comes after, or simply belongs with it. */
export type Tie = 'link' | 'first' | 'after'
export const tiesOf = (t: Task): { id: string; as: Tie; done: boolean }[] => [
  ...t.waits.map((w) => ({ ...w, as: 'first' as const })),
  ...plan.get().tasks.filter((x) => x.waits.some((w) => w.id === t.id)).map((x) => ({ id: x.id, as: 'after' as const, done: x.state === 'done' })),
  ...t.links.map((id) => ({ id, as: 'link' as const, done: task(id)?.state === 'done' })),
]
export const setTie = (t: Task, id: string, as: Tie | null) => {
  const far = task(id)?.module
  const fresh = !!as && !tiesOf(t).some((x) => x.id === id)
  return change(t, {}, api.patch(`/tasks/${t.id}`, { link: id, as })).then((ok) => {
    if (far && far !== t.module) { void loadTasks(far); if (ok && fresh) void leftOut(t.module, far) }
    return ok
  })
}
/** What a conversation about a task is about. A step shares the one of its whole. */
export const topicOfTask = (t: Task) => { const w = task(t.parent) ?? t; return { module: w.module, object: w.object } }
export const addStep = (t: Task, title: string) => change(t, {}, api.post('/tasks', { parent: t.id, title }))
export async function drop(t: Task) {
  const n = stepsOf(t).length
  if ((await ask({ title: `Take “${called(t)}” out of the plan?`, body: `What is on the canvas stays${n ? `, but ${n === 1 ? 'its step goes' : `its ${n} steps go`} along` : ''}. The record keeps what happened so far.`, yes: 'Take it out', danger: true })) !== null) await change(t, {}, api.del(`/tasks/${t.id}`))
}
/** Put one's queue in an order. */
export async function reorder(ids: string[]) {
  const at = new Map(ids.map((id, i) => [id, i + 1]))
  put(plan.get().tasks.map((t) => (at.has(t.id) ? { ...t, place: at.get(t.id)! } : t)))
  await api.put('/task-order', { ids }).catch(oops)
}

/** Open tasks that hang on this one: its steps, and whatever comes after it, on and on. Only those with a date can move. */
export function hanging(t: Task): Task[] {
  const { tasks } = plan.get()
  const seen = new Set([t.id])
  for (const id of seen) for (const x of tasks) if (x.parent === id || x.waits.some((w) => w.id === id)) seen.add(x.id)
  return tasks.filter((x) => x.id !== t.id && seen.has(x.id) && x.due && x.state !== 'done' && canWork(x))
}
export const shifted = (o: Task, from: Day, to: Day): Day => plusDays(o.due!, daysBetween(from, to))

/** Make tasks of things on the open canvas, or open the one that is there. A module's card stands for the module. */
export async function makeTasks(list: Obj[], row?: string) {
  const at = space.get().board!.scene.id
  const { me } = world.get()
  if (me?.guest) return say('Guests can’t make tasks.', { bad: true })
  const about = list.filter((o) => o.type !== 'link').slice(0, 50).map((o): { module: string; object?: string; row?: string } => (o.module ? { module: o.module } : { module: at, object: o.id, ...(row ? { row } : {}) }))
  if (!about.length) return say('Connectors can’t be tasks. Pick what they connect.', { bad: true })
  const stuck = about.find((a) => a.module !== me?.home && (mod(a.module)?.rank ?? 0) < 2)
  if (stuck) return say('Your role in this module is to look, not to change its plan.', { bad: true })
  try {
    const ids: string[] = []
    for (const a of about) {
      const which = chosenAt(a.module)
      const into = plansOver(a.module).find((p) => p.id === which)?.id
      const same = plan.get().tasks.filter((t) => !t.parent && t.module === a.module && t.object === (a.object ?? null) && t.row === (row ?? null))
      const loose = same.find((t) => !t.plan)
      const there = into ? same.find((t) => t.plan === into) ?? loose : loose ?? (which === null ? same[0] : undefined)
      if (into && there && !there.plan) await api.patch(`/tasks/${there.id}`, { plan: into })
      // Where nobody else comes, it is clear who has to do it.
      const alone = a.module === me?.home || !mod(a.module)?.shared
      ids.push(there?.id ?? (await api.post('/tasks', { ...a, plan: into, who: alone ? me!.id : undefined })).id)
    }
    await Promise.all([...new Set(about.map((a) => a.module))].map((m) => loadTasks(m)))
    if (ids.length === 1) plan.set({ open: ids[0] })
    else say(`${ids.length} are in the plan now.`)
  } catch (e) { oops(e) }
}

// ── Going there ──────────────────────────────────────────────────────────────

/** Go to the work itself, and open its card beside it. */
export async function goTo(t: Task) {
  const on = t.object ? t : task(t.parent)?.object ? task(t.parent)! : null
  plan.set({ full: false, open: null })
  const home = t.module === homeId()
  if (on) await visit({ module: home ? null : t.module, object: on.object })
  else if (space.get().at !== t.module) await jump(t.module)
  if (!plan.get().linking) plan.set({ open: t.id })
}
/** `/t/<task>` leads to a task wherever it is by now, `/t/queue` to one's own queue. */
export const askedFor = () => /^\/t\/(\w+)$/.exec(nav.get().path)?.[1] ?? null
export async function arrive(id: string) {
  if (id === 'queue') return void plan.set({ full: true, scope: 'mine', open: null })
  if (!task(id)) await loadTasks()
  const t = task(id)
  if (t) await goTo(t)
  else say('That task is gone, or it isn’t shared with you.', { bad: true })
}

export const doneOn = (t: { doneAt: number | null }) => (t.doneAt ? dayOf(t.doneAt) : null)
