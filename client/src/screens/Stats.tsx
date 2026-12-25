import { useEffect, useState } from 'react'
import { api } from '../lib/api.ts'
import { useLoad } from '../lib/load.ts'
import { oops, say } from '../lib/notes.ts'
import { ago, Avatar, Button, Card, Segments } from '../ui/kit.tsx'
import type { Controls } from './Limits.tsx'

type Data = {
  uptime: number; memory: number; loopDelay: number; p50: number; p95: number
  errors: { at: number; where: string; message: string; n: number }[]
  minutes: { at: number; requests: number; errors: number; messages: number; online: number }[]
  totals: { users: number; guests: number; modules: number; links: number; objects: number; images: number }
  storage: { total: number; drawings: number; pictures: number; history: number; days: { day: string; total: number }[] }
  days: { day: string; people: number; edits: number }[]
  recent: { id: number; at: string; kind: string; who: string | null; guest: boolean; detail: string | null; n: number }[]
  online: { id: string; name: string; guest: boolean; modules: number }[]
}

const bytes = (n: number) => (n > 1e9 ? `${(n / 1e9).toFixed(1)} GB` : n > 1e6 ? `${(n / 1e6).toFixed(1)} MB` : `${Math.round(n / 1e3)} KB`)
const span = (s: number) => (s > 172800 ? `${Math.floor(s / 86400)} days` : s > 7200 ? `${Math.floor(s / 3600)} hours` : `${Math.max(1, Math.floor(s / 60))} min`)
const WORDS: Record<string, string> = {
  'sign-in': 'signed in', 'sign-in-failed': 'failed to sign in', 'sign-out': 'signed out', guest: 'joined through a link', module: 'made a module', edit: 'worked in a module',
  trash: 'moved a module to the trash', delete: 'deleted a module for good', share: 'changed who can see a module', accept: 'accepted a shared module', link: 'changed a public link', export: 'exported a module', import: 'imported a module',
  'user-added': 'added', 'user-invited': 'invited', 'user-joined': 'joined with a new account', 'user-off': 'deactivated', 'user-on': 'reactivated', 'password-reset': 'started a password reset for', 'password-chosen': 'chose a new password',
  comment: 'wrote a comment', 'invite-asked': 'asked for someone to be invited',   snapshot: 'took a snapshot', sync: 'synced a snapshot', contribute: 'offered changes', merge: 'merged changes', detach: 'moved a module out', private: 'made a module private', unprivate: 'made a module follow its parent again',
}

/** Health and usage, refreshed while the page is open. */
export function Stats() {
  const [d, setD] = useState<Data | null>(null)
  const [stale, setStale] = useState(false)
  useEffect(() => {
    const load = () => { if (!document.hidden) api.get<Data>('/admin/stats').then((v) => { setD(v); setStale(false) }).catch(() => setStale(true)) }
    load()
    const t = setInterval(load, 5000)
    return () => clearInterval(t)
  }, [])
  if (!d) return null
  const slow = d.p95 > 400 || d.loopDelay > 60
  const failing = d.minutes.slice(-10).some((x) => x.errors)
  const time = (at: number) => new Date(at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
  const day = (s: string) => new Date(`${s}T12:00`).toLocaleDateString([], { day: 'numeric', month: 'short' })
  return (
    <>
      <Card title={stale ? 'Not answering' : failing ? 'Running, with errors' : slow ? 'Running slowly' : 'Running well'} note={`Up for ${span(d.uptime)}. This page refreshes every 5 seconds.`}>
        <div className="tiles">
          <Tile name="Online now" value={d.online.length} />
          <Tile name="Usual response" value={`${d.p50.toFixed(d.p50 < 10 ? 1 : 0)} ms`} />
          <Tile name="Slowest 5%" value={`${d.p95.toFixed(0)} ms`} />
          <Tile name="Server lag" value={`${d.loopDelay.toFixed(1)} ms`} />
          <Tile name="Memory" value={bytes(d.memory)} />
          <Tile name="Storage" value={bytes(d.storage.total)} />
        </div>
        {d.online.length > 0 && <div className="row wrap">{d.online.map((p) => <span key={p.id} className="chip"><Avatar name={p.name} color="var(--blue)" size={20} guest={p.guest} /><span>{p.name}{p.guest && ' (guest)'}</span></span>)}</div>}
      </Card>
      <div className="two">
        <Card title="Live edits per minute" note="Sync messages, last hour"><Bars data={d.minutes.map((x) => ({ at: time(x.at), v: x.messages }))} /></Card>
        <Card title="Requests per minute" note="Last hour"><Bars data={d.minutes.map((x) => ({ at: time(x.at), v: x.requests }))} /></Card>
        <Card title="People active per day" note="Last 14 days"><Bars data={d.days.map((x) => ({ at: day(x.day), v: x.people }))} /></Card>
        <Card title="Work sessions per day" note="Someone drawing in a module, counted every 10 minutes"><Bars data={d.days.map((x) => ({ at: day(x.day), v: x.edits }))} /></Card>
      </div>
      <Storage s={d.storage} day={day} />
      <Card title="Totals">
        <div className="tiles">
          <Tile name="People" value={d.totals.users} /><Tile name="Guests, 30 days" value={d.totals.guests} /><Tile name="Modules" value={d.totals.modules} /><Tile name="Public links" value={d.totals.links} />
          <Tile name="Objects drawn" value={d.totals.objects.toLocaleString()} /><Tile name="Pictures" value={d.totals.images.toLocaleString()} />
        </div>
      </Card>
      {d.errors.length > 0 && <Card title="Recent errors"><ul className="log bad">{d.errors.map((e, i) => <li key={i}><time>{time(e.at)}</time><span><b>{e.where}</b> {e.message}{times(e.n)}</span></li>)}</ul></Card>}
      <Card title="Activity" note="What happened and who did it. Module contents and titles aren't shown.">
        <ul className="log">{d.recent.map((e) => <li key={e.id}><time>{ago(+new Date(e.at))}</time><span><b>{e.who ?? 'Someone'}{e.guest && ' (guest)'}</b> {WORDS[e.kind] ?? e.kind}{e.detail && ` ${e.detail}`}{times(e.n)}</span></li>)}</ul>
        <Keep />
      </Card>
    </>
  )
}

const times = (n: number) => n > 1 && <small> × {n.toLocaleString()}</small>

/** How much of the activity is written down, and for how long. */
function Keep() {
  const [c, load] = useLoad<Controls>('/admin/controls')
  const [days, setDays] = useState('')
  useEffect(() => { if (c) setDays(String(c.days)) }, [c])
  if (!c) return null
  const put = (v: Partial<Controls>) => void api.put('/admin/controls', v).then(() => { load(); say('Saved.') }).catch(oops)
  return (
    <form className="row wrap keep" onSubmit={(e) => { e.preventDefault(); put({ days: +days }) }}>
      <Segments label="What to keep" value={c.log} onChange={(log) => put({ log })} options={[{ value: 'all', label: 'Everything' }, { value: 'important', label: 'Accounts and sign-in trouble only' }]} />
      <label className="tick">Keep for<input type="number" required min={1} max={3650} step={1} value={days} onChange={(e) => setDays(e.target.value)} />days</label>
      {days !== String(c.days) && <Button type="submit" kind="main">Save</Button>}
      <p className="hint">The same thing within ten minutes is one line with a count. The charts above count everything either way.</p>
    </form>
  )
}

/** What takes up room, and how that changes from day to day. */
function Storage({ s, day }: { s: Data['storage']; day: (s: string) => string }) {
  const parts = [
    { name: 'Drawings', n: s.drawings, c: 'var(--blue)' }, { name: 'Pictures', n: s.pictures, c: 'var(--orange)' }, { name: 'Saved versions', n: s.history, c: 'var(--green)' },
    { name: 'The database itself, accounts and comments', n: Math.max(0, s.total - s.drawings - s.pictures - s.history), c: 'var(--gray)' },
  ]
  const [first, last] = [s.days[0], s.days.at(-1)]
  const by = last && first ? last.total - first.total : 0
  return (
    <Card title={`${bytes(s.total)} of storage`} note="Everything Rift keeps is in its database, pictures included.">
      <div className="split" role="img" aria-label={parts.map((p) => `${p.name} ${bytes(p.n)}`).join(', ')}>{parts.map((p) => <i key={p.name} style={{ flexGrow: p.n / s.total, background: p.c }} />)}</div>
      <dl className="shares">{parts.map((p) => <div key={p.name}><dt><i style={{ background: p.c }} />{p.name}</dt><dd>{bytes(p.n)}</dd></div>)}</dl>
      {s.days.length > 1
        ? <><p>{Math.abs(by) < 5e4 ? 'About the same' : `${bytes(Math.abs(by))} ${by > 0 ? 'more' : 'less'}`} than on {day(first.day)}.</p><Bars data={s.days.map((x) => ({ at: day(x.day), v: x.total }))} say={bytes} /></>
        : <small>Rift measured this for the first time today. How it grows shows here from tomorrow.</small>}
    </Card>
  )
}

const Tile = ({ name, value }: { name: string; value: string | number }) => <div className="tile"><span>{name}</span><strong>{value}</strong></div>

/** One series, one colour. Hover or focus a column for its exact value. */
function Bars({ data, say = (n) => n.toLocaleString() }: { data: { at: string; v: number }[]; say?: (n: number) => string }) {
  const [on, setOn] = useState<number | null>(null)
  const max = Math.max(1, ...data.map((d) => d.v))
  const nice = max > 1e6 ? Math.ceil(max / 10 ** Math.floor(Math.log10(max))) * 10 ** Math.floor(Math.log10(max)) : [1, 2, 5, 10, 20, 50, 100, 200, 500, 1000, 2000, 5000, 1e4, 2e4, 5e4, 1e5, 1e6].find((n) => n >= max) ?? max
  return (
    <figure className="bars" onPointerLeave={() => setOn(null)} aria-label={`Highest ${say(max)}, latest ${say(data.at(-1)?.v ?? 0)}`} role="img">
      <div className="plot">
        <span className="axis top">{say(nice)}</span>
        {data.map((d, i) => (
          <i key={i} className={on === i ? 'on' : ''} onPointerEnter={() => setOn(i)}><b style={{ height: `${(d.v / nice) * 100}%`, minHeight: d.v ? 2 : 0 }} /></i>
        ))}
        {on !== null && <output style={{ left: `${Math.min(86, Math.max(8, ((on + 0.5) / data.length) * 100))}%` }}><strong>{say(data[on].v)}</strong> {data[on].at}</output>}
      </div>
      <figcaption><span>{data[0]?.at}</span><span>{data.at(-1)?.at}</span></figcaption>
    </figure>
  )
}
