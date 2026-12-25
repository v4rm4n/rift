import { daysBetween, type Plan, type Sprint, type Task } from '../../../shared/model.ts'
import { freshName } from '../../../shared/names.ts'
import { api } from './api.ts'
import { shortDay, today } from './days.ts'
import { ask, oops, say } from './notes.ts'
import { homeId, jump, space } from './session.ts'
import { called, goTo, inPlan, loadPlans, loadTasks, plan, plansOver, runOf, setTie, stepsOf, task, tiesOf, topOf, wholeModule } from './tasks.ts'
import { mod, world } from './world.ts'

// ── Plans and sprints ────────────────────────────────────────────────────────

const again = () => Promise.all([loadPlans(), loadTasks()])
const did = (what: Promise<unknown>) => what.then(again).then(() => true, (e) => { oops(e); return false })

export const mayPlan = (module: string) => !world.get().me?.guest && (module === homeId() || (mod(module)?.rank ?? 0) >= 2)
export const mayDrop = (p: Plan) => p.by === world.get().me?.id || (mod(p.module)?.rank ?? 0) >= 3
export const placeName = (module: string) => (module === homeId() ? 'Home' : mod(module)?.title ?? '')
/** The whole tasks that are in a plan now. */
export const tasksIn = (p: Plan) => plan.get().tasks.filter((t) => !t.parent && inPlan(t, p.id))
export const ranFor = (s: Sprint) => `${shortDay(s.from)} to ${shortDay(s.to)}`
/** How much time a running sprint has, in words. */
export function timeLeft(s: Sprint): string {
  const now = today()
  const n = daysBetween(now, s.to)
  if (now < s.from) { const k = daysBetween(now, s.from); return k === 1 ? 'Starts tomorrow' : `Starts in ${k} days` }
  return n < 0 ? (n === -1 ? 'Ended yesterday' : `${-n} days over`) : n === 0 ? 'Last day' : n === 1 ? 'One day left' : `${n} days left`
}
export const choose = (which: string | null, module: string) => plan.set({ chosen: which ? { plan: which, module } : null })

/** Start a plan, and look at it. `loose` puts in every task that is in none so far. */
export async function newPlan(module: string, loose = false): Promise<string | null> {
  const name = await ask({
    title: loose ? 'A plan for these tasks' : `New plan in “${placeName(module)}”`,
    body: loose ? 'Every task here that isn’t in a plan yet goes into it.' : 'A plan groups tasks. The same drawing can be in as many plans as you like, each with tasks of its own.',
    yes: 'Make it', input: { label: 'Name', value: freshName(plan.get().plans.map((p) => p.name)) },
  })
  if (!name) return null
  try {
    const { id } = await api.post<{ id: string }>('/plans', { module, name, loose })
    await again()
    choose(id, module)
    return id
  } catch (e) { oops(e); return null }
}
export async function renamePlan(p: Plan) {
  const name = await ask({ title: 'Rename this plan', yes: 'Rename', input: { label: 'Name', value: p.name } })
  if (name && name !== p.name) await did(api.patch(`/plans/${p.id}`, { name }))
}
export async function dropPlan(p: Plan) {
  const n = tasksIn(p).length
  if (await ask({ title: `Delete the plan “${p.name}”?`, body: `${n ? `Its ${n === 1 ? 'task stays, but is' : `${n} tasks stay, but are`} in no plan any more.` : 'Nothing is in it.'}${p.sprints.length ? ' What its sprints had stays in the record.' : ''}`, yes: 'Delete it', danger: true }) !== null) await did(api.del(`/plans/${p.id}`))
}
export const startSprint = (p: Plan, what: { name: string; from: string; to: string; again?: string }) => did(api.post(`/plans/${p.id}/sprints`, what))
export async function finishSprint(p: Plan) {
  const s = runOf(p)
  if (!s) return
  const all = tasksIn(p)
  const left = all.filter((t) => t.state !== 'done').length
  const how = await ask({
    title: `Finish ${s.name} of “${p.name}”?`,
    body: left ? `${all.length - left} of ${all.length} done. What isn’t can go back into the plan, ready for the next sprint. Either way the record keeps how it ended.` : `${all.length ? 'Everything is done. ' : ''}It goes into the record as it is now, and the plan is free for the next one.`,
    yes: left ? 'Put the rest back' : 'Finish it', other: left ? 'Leave the rest' : undefined,
  })
  if (how !== null && await did(api.post(`/sprints/${s.id}/finish`, { keep: how !== 'other' }))) {
    say(`${s.name} is in the record.`, { action: { label: 'Look at it', run: () => plan.set({ full: true, open: null, scope: 'record', recall: s.id }) } })
  }
}
/** Whether this person may take things out of the record of a module. */
export const mayTidy = (module: string) => module === homeId() || !!mod(module)?.canDelete
type Part = { sprints?: Sprint[]; tasks?: { id: string; title: string }[]; /** Lines of the record by their ids, as one sentence each. */ lines?: number[][] }
/** Take parts of the record out, after asking once. True when they are gone. */
export async function binRecord({ sprints = [], tasks = [], lines = [] }: Part): Promise<boolean> {
  const n = sprints.length + tasks.length + lines.length
  const what = [
    sprints.length && (sprints.length === 1 ? `${sprints[0].name} with everything it had` : `${sprints.length} sprints with everything they had`),
    tasks.length && (tasks.length === 1 ? `what is written down about “${tasks[0].title}”` : `what is written down about ${tasks.length} tasks`),
    lines.length && (lines.length === 1 ? 'one line about what happened' : `${lines.length} lines about what happened`),
  ].filter((x): x is string => !!x)
  const list = what.length > 1 ? `${what.slice(0, -1).join(', ')} and ${what.at(-1)}` : what[0]
  if (!n || (await ask({
    title: sprints.length === 1 && n === 1 ? `Delete ${sprints[0].name} from the record?` : 'Delete this from the record?',
    body: `${list[0].toUpperCase()}${list.slice(1)}. It disappears for everyone. Tasks and plans you still have, and what is on the canvas, stay as they are. You can bring it back from Settings, Trash.`,
    yes: 'Delete', danger: true,
  })) === null) return false
  try {
    const { ids } = await api.post<{ ids: string[] }>('/record/trash', { sprints: sprints.map((s) => s.id), tasks: tasks.map((t) => t.id), lines: lines.flat() })
    if (sprints.some((s) => s.id === plan.get().recall)) plan.set({ recall: null })
    const look = () => Promise.all([loadPlans(), loadTasks()])
    void look()
    say('Moved to the trash.', { action: { label: 'Undo', run: () => void Promise.all(ids.map((id) => api.post(`/record/trash/${id}/restore`))).then(look).catch(oops) } })
    return true
  } catch (e) { oops(e); return false }
}
export const moveSprint = (s: Sprint, what: { from?: string; to?: string; name?: string }) => did(api.patch(`/sprints/${s.id}`, what))

// ── Picking tasks to link ────────────────────────────────────────────────────

/** Tasks that could be linked to this one: all within the same top module. */
export const linkable = (t: Task) => {
  const top = topOf(t.module)
  const not = new Set([t.id, t.parent, ...stepsOf(t).map((s) => s.id)])
  return plan.get().tasks.filter((x) => !not.has(x.id) && topOf(x.module) === top)
}
export function startLinking(t: Task, away = false) {
  plan.set({ linking: { id: t.id, full: away }, full: false, open: null })
  space.get().board?.select([])
  if (topOf(space.get().at) !== topOf(t.module)) void jump(t.module)
}
export function stopLinking() {
  const { linking } = plan.get()
  if (!linking) return
  plan.set({ linking: null })
  const t = task(linking.id)
  if (linking.full) plan.set({ full: true, open: linking.id })
  else if (t) void goTo(t)
}
export async function toggleLink(x: Task) {
  const t = task(plan.get().linking?.id)
  if (!t) return
  const name = called(t)
  if (x.id === t.id) return say('That is the task you are linking. Pick another one.')
  if (x.id === t.parent || x.parent === t.id) return say(`That is ${x.id === t.parent ? 'what' : 'a step of'} “${name}”${x.id === t.parent ? ' is a step of' : ''} already.`)
  if (topOf(x.module) !== topOf(t.module)) return say(`Only tasks in “${placeName(topOf(t.module))}” can be linked with “${name}”.`, { bad: true })
  await setTie(t, x.id, tiesOf(t).some((w) => w.id === x.id) ? null : 'link')
}
/** Something on the canvas was pressed while linking. */
export async function pickObject(module: string, object: { id: string; module?: string | null; text?: string }, pins: Task[]) {
  const t = task(plan.get().linking?.id)
  if (!t) return
  const its = pins.filter((x) => (object.module ? wholeModule(x) && x.module === object.module : x.module === module && x.object === object.id && !x.parent && !x.row))
  if (its.length) return toggleLink(its.find((x) => x.id !== t.id) ?? its[0])
  if (topOf(module) !== topOf(t.module)) return say(`Only tasks in “${placeName(topOf(t.module))}” can be linked with “${called(t)}”.`, { bad: true })
  if (!mayPlan(module)) return say('That isn’t a task.')
  say('That isn’t a task yet.', { action: { label: 'Make it one and link it', run: () => void (async () => {
    try {
      const { id } = await api.post<{ id: string }>('/tasks', { module, object: object.id, plan: plansOver(module).find((p) => p.id === t.plan)?.id })
      if (await setTie(t, id, 'link') && module !== t.module) void loadTasks(module)
    } catch (e) { oops(e) }
  })() } })
}
