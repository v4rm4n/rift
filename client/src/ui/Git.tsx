import { useState } from 'react'
import type { GitProject, GitWork, Task } from '../../../shared/model.ts'
import { copy } from '../lib/copy.ts'
import { chief, git, iAm, makeBranch, myReview, nameFor, ownProjects, projectsIn, stand, sumGit } from '../lib/git.ts'
import { useStore } from '../lib/store.ts'
import { canWork } from '../lib/tasks.ts'
import { mod, world } from '../lib/world.ts'
import { Icon } from './icons.tsx'
import { ago, IconButton } from './kit.tsx'

/** Where a task stands in GitLab, in a word. */
export function GitChip({ t }: { t: Task }) {
  const w = chief(t)
  if (!w) return null
  const s = stand(w)
  return <span className={`git ${s.kind}`} data-tip={w.iid ? `!${w.iid}  ${w.title}` : w.branch}><Icon name={s.icon} size={13} />{s.word}</span>
}
/** On the card of a connected module: which project, and what waits or is broken in it. */
export function ProjectChip({ module }: { module: string }) {
  const own = ownProjects(module)
  const n = sumGit(module)
  return (
    <>
      <span className="git plain" data-tip={`Connected to ${own.map((p) => p.path).join(', ')}`}><Icon name="branch" size={13} />{own[0].name}{own.length > 1 && ` +${own.length - 1}`}</span>
      {n.review > 0 && <span className="git wait">{n.review} in review</span>}
      {n.failed > 0 && <span className="git bad">{n.failed} failed</span>}
    </>
  )
}
/** Beside the name of the module one is in. */
export function ProjectBadge({ at }: { at: string }) {
  useStore(git, (v) => v.projects)
  const [first, ...more] = projectsIn(at)
  if (!first) return null
  return <a className="badge" href={first.url} target="_blank" rel="noreferrer" data-tip={`${[first, ...more].map((p) => p.path).join(', ')}, connected${first.module !== at ? ` through “${mod(first.module)?.title ?? 'a module you can’t open'}”` : ''}`}><Icon name="branch" size={13} />{first.name}{more.length > 0 && ` +${more.length}`}</a>
}

const SAID = { waiting: 'hasn’t looked yet', seen: 'has commented', changes: 'asks for changes', approved: 'approved' } as const
const PIPE = { running: 'Checks are running', failed: 'Checks failed', passed: 'Checks passed' } as const

function Piece({ w }: { w: GitWork }) {
  const me = useStore(world, (v) => v.me)!
  // How the checks went has a line of its own here.
  const s = stand({ ...w, pipeline: null })
  const live = w.state === 'open' || w.state === 'draft'
  return (
    <li className="piece">
      <span className={`git ${s.kind}`}><Icon name={s.icon} size={13} />{s.word}</span>
      <a href={w.url} target="_blank" rel="noreferrer" data-tip={w.iid ? `${w.branch} into ${w.into}` : 'Open in GitLab'}>{w.iid ? <><small>!{w.iid}</small> {w.title}</> : w.branch}</a>
      {w.state === 'branch' && <IconButton icon="copy" label="Copy the command to switch to it" size={14} onClick={() => void copy(`git fetch && git switch ${w.branch}`, 'Command copied.')} />}
      {(live || (w.state === 'branch' && w.pipeline)) && (
        <ul>
          {w.pipeline && <li className={w.pipeline}><Icon name={w.pipeline === 'passed' ? 'check' : w.pipeline === 'failed' ? 'close' : 'clock'} size={14} />{w.pipelineUrl ? <a href={w.pipelineUrl} target="_blank" rel="noreferrer">{PIPE[w.pipeline]}</a> : PIPE[w.pipeline]}</li>}
          {live && w.reviews.map((r) => (
            <li key={r.username} className={`by-${r.said}`}>
              <Icon name={r.said === 'approved' ? 'check' : r.said === 'waiting' ? 'eye' : 'comment'} size={14} />
              <span data-tip={`@${r.username}`}>{r.me ? `You ${r.said === 'waiting' ? 'are asked to review' : r.said === 'seen' ? 'have commented' : r.said === 'changes' ? 'asked for changes' : 'approved'}` : `${r.name} ${SAID[r.said]}`}{r.said === 'waiting' && <small> · asked {ago(r.since)}</small>}</span>
              {me.gitlab && !me.gitlab.username && <button type="button" className="textlink" data-tip="Reviews you are asked for will show up in your queue" onClick={() => void iAm(r.username)}>That’s me</button>}
            </li>
          ))}
          {w.state === 'open' && !w.reviews.length && <li><Icon name="eye" size={14} /><span>Nobody is asked to review it yet</span></li>}
        </ul>
      )}
    </li>
  )
}

/** What GitLab has on a task, and the way to begin. Only where a project is connected. */
export function GitIn({ t }: { t: Task }) {
  useStore(git, (v) => v.projects)
  const projects = projectsIn(t.module)
  const [busy, setBusy] = useState(false)
  if (!projects.length) return null
  const going = t.git.some((w) => w.state !== 'merged' && w.state !== 'closed')
  // Someone let into this module only can't write to the project of the one around it.
  const free = canWork(t) ? projects.filter((p) => (mod(p.module)?.rank ?? 0) >= 2) : []
  const make = async (p: GitProject) => { setBusy(true); await makeBranch(t, p.id); setBusy(false) }
  return (
    <section className="gitlab">
      <h3>GitLab<button type="button" className="number" data-tip="Copy. A branch or merge request with this in its name belongs to this task" onClick={() => void copy(`rift-${t.n}`, `rift-${t.n} copied.`)}>rift-{t.n}</button></h3>
      {t.git.length > 0 && <ul>{t.git.map((w) => <Piece key={w.id} w={w} />)}</ul>}
      {!going && t.state !== 'done' && free.length > 0 && (
        <div className="row tight">
          {free.length < 4 ? free.map((p) => <button type="button" className="adding" key={p.id} disabled={busy} data-tip={nameFor(t)} onClick={() => void make(p)}><Icon name="branch" size={15} />Create branch{free.length > 1 && ` in ${p.name}`}</button>)
            : <select aria-label="Create a branch in" value="" disabled={busy} onChange={(e) => void make(free.find((p) => p.id === e.target.value)!)}><option value="" disabled>Create a branch in…</option>{free.map((p) => <option key={p.id} value={p.id}>{p.path}</option>)}</select>}
        </div>
      )}
      {!t.git.length && !free.length && <p className="hint">Nothing yet.</p>}
    </section>
  )
}
export const Asked = ({ t }: { t: Task }) => { const r = myReview(t); return r ? <small className="asked" data-tip="When you were asked to review it">{ago(r.since)}</small> : null }
