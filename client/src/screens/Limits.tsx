import { useEffect, useState } from 'react'
import { PICTURE_MAX, USUAL_LIMITS, VIDEO_MAX, sayBytes, type LimitKey, type Limits, type Used } from '../../../shared/model.ts'
import { api } from '../lib/api.ts'
import { ask, oops, say } from '../lib/notes.ts'
import { useLoad } from '../lib/load.ts'
import { paint } from '../engine/theme.ts'
import { Avatar, Button, Card, Dialog, IconButton } from '../ui/kit.tsx'
import { Picker } from '../ui/Picker.tsx'
import { count, Sift } from '../ui/Pick.tsx'

const KINDS: { key: LimitKey; name: string; unit: string; per: number; most?: number; start: number }[] = [
  { key: 'storage', name: 'Space', unit: 'GB', per: 1e9, start: 5 },
  { key: 'modules', name: 'Modules', unit: 'modules', per: 1, start: 200 },
  { key: 'links', name: 'Public links', unit: 'links', per: 1, start: 20 },
  { key: 'picture', name: 'Size of one picture', unit: 'MB', per: 1e6, most: PICTURE_MAX / 1e6, start: 10 },
  { key: 'video', name: 'Size of one video', unit: 'MB', per: 1e6, most: VIDEO_MAX / 1e6, start: 100 },
]
type Own = Partial<Limits>
type Draft = Record<LimitKey, { how: 'usual' | 'none' | 'set'; n: string }>

const draftOf = (own: Own) => Object.fromEntries(KINDS.map((k) => {
  const v = own[k.key]
  return [k.key, { how: v == null ? (v === null ? 'none' : 'usual') : 'set', n: String(v == null ? k.start : v / k.per) }]
})) as Draft

/** The limits, for everyone (`top`) or as exceptions for one person or team. */
function LimitForm({ own, top = false, save }: { own: Own; top?: boolean; save: (rules: Record<string, number | null | 'inherit'>) => Promise<unknown> }) {
  const [d, setD] = useState(() => draftOf(own))
  const key = JSON.stringify(own)
  useEffect(() => setD(draftOf(JSON.parse(key))), [key])
  const dirty = JSON.stringify(d) !== JSON.stringify(draftOf(own))
  return (
    <form className="limits" onSubmit={(e) => {
      e.preventDefault()
      void save(Object.fromEntries(KINDS.map((k) => { const x = d[k.key]; return [k.key, x.how === 'set' ? Math.round(+x.n * k.per) : x.how === 'none' ? null : 'inherit'] }))).then(() => say('Limits saved.')).catch(oops)
    }}>
      {KINDS.map((k) => {
        const x = d[k.key]
        const put = (v: Partial<typeof x>) => setD({ ...d, [k.key]: { ...x, ...v } })
        return (
          <div key={k.key}>
            <span className="grow">{k.name}</span>
            <select aria-label={k.name} value={x.how} onChange={(e) => put({ how: e.target.value as typeof x.how })}>
              <option value="usual">{top ? `Default: ${USUAL_LIMITS[k.key] === null ? 'no limit' : k.per > 1 ? sayBytes(USUAL_LIMITS[k.key]!) : USUAL_LIMITS[k.key]}` : 'As for everyone'}</option>
              <option value="none">{k.most ? `Up to ${sayBytes(k.most * k.per)}` : 'No limit'}</option>
              <option value="set">Limit to</option>
            </select>
            <span className="put">{x.how === 'set' && <><input type="number" aria-label={`${k.name}, in ${k.unit}`} required min={k.key === 'picture' ? 0.1 : 0} max={k.most} step={k.per > 1 ? 'any' : 1} value={x.n} onChange={(e) => put({ n: e.target.value })} /><small>{k.unit}</small></>}</span>
          </div>
        )
      })}
      <div className="row end"><Button type="submit" kind="main" disabled={!dirty}>Save</Button></div>
    </form>
  )
}

/** How full something is. Turns to a warning near the end, in words too. */
export function Meter({ used, of }: { used: number; of: number }) {
  const part = of ? used / of : 1
  return <span className={`meter ${part >= 1 ? 'full' : part >= 0.9 ? 'near' : ''}`} role="img" aria-label={`${Math.round(part * 100)}% used`}><i style={{ width: `${Math.min(100, part * 100)}%` }} /></span>
}

/** Everyone's own view of what they use. */
export function YourSpace() {
  const [d] = useLoad<{ used: Used; limits: Limits }>('/usage')
  if (!d) return null
  const { used, limits } = d
  const cap = limits.storage
  const rest = [
    limits.modules !== null ? `${used.modules} of ${limits.modules} modules` : count(used.modules, 'module'),
    limits.links !== null ? `${used.links} of ${limits.links} public links` : used.links > 0 && count(used.links, 'public link'),
  ].filter(Boolean).join(', ')
  return (
    <Card title="Your space" note={`${cap === null ? sayBytes(used.bytes) : `${sayBytes(used.bytes)} of ${sayBytes(cap)}`} in ${rest}. That covers drawings, pictures, videos and saved versions, in the trash too.`}>
      {cap !== null && <Meter used={used.bytes} of={cap} />}
      {cap !== null && used.bytes >= cap * 0.9 && <p className="hint">{used.bytes >= cap ? 'It is full. You can still draw, but not add pictures, videos, modules or saved versions.' : 'It is nearly full.'} To make room, empty the trash, or delete modules and saved versions you no longer need.</p>}
    </Card>
  )
}

type Row = Used & { id: string; name: string; email: string; cap: number | null; own: Own }

/** For admins: what people may use, and how much of it they do. */
export function LimitsAdmin() {
  const [rules, loadRules] = useLoad<{ all: Own }>('/admin/limits')
  const [find, setFind] = useState('')
  const [q, setQ] = useState('')
  useEffect(() => { const t = setTimeout(() => setQ(find.trim()), 250); return () => clearTimeout(t) }, [find])
  const [people, load] = useLoad<Row[]>(`/admin/usage?q=${encodeURIComponent(q)}`)
  const [open, setOpen] = useState<Row | null>(null)
  if (!rules) return null
  return (
    <>
      <Card title="For each person" note="A limit stops new pictures, videos, modules, copies, saved versions and links. It never stops anyone from drawing, and never deletes anything. Pictures over the limit are made smaller on their way in. To keep videos out, limit them to 0. The defaults suit a small server.">
        <LimitForm top own={rules.all} save={(r) => api.put('/admin/limits', r).then(() => { loadRules(); load() })} />
      </Card>
      <Seats />
      <Card title="What people use" note="Most space first, measured every hour. A shared module counts for one of its owners, the one who made it if they still own it. You see amounts, never which modules they are.">
        <Sift what="Find someone" find={find} setFind={setFind} />
        <div className="table">
          {people?.map((p) => (
            <div key={p.id} className="person">
              <Avatar name={p.name} color={paint('gray')} />
              <span className="grow">{p.name}<small>{p.email}</small></span>
              {p.cap !== null && <Meter used={p.bytes} of={p.cap} />}
              <small className="meta">{sayBytes(p.bytes)}{p.cap !== null && ` of ${sayBytes(p.cap)}`}<br />{count(p.modules, 'module')}{p.links > 0 && `, ${count(p.links, 'link')}`}</small>
              {Object.keys(p.own).length > 0 && <span className="badge">Own limits</span>}
              <Button kind="quiet" onClick={() => setOpen(p)}>Change</Button>
            </div>
          ))}
          {people && !people.length && <p className="hint">Nobody matches.</p>}
        </div>
        {people?.length === 100 && <p className="hint">These are the first 100. Search to find others.</p>}
      </Card>
      {open && (
        <Dialog title={`Limits for ${open.name}`} close={() => setOpen(null)}>
          <LimitForm own={open.own} save={(r) => api.put(`/admin/usage/${open.id}`, r).then(() => { setOpen(null); load() })} />
        </Dialog>
      )}
    </>
  )
}

export type Controls = { log: 'all' | 'important'; days: number; people: number | null; price: number | null; currency: string }

function Seats() {
  const [c, load] = useLoad<Controls>('/admin/controls')
  const [n, setN] = useState('')
  useEffect(() => { if (c) setN(c.people === null ? '' : String(c.people)) }, [c])
  if (!c) return null
  return (
    <Card title="People on this Rift" note="How many can have an active account. Empty means no limit. Those who are here already always stay.">
      <form className="row" onSubmit={(e) => { e.preventDefault(); void api.put('/admin/controls', { people: n ? +n : null }).then(() => { load(); say('Saved.') }).catch(oops) }}>
        <label className="field">At most<input type="number" min={1} step={1} value={n} placeholder="No limit" onChange={(e) => setN(e.target.value)} /></label>
        <Button type="submit" kind="main" disabled={n === (c.people === null ? '' : String(c.people))}>Save</Button>
      </form>
    </Card>
  )
}

type Team = { id: string; slug: string; name: string; seats: number | null; people: number; bytes: number; own: Own }
type Mate = { id: string; name: string; email: string; lead: boolean; bytes: number; modules: number }
const money = (n: number, currency: string) => { try { return new Intl.NumberFormat(undefined, { style: 'currency', currency }).format(n) } catch { return `${n} ${currency}` } }

/** For admins, where Rift has teams: who is billed for whom. */
export function AccountsAdmin() {
  const [d, load] = useLoad<{ price: number | null; currency: string; alone: number; teams: Team[] }>('/admin/teams')
  const [form, setForm] = useState({ name: '', slug: '', seats: '' })
  const [price, setPrice] = useState({ price: '', currency: 'USD' })
  const [open, setOpen] = useState<string | null>(null)
  useEffect(() => { if (d) setPrice({ price: d.price === null ? '' : String(d.price), currency: d.currency }) }, [d])
  if (!d) return null
  const cost = (n: number) => (d.price === null ? '' : `, ${money(n * d.price, d.currency)} a month`)
  const team = d.teams.find((t) => t.id === open)
  return (
    <>
      <Card title="Price" note="For each active person and month. Teams and individuals pay the same. Rift only does the sums for now: nobody is charged and nobody else sees this.">
        <form className="row" onSubmit={(e) => { e.preventDefault(); void api.put('/admin/controls', { price: price.price === '' ? null : +price.price, currency: price.currency.toUpperCase() }).then(() => { load(); say('Price saved.') }).catch(oops) }}>
          <label className="field">Per person<input type="number" min={0} step="0.01" value={price.price} placeholder="Not set" onChange={(e) => setPrice({ ...price, price: e.target.value })} /></label>
          <label className="field">Currency<input value={price.currency} maxLength={3} pattern="[A-Za-z]{3}" onChange={(e) => setPrice({ ...price, currency: e.target.value })} /></label>
          <Button type="submit" kind="main">Save</Button>
        </form>
      </Card>
      <Card title="New team" note="People in a team find each other by name. Everyone else is found only by their whole email address.">
        <form className="row" onSubmit={(e) => { e.preventDefault(); void api.post('/admin/teams', { name: form.name, slug: form.slug, seats: form.seats ? +form.seats : null }).then((r) => { setForm({ name: '', slug: '', seats: '' }); load(); setOpen(r.id) }).catch(oops) }}>
          <label className="field grow">Name<input required maxLength={80} value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value, slug: form.slug === slugFor(form.name) ? slugFor(e.target.value) : form.slug })} /></label>
          <label className="field grow">Short name<input required maxLength={40} value={form.slug} onChange={(e) => setForm({ ...form, slug: e.target.value })} /></label>
          <label className="field">Seats<input type="number" min={1} step={1} value={form.seats} placeholder="No limit" onChange={(e) => setForm({ ...form, seats: e.target.value })} /></label>
          <Button type="submit" kind="main" icon="plus">Add</Button>
        </form>
      </Card>
      <Card title="Accounts" note={`${count(d.alone, 'individual')}${cost(d.alone)}`}>
        <div className="table">
          {d.teams.map((t) => (
            <button type="button" key={t.id} onClick={() => setOpen(t.id)}>
              <Avatar name={t.name} color={paint('blue')} />
              <span className="grow">{t.name}<small>{t.slug}</small></span>
              <small className="meta">{t.people}{t.seats !== null && ` of ${t.seats}`} {t.people === 1 && t.seats === null ? 'person' : 'people'}{cost(t.people)}<br />{sayBytes(t.bytes)}</small>
            </button>
          ))}
          {!d.teams.length && <p className="hint">No teams yet.</p>}
        </div>
      </Card>
      {team && <TeamCard key={team.id} team={team} load={load} close={() => setOpen(null)} />}
    </>
  )
}
const slugFor = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40)

function TeamCard({ team, load, close }: { team: Team; load: () => void; close: () => void }) {
  const [people, again] = useLoad<Mate[]>(`/admin/teams/${team.id}/people`)
  const [all] = useLoad<{ id: string; name: string; email: string; off: boolean }[]>('/admin/users')
  const [seats, setSeats] = useState(team.seats === null ? '' : String(team.seats))
  const done = () => { again(); load() }
  const at = `/admin/teams/${team.id}`
  const here = new Set(people?.map((p) => p.id))
  return (
    <Dialog title={team.name} close={close} className="wide">
      <form className="row" onSubmit={(e) => { e.preventDefault(); void api.patch(at, { seats: seats ? +seats : null }).then(() => { load(); say('Saved.') }).catch(oops) }}>
        <label className="field grow">Seats<input type="number" min={1} step={1} value={seats} placeholder="No limit" onChange={(e) => setSeats(e.target.value)} /></label>
        <Button type="submit">Save</Button>
        <Button kind="danger" onClick={async () => { if ((await ask({ title: `Remove ${team.name}?`, body: 'The people stay, as individuals, with everything they have.', yes: 'Remove the team', danger: true })) !== null) void api.del(at).then(() => { close(); load() }).catch(oops) }}>Remove team</Button>
      </form>
      <div className="table">
        {people?.map((p) => (
          <div key={p.id} className="person">
            <span className="grow">{p.name}<small>{p.email}</small></span>
            <small className="meta">{sayBytes(p.bytes)}</small>
            <label className="tick"><input type="checkbox" checked={p.lead} onChange={(e) => void api.put(`${at}/people/${p.id}`, { lead: e.target.checked }).then(done).catch(oops)} />Lead</label>
            <IconButton icon="close" size={16} label={`Take ${p.name} out of the team`} onClick={() => void api.del(`${at}/people/${p.id}`).then(done).catch(oops)} />
          </div>
        ))}
      </div>
      <Picker named label="Add someone" value="" items={(all ?? []).filter((u) => !u.off && !here.has(u.id)).map((u) => ({ id: u.id, label: u.name, hint: u.email }))} placeholder="Type a name or email" onPick={(id) => void api.put(`${at}/people/${id}`, {}).then(done).catch(oops)} />
      <h3>Limits for each person in it</h3>
      <LimitForm own={team.own} save={(limits) => api.patch(at, { limits }).then(load)} />
    </Dialog>
  )
}

/** For someone who looks after a team. */
export function YourTeam() {
  const [d] = useLoad<{ name: string; people: Mate[] }>('/team')
  if (!d) return null
  return (
    <Card title={d.name} note={`${count(d.people.length, 'person', 'people')} in your team, and what they use.`}>
      <div className="table">{d.people.map((p) => <div key={p.id} className="person"><span className="grow">{p.name}<small>{p.email}</small></span>{p.lead && <span className="badge">Lead</span>}<small className="meta">{sayBytes(p.bytes)}<br />{count(p.modules, 'module')}</small></div>)}</div>
    </Card>
  )
}
