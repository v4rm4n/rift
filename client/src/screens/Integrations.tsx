import { useState } from 'react'
import type { GitConnection, GitPage } from '../../../shared/model.ts'
import { api } from '../lib/api.ts'
import { copy } from '../lib/copy.ts'
import { longDay } from '../lib/days.ts'
import { git, iAm, loadGit, projectsIn } from '../lib/git.ts'
import { useLoad } from '../lib/load.ts'
import { go } from '../lib/nav.ts'
import { ask, oops, say } from '../lib/notes.ts'
import { DEMO } from '../lib/site.ts'
import { useStore } from '../lib/store.ts'
import { homeId } from '../lib/session.ts'
import { mod, pathTo, world } from '../lib/world.ts'
import { BrandLogo, type Brand } from '../ui/brands.tsx'
import { Icon } from '../ui/icons.tsx'
import { ago, Button, Card, IconButton, NeedsServer } from '../ui/kit.tsx'
import { Picker } from '../ui/Picker.tsx'

const LATER: { brand: Brand; name: string; about: string }[] = [
  { brand: 'github', name: 'GitHub', about: 'Tasks that follow branches and pull requests.' },
  { brand: 'calendar', name: 'Google Calendar', about: 'Dates of your tasks beside your meetings.' },
  { brand: 'drive', name: 'Google Drive', about: 'Files on the canvas that stay up to date.' },
  { brand: 'figma', name: 'Figma', about: 'Designs on the canvas, next to the work.' },
  { brand: 'notion', name: 'Notion', about: 'Pages brought over as Riftdocs.' },
  { brand: 'sentry', name: 'Sentry', about: 'Errors turned into tasks.' },
]

/** Everything Rift works together with. Each has a page of its own, and nothing about it is set up anywhere else. */
export function Integrations({ which }: { which?: string }) {
  const [s, load] = useLoad<GitPage>('/integrations/gitlab')
  if (which === 'gitlab') return <GitLab s={s} load={load} />
  const n = s?.links.length ?? 0
  const broken = s?.links.filter((l) => l.problem).length ?? 0
  return (
    <>
      <h1>Integrations</h1>
      <button type="button" className="card integration" onClick={() => go('/settings/integrations/gitlab')}>
        <BrandLogo name="gitlab" size={38} />
        <span className="grow"><b>GitLab</b><small>Tasks move by themselves as the code does, and reviews land in people’s queues.</small></span>
        {DEMO ? <span className="badge needs"><Icon name="globe" size={13} />Needs a server</span> : s && <span className={`badge ${broken ? 'bad' : s.on ? 'good' : ''}`}>{broken ? `${broken} not updating` : !s.on ? 'Off' : n ? `${n} ${n === 1 ? 'project' : 'projects'}` : 'Ready to connect'}</span>}
        <Icon name="right" size={18} />
      </button>
      <h2 className="soon">Coming soon</h2>
      <ul className="later">
        {LATER.map((l) => <li key={l.brand}><BrandLogo name={l.brand} /><div><b>{l.name}</b><small>{l.about}</small></div><span className="badge">Coming soon</span></li>)}
      </ul>
    </>
  )
}

function GitLab({ s, load }: { s: GitPage | null | undefined; load: () => void }) {
  return (
    <>
      <button type="button" className="textlink up" onClick={() => go('/settings/integrations')}><Icon name="left" size={15} />Integrations</button>
      <h1 className="branded"><BrandLogo name="gitlab" size={34} />GitLab</h1>
      {DEMO ? <NeedsServer title="Connecting a project">GitLab and Rift talk to each other directly, so Rift has to be somewhere GitLab can find it. In your own Rift, the steps for turning this on are here.</NeedsServer> : s && (s.on ? <><Projects s={s} load={load} /><You /></> : <TurnOn why={s.why} />)}
      <Card title="What it does">
        <ul className="does">
          <li><Icon name="branch" size={17} /><span>Every task can have a branch, named after it: rift-142-login-page.</span></li>
          <li><Icon name="play" size={17} /><span>The first push puts the task in progress. Merging finishes it.</span></li>
          <li><Icon name="eye" size={17} /><span>Whoever is asked for a review finds it on top of their queue.</span></li>
          <li><Icon name="close" size={17} /><span>When checks fail, the person on the task hears about it, and nobody else.</span></li>
        </ul>
      </Card>
    </>
  )
}

const newKey = () => [...crypto.getRandomValues(new Uint8Array(32))].map((b) => b.toString(16).padStart(2, '0')).join('')
const WHY = {
  none: 'GitLab is off, because this Rift has no key for it yet.',
  short: 'GitLab is off, because RIFT_GITLAB_KEY is shorter than 16 characters.',
  address: 'GitLab is off, because RIFT_GITLAB_URL is not a web address such as https://gitlab.example.com.',
}
/** What is missing, for those who can do something about it. */
function TurnOn({ why }: { why: GitPage['why'] }) {
  const [key] = useState(newKey)
  const [own, setOwn] = useState('')
  if (!why) return <Card title="Off for now" note="Whoever runs this Rift can turn GitLab on. Ask an admin: they find the steps on this same page." />
  const url = own.trim().replace(/\/+$/, '')
  // With only the address wrong, the key that is there has to stay.
  const lines = [...(why === 'address' ? [] : [`RIFT_GITLAB_KEY=${key}`]), `RIFT_GITLAB_URL=${url && !/^https?:\/\//.test(url) ? `https://${url}` : url}`].join('\n')
  return (
    <Card title="Turn it on" note={`${WHY[why]} This is done once, on the machine Rift runs on.`}>
      <ol className="steps">
        <li>
          <span>Using a GitLab of your own? Write its address. Leave this empty for gitlab.com.</span>
          <label className="field">Address<input value={own} placeholder="https://gitlab.example.com" maxLength={300} onChange={(e) => setOwn(e.target.value)} /></label>
        </li>
        <li>
          <span>Put this in the file <b>.env</b>, next to compose.yaml, in place of lines there with the same names.</span>
          <div className="row"><pre className="grow">{lines}</pre><Button icon="copy" onClick={() => void copy(lines, 'Copied.')}>Copy</Button></div>
          {why !== 'address' && <small>The key is not something GitLab gives you. Your browser just made this one up for you, and it isn’t kept anywhere. Rift uses it to lock away the access tokens you enter later. Leave it as it is from then on, and keep a copy with your backups.</small>}
        </li>
        <li>
          <span>Start Rift again, so that it reads the file, with the command you always use:</span>
          <pre>docker compose up -d</pre>
          <small>On a server with Rift’s own Caddy: docker compose --profile prod up -d</small>
        </li>
        <li><span>Load this page again. The place to connect projects is here then.</span></li>
      </ol>
    </Card>
  )
}

type Form = { module: string; project: string; token: string; agreed: boolean; notes: boolean; /** Only the token is new. */ again?: boolean }
const where = (id: string) => pathTo(id).map((p) => p.title).join(' / ')

/** Which projects are connected, and to which modules. */
function Projects({ s, load }: { s: GitPage; load: () => void }) {
  const me = useStore(world, (v) => v.me)!
  const tree = useStore(world, (v) => v.tree)
  useStore(git, (v) => v.projects)
  const [form, setForm] = useState<Form | null>(null)
  const [busy, setBusy] = useState(false)
  const host = me.gitlab!.url
  const site = new URL(host).host
  const mine = tree.filter((m) => m.rank === 4 && m.id !== homeId())
  const start = (more: Partial<Form> = {}) => setForm({ module: mine.length === 1 ? mine[0].id : '', project: '', token: '', agreed: false, notes: true, ...more })
  const connect = async () => {
    setBusy(true)
    try {
      const { module, project, token, agreed, notes } = form!
      const l = await api.post<GitConnection>(`/modules/${module}/git`, { project, token, agreed, notes })
      setForm(null)
      say(`${l.name} is connected to “${mod(module)?.title}”.`)
      load()
      void loadGit()
    } catch (e) { oops(e) }
    setBusy(false)
  }
  const cut = async (l: GitConnection) => {
    if ((await ask({ title: `Disconnect ${l.name}?`, body: 'Tasks stay as they are. What they show from GitLab goes, and the access token is deleted here. Delete it in GitLab too.', yes: 'Disconnect', danger: true })) === null) return
    await api.del(`/git/${l.id}`).then(() => { load(); void loadGit() }).catch(oops)
  }
  const above = form?.module ? projectsIn(form.module).filter((p) => p.module !== form.module) : []
  return (
    <Card title="Projects" note={`Each project belongs to a module. The tasks in that module, and in what is nested in it, follow it. This Rift works with ${site}.`}
      action={mine.length > 0 && !form && <Button kind={s.links.length ? undefined : 'main'} icon="plus" onClick={() => start()}>Connect a project</Button>}>
      {s.links.length > 0 && <div className="table">{s.links.map((l) => {
        const owner = mod(l.module)?.rank === 4
        return (
          <div className="person" key={l.id}>
            <Icon name="branch" size={18} />
            <span className="grow">
              <span className="pair"><a className="textlink" href={l.url} target="_blank" rel="noreferrer">{l.path}</a> in <button type="button" className="textlink" onClick={() => go(`/m/${l.module}`)}>{where(l.module)}</button></span>
              {l.problem ? <small className="error">{l.problem}</small> : <small>{l.live ? `GitLab tells Rift at once${l.heardAt ? `, last ${ago(l.heardAt)}` : ''}` : `Rift asks every minute${l.syncedAt ? `, last ${ago(l.syncedAt)}` : ''}`}. Connected by {l.mine ? 'you' : l.by}{l.until && `, token runs out on ${longDay(l.until)}`}.</small>}</span>
            {(owner || l.mine) && <><IconButton icon="sync" label="Check now" size={16} onClick={() => void api.post<GitConnection>(`/git/${l.id}/check`).then((r) => { load(); if (!r.problem) say('Up to date.') }).catch(oops)} />
              {owner && <Button kind="quiet" onClick={() => start({ module: l.module, project: l.path, notes: l.notes, again: true })}>New token</Button>}<Button kind="danger" onClick={() => void cut(l)}>Disconnect</Button></>}
          </div>
        )
      })}</div>}
      {!s.links.length && !form && <p className="hint">{mine.length ? 'Nothing is connected yet.' : 'Nothing is connected in the modules you can open. Only an owner of a module can connect a project to it.'}</p>}
      {form && (
        <form className="connect" onSubmit={(e) => { e.preventDefault(); void connect() }}>
          {form.again ? <p>A new token for <b>{form.project}</b> in <b>{where(form.module)}</b></p> : (
            <div className="row">
              <Picker named className="grow" label="Module" value={form.module} items={mine.map((m) => ({ id: m.id, label: m.title, hint: pathTo(m.id).slice(0, -1).map((p) => p.title).join(' / ') }))} empty="You own no module by that name." onPick={(module) => setForm({ ...form, module })} />
              <label className="field grow">Project<input value={form.project} placeholder={`acme/website, or its address on ${site}`} maxLength={500} onChange={(e) => setForm({ ...form, project: e.target.value })} /></label>
            </div>
          )}
          {!form.again && above.length > 0 && <p className="hint">Tasks in there already follow {above.map((p) => p.path).join(', ')}, connected further up. What you connect here counts instead.</p>}
          <label className="field">Access token<input type="password" autoComplete="off" value={form.token} placeholder="glpat-…" maxLength={500} onChange={(e) => setForm({ ...form, token: e.target.value })} /></label>
          <p className="hint">This one does come from GitLab. Open the project there, then Settings, Access tokens, and add one with the role Maintainer and the scope <b>api</b>. Where that page isn’t offered, make a <a className="textlink" href={`${host}/-/user_settings/personal_access_tokens`} target="_blank" rel="noreferrer">personal one</a>. With only <b>read_api</b> tasks still move, but Rift can’t make branches and asks GitLab every minute instead of being told. Rift keeps the token encrypted and never shows it again.</p>
          <label className="tick"><input type="checkbox" checked={form.notes} onChange={(e) => setForm({ ...form, notes: e.target.checked })} />Leave a link to the task in each merge request</label>
          <label className="tick"><input type="checkbox" checked={form.agreed} onChange={(e) => setForm({ ...form, agreed: e.target.checked })} />Everyone with a role in this module, and in what is nested in it, may see branch names, titles of merge requests, reviewers and whether checks passed</label>
          <div className="row end"><Button kind="quiet" onClick={() => setForm(null)}>Cancel</Button><Button kind="main" type="submit" disabled={busy || !form.module || !form.project.trim() || !form.token.trim() || !form.agreed}>{busy ? 'Asking GitLab…' : 'Connect'}</Button></div>
        </form>
      )}
    </Card>
  )
}

/** Who somebody is in GitLab. */
function You() {
  const me = useStore(world, (v) => v.me)!
  const now = me.gitlab?.username ?? ''
  const [name, setName] = useState(now)
  return (
    <Card title="You in GitLab" note="When someone asks you there to review something that is a task here, it shows up in your queue. This gives nobody access to anything.">
      <form className="row" onSubmit={(e) => { e.preventDefault(); void iAm(name.trim()) }}>
        <label className="field grow">Username<input value={name} placeholder="asha.rao" maxLength={255} onChange={(e) => setName(e.target.value)} /></label>
        <Button type="submit" kind="main" disabled={name.trim().replace(/^@/, '').toLowerCase() === now}>Save</Button>
      </form>
    </Card>
  )
}
