import type { GitProject, GitWork, Task } from '../../../shared/model.ts'
import { branchName } from '../../../shared/model.ts'
import { api } from './api.ts'
import { copy } from './copy.ts'
import { oops, say } from './notes.ts'
import { Store } from './store.ts'
import { called, loadTasks, plan } from './tasks.ts'
import { mod, world } from './world.ts'

/** The GitLab projects that count in each module. Empty wherever nothing is connected, and then nothing about GitLab shows. */
export const git = new Store({ projects: {} as Record<string, GitProject[]> })
let asked = 0
export async function loadGit(): Promise<void> {
  if (!world.get().me?.gitlab) return
  const mine = ++asked
  try {
    const projects = await api.get<Record<string, GitProject[]>>('/git')
    if (mine === asked && JSON.stringify(projects) !== JSON.stringify(git.get().projects)) git.set({ projects })
  } catch { /* The next change or reconnect brings them. */ }
}
const NONE: GitProject[] = []
export const projectsIn = (module: string) => git.get().projects[module] ?? NONE
/** Those connected to this very module, rather than to one around it. */
export const ownProjects = (module: string) => projectsIn(module).filter((p) => p.module === module)

const live = (w: GitWork) => w.state === 'open' || w.state === 'draft'
/** The one that says most about where a task stands. */
export const chief = (t: Task): GitWork | undefined =>
  t.git.find((w) => live(w) && w.pipeline === 'failed') ?? t.git.findLast((w) => w.state === 'open') ?? t.git.findLast(live) ?? t.git.findLast((w) => w.state === 'branch') ?? t.git.findLast((w) => w.state === 'merged')

export type Stand = { word: string; kind: 'bad' | 'good' | 'wait' | 'plain'; icon: 'branch' | 'request' | 'check' | 'close' }
/** Where that is, in a word for people who never open GitLab. */
export function stand(w: GitWork): Stand {
  if (w.state === 'merged') return { word: 'Merged', kind: 'good', icon: 'check' }
  if (w.state === 'closed') return { word: 'Closed', kind: 'plain', icon: 'close' }
  if (w.pipeline === 'failed') return { word: 'Checks failed', kind: 'bad', icon: 'close' }
  if (w.state === 'branch') return { word: w.worked ? 'Being written' : 'Branch', kind: 'plain', icon: 'branch' }
  if (w.state === 'draft') return { word: 'Draft', kind: 'plain', icon: 'request' }
  if (w.reviews.some((r) => r.said === 'changes')) return { word: 'Changes asked', kind: 'wait', icon: 'request' }
  if (w.reviews.length && w.reviews.every((r) => r.said === 'approved')) return { word: 'Approved', kind: 'good', icon: 'request' }
  return { word: 'In review', kind: 'wait', icon: 'request' }
}

/** The review this person is asked for on a task, if they still have to do it. */
export const myReview = (t: Task) => t.git.flatMap((w) => (w.state === 'open' && w.author?.username.toLowerCase() !== world.get().me?.gitlab?.username ? w.reviews.filter((r) => r.me && r.said === 'waiting') : [])).sort((a, b) => a.since - b.since)[0]
/** What waits for this person's eyes, the longest first. */
export const toReview = (tasks: Task[]) => tasks.filter(myReview).sort((a, b) => myReview(a)!.since - myReview(b)!.since)

/** How much under a connected module waits for a review, and how much is broken. */
export function sumGit(module: string): { review: number; failed: number } {
  const n = { review: 0, failed: 0 }
  for (const t of plan.get().tasks) {
    const w = t.git.length ? chief(t) : undefined
    if (!w || t.state === 'done') continue
    let at: string | null | undefined = t.module
    for (let i = 0; at && at !== module && i < 1000; i++) at = mod(at)?.parentId
    if (at !== module) continue
    const s = stand(w)
    if (s.kind === 'bad') n.failed++
    else if (w.state === 'open') n.review++
  }
  return n
}

export const nameFor = (t: Task) => branchName(t.n, called(t))
export async function makeBranch(t: Task, link: string) {
  try {
    const { branch } = await api.post<{ branch: string }>(`/tasks/${t.id}/branch`, { link })
    say(`${branch} is ready in GitLab.`, { action: { label: 'Copy command', run: () => void copy(`git fetch && git switch ${branch}`, 'Command copied.') } })
  } catch (e) { oops(e) }
  await loadTasks(t.module)
}
export async function iAm(username: string) {
  try {
    const { gitlab } = await api.put('/git/me', { username })
    const { me } = world.get()
    world.set({ me: { ...me!, gitlab } })
    say(gitlab.username ? `You are @${gitlab.username} in GitLab. Reviews you are asked for show up in your queue.` : 'Rift no longer knows who you are in GitLab.')
    await loadTasks()
  } catch (e) { oops(e) }
}
