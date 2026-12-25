import { useEffect, useMemo, useState } from 'react'
import { AnimatePresence } from 'motion/react'
import { ROLES, type Knock, type Rank, type Shares, type TreeModule, type TrustFor } from '../../../shared/model.ts'
import { paint } from '../engine/theme.ts'
import { api } from '../lib/api.ts'
import { go } from '../lib/nav.ts'
import { ask, oops, say } from '../lib/notes.ts'
import { setOff } from '../lib/session.ts'
import { DEMO } from '../lib/site.ts'
import { useStore } from '../lib/store.ts'
import { loadTree, pathTo, world } from '../lib/world.ts'
import { Icon } from './icons.tsx'
import { ago, Button, Card, Dialog, IconButton, Switch } from './kit.tsx'
import { Picker } from './Picker.tsx'
import { count, names, PickBar, Sift, usePicks, type Picks } from './Pick.tsx'

export const roleName = (r: Rank) => ROLES.find((x) => x.rank === r)?.name ?? ''
const FOR: { value: TrustFor; label: string }[] = [{ value: 'day', label: 'for a day' }, { value: 'week', label: 'for a week' }, { value: 'month', label: 'for a month' }, { value: 'always', label: 'always' }]
const act = (p: Promise<unknown>, done?: string) => p.then(loadTree).then(() => { if (done) say(done) }).catch(oops)

export function RoleSelect({ value, onChange, owner, label }: { value: Rank; onChange: (r: Rank) => void; owner: boolean; label?: string }) {
  return <select aria-label={label} value={value} onChange={(e) => onChange(+e.target.value as Rank)}>{ROLES.filter((r) => r.rank < 4 || owner).map((r) => <option key={r.rank} value={r.rank}>{r.name}</option>)}</select>
}

/** Move the picked modules this person may delete to the trash, with a way back. */
export async function trashPicked(picks: Picks<TreeModule>) {
  const mine = picks.list.filter((t) => t.canDelete)
  // What sits inside another picked module goes along with it.
  const ids = new Set(mine.map((t) => t.id))
  const tops = mine.filter((t) => !pathTo(t.id).slice(0, -1).some((p) => ids.has(p.id)))
  const left = picks.list.length - mine.length
  if ((await ask({
    title: tops.length === 1 ? `Move “${tops[0].title}” to the trash?` : `Move ${tops.length} modules to the trash?`,
    body: `${tops.length > 1 ? `${names(tops.map((t) => t.title))}. ` : ''}Everyone loses sight of ${tops.length > 1 ? 'them' : 'it'} until restored from Settings, Trash. Nested modules that belong to other people move to their own spaces.${left ? ` ${count(left, 'picked module stays', 'picked modules stay')}, because deleting there isn’t up to you.` : ''}`,
    yes: 'Move to trash', danger: true,
  })) === null) return
  await picks.each(tops, (t) => api.post(`/modules/${t.id}/trash`), (n) => `${count(n, 'module')} moved to the trash.`, {
    undo: (done) => void (async () => { for (const t of done) await api.post(`/modules/${t.id}/restore`); await loadTree(); say(`${count(done.length, 'module is', 'modules are')} back.`) })().catch(oops),
  })
}

/** Where someone decides what lives on their canvas: requests to answer, what is on, what is off, and who may skip asking. */
export function ManageModules() {
  const { shares } = useStore(world, (v) => v)
  return (
    <>
      {shares.knocks.length > 0 && <Knocks list={shares.knocks} />}
      <Waiting list={shares.requests} />
      <Lists />
      {!DEMO && <Trusted list={shares.trust} />}
    </>
  )
}

/** People who met a link to something of this person's that they can't open. */
function Knocks({ list }: { list: Knock[] }) {
  return (
    <Card title="Asking to be let in" note="They met a link to one of your modules. Until you let them in, they aren’t told what it is. Whoever opens a module can also open what is nested in it, unless that is private.">
      <div className="table">{list.map((k) => <Asking key={`${k.module} ${k.by.id}`} k={k} />)}</div>
    </Card>
  )
}
function Asking({ k }: { k: Knock }) {
  const [rank, setRank] = useState<Rank>(1)
  const [busy, setBusy] = useState(false)
  const run = (p: Promise<unknown>, done: string) => { setBusy(true); void act(p, done).finally(() => setBusy(false)) }
  return (
    <div className="person ask">
      <b className="dot" style={{ background: paint(k.color) }} />
      <span className="grow"><span>{k.by.name} would like to open “{k.title}”</span><small>From a link {k.from ? `in “${k.from}”` : 'somewhere you can’t open'}, {ago(k.at)}{k.note && <q>{k.note}</q>}</small></span>
      <RoleSelect label={`Role for ${k.by.name}`} value={rank} onChange={setRank} owner={false} />
      <Button kind="main" disabled={busy} onClick={() => run(api.post(`/knocks/${k.module}/${k.by.id}`, { rank }), `${k.by.name} can open “${k.title}” now.`)}>Let in</Button>
      <Button disabled={busy} onClick={() => run(api.del(`/knocks/${k.module}/${k.by.id}`), `Declined. ${k.by.name} hears only that.`)}>Decline</Button>
    </div>
  )
}

function Waiting({ list }: { list: Shares['requests'] }) {
  const picks = usePicks(list, (r) => r.module)
  return (
    <Card title="Waiting for you" note="Modules people want to share with you. Nothing reaches your canvas until you accept it.">
      <div className="table">
        {list.length > 1 && <PickBar picks={picks}>
          <Button kind="main" onClick={() => void picks.each(picks.list, (r) => api.post(`/shares/${r.module}/accept`), (n) => `${count(n, 'module is', 'modules are')} on your canvas.`)}>Accept</Button>
          <Button onClick={() => void picks.each(picks.list, (r) => api.del(`/shares/${r.module}`), (n) => `${count(n, 'request')} declined. The senders will be told.`)}>Decline</Button>
        </PickBar>}
        {list.map((r) => <Request key={r.module} r={r} tick={list.length > 1 && picks.box(r, r.title)} picked={list.length > 1 && picks.has(r)} />)}
        {!list.length && <p className="hint">Nothing is waiting.</p>}
      </div>
    </Card>
  )
}

function Request({ r, tick, picked }: { r: Shares['requests'][number]; tick: React.ReactNode; picked: boolean }) {
  const [trust, setTrust] = useState<TrustFor | ''>('')
  const [busy, setBusy] = useState(false)
  const run = (p: Promise<unknown>, done: string) => { setBusy(true); void act(p, done).finally(() => setBusy(false)) }
  return (
    <div className={`person ask ${picked ? 'picked' : ''}`}>
      {tick}
      <b className="dot" style={{ background: paint(r.color) }} />
      <span className="grow">{r.title}<small>{r.by.name} shares it with you as {roleName(r.rank).toLowerCase()}, {ago(r.at)}</small></span>
      <select aria-label={`Next time ${r.by.name} shares something`} value={trust} onChange={(e) => setTrust(e.target.value as TrustFor)}>
        <option value="">Ask me next time too</option>
        {FOR.map((f) => <option key={f.value} value={f.value}>{f.value === 'always' ? `Always let ${r.by.name} add modules` : `Let ${r.by.name} add modules ${f.label}`}</option>)}
      </select>
      <Button kind="main" disabled={busy} onClick={() => run(api.post(`/shares/${r.module}/accept`, trust ? { trust } : {}), `“${r.title}” is on your canvas.`)}>Accept</Button>
      <Button disabled={busy} onClick={() => run(api.del(`/shares/${r.module}`), `Declined. ${r.by.name} will be told.`)}>Decline</Button>
    </div>
  )
}

type Which = 'all' | 'in' | 'out' | 'mine' | 'link'
const KIND: Record<Which, (t: TreeModule) => boolean> = { all: () => true, in: (t) => t.rank < 4, out: (t) => t.rank === 4 && t.shared, mine: (t) => t.rank === 4 && !t.shared, link: (t) => t.linked }

function Lists() {
  const tree = useStore(world, (v) => v.tree)
  const [find, setFind] = useState('')
  const [which, setWhich] = useState<Which>('all')
  const [open, setOpen] = useState<Set<string>>(new Set())
  const kids = useMemo(() => {
    const k = new Map<string | null, TreeModule[]>()
    for (const t of tree) k.set(t.parentId, [...(k.get(t.parentId) ?? []), t])
    return k
  }, [tree])
  const q = find.trim().toLowerCase()
  // A public link can sit on a module deep down, so that one looks everywhere.
  const flat = !!q || which === 'link'
  const top = (kids.get(null) ?? []).filter(KIND[which])

  const found = flat ? tree.filter((t) => KIND[which](t) && `${t.title} ${t.owner ?? ''}`.toLowerCase().includes(q)) : []
  const on = top.filter((t) => !t.off)
  const off = top.filter((t) => t.off)
  const spread = (t: TreeModule): TreeModule[] => [t, ...(open.has(t.id) ? (kids.get(t.id) ?? []).flatMap(spread) : [])]
  const picks = usePicks(flat ? found : [...on, ...off].flatMap(spread), (t) => t.id)
  const tops = picks.list.filter((t) => !t.parentId)
  const managed = DEMO ? [] : picks.list.filter((t) => t.canManage)
  const [sharing, setSharing] = useState(false)

  const row = (t: TreeModule, depth: number): React.ReactNode[] => {
    const inside = kids.get(t.id) ?? []
    const shown = open.has(t.id)
    return [
      <div key={t.id} className={`person ${picks.has(t) ? 'picked' : ''}`} style={{ paddingLeft: 8 + depth * 24 }}>
        {picks.box(t, t.title)}
        {flat ? null : inside.length
          ? <IconButton icon={shown ? 'down' : 'right'} label={shown ? 'Hide what is inside' : 'Show what is inside'} size={13} onClick={() => setOpen((s) => { const n = new Set(s); if (!n.delete(t.id)) n.add(t.id); return n })} />
          : <span className="nib" />}
        <button type="button" className="goto" onClick={() => go(`/settings/sharing/${t.id}`)}>
          <b className="dot" style={{ background: paint(t.color) }} />
          <span className="grow">{t.title}<small>{flat && t.parentId ? pathTo(t.id).slice(0, -1).map((p) => p.title).join(' / ') : !t.parentId && t.owner ? `from ${t.owner}` : ''}</small></span>
          {t.private && <span className="badge"><Icon name="lock" size={13} />Private</span>}
          {t.linked && <span className="badge"><Icon name="globe" size={13} />Public link</span>}
          {t.shared && !t.linked && t.rank === 4 && <span className="badge"><Icon name="users" size={13} />Shared</span>}
          <small>{roleName(t.rank)}</small>
        </button>
        {!t.parentId && <Switch label={`“${t.title}” on my canvas`} on={!t.off} onChange={(on) => void setOff([t.id], !on)} />}
      </div>,
      ...(shown && !flat ? inside.flatMap((k) => row(k, depth + 1)) : []),
    ]
  }
  return (
    <>
      <div className="filter">
        <Sift what="Find a module" find={find} setFind={setFind} value={which} onChange={setWhich} options={[{ value: 'all', label: 'Everything' }, { value: 'in', label: 'Shared with me' }, { value: 'out', label: 'Shared by me' }, { value: 'mine', label: 'Only mine' }, { value: 'link', label: 'Public link' }]} />
      </div>
      <PickBar picks={picks}>
        {managed.length > 0 && <Button icon="share" onClick={() => setSharing(true)}>Share</Button>}
        {tops.some((t) => t.off) && <Button icon="eye" onClick={() => { picks.clear(); void setOff(tops.filter((t) => t.off).map((t) => t.id), false) }}>Put on canvas</Button>}
        {tops.some((t) => !t.off) && <Button icon="eyeOff" onClick={() => { picks.clear(); void setOff(tops.filter((t) => !t.off).map((t) => t.id), true) }}>Take off canvas</Button>}
        {picks.list.some((t) => t.canDelete) && <Button kind="danger" icon="trash" onClick={() => void trashPicked(picks)}>Move to trash</Button>}
      </PickBar>
      <AnimatePresence>{sharing && <ShareMany key="share" list={managed} picks={picks} close={() => setSharing(false)} />}</AnimatePresence>
      {flat ? (
        <Card title="Found"><div className="table">{found.flatMap((t) => row(t, 0))}{!found.length && <p className="hint">{q ? 'No module by that name.' : 'No module has a public link.'}</p>}</div></Card>
      ) : (
        <>
          <Card title="On your canvas" note="Pick one to see who has access, invite people or make a public link. The switch takes it off your canvas. Nobody else notices.">
            <div className="table">{on.flatMap((t) => row(t, 0))}{!on.length && <p className="hint">{which === 'all' ? 'Modules you make or accept show up here.' : 'None of these are on your canvas.'}</p>}</div>
          </Card>
          <Card title="Off your canvas" note="You can still open these. Switch one on and it returns to where it was. Modules you opened through a public link start here.">
            <div className="table">{off.flatMap((t) => row(t, 0))}{!off.length && <p className="hint">Nothing is tucked away.</p>}</div>
          </Card>
        </>
      )}
    </>
  )
}

/** One person, one role, many modules. */
function ShareMany({ list, picks, close }: { list: TreeModule[]; picks: Picks<TreeModule>; close: () => void }) {
  const me = useStore(world, (v) => v.me)!
  const [people, setPeople] = useState<{ id: string; name: string; email: string }[]>([])
  const [who, setWho] = useState('')
  const [role, setRole] = useState<Rank>(2)
  useEffect(() => { void api.get('/people').then(setPeople).catch(oops) }, [])
  const left = picks.list.length - list.length
  const run = async () => {
    const name = people.find((p) => p.id === who)!.name
    close()
    await picks.each(list, async (t) => {
      // Sharing several at once only ever adds: nobody loses a higher role they already have.
      const s = await api.get(`/modules/${t.id}/sharing`)
      if ([...s.people, ...s.waiting].some((p: { id: string; rank: Rank }) => p.id === who && p.rank >= role)) return
      await api.put(`/modules/${t.id}/people/${who}`, { rank: role })
    }, (n) => `${count(n, 'module')} shared with ${name}.`)
  }
  return (
    <Dialog title={`Share ${count(list.length, 'module')}`} close={close}>
      <form onSubmit={(e) => { e.preventDefault(); if (who) void run() }}>
        <p>{names(list.map((t) => t.title))}.{left > 0 && ` ${count(left, 'picked module isn’t', 'picked modules aren’t')} yours to share.`}</p>
        <div className="row">
          <Picker named first className="grow" label="Person" value={who} onPick={setWho} items={people.filter((p) => p.id !== me.id).map((p) => ({ id: p.id, label: p.name, hint: p.email }))} />
          <label className="field">Role<RoleSelect value={role} onChange={setRole} owner={list.every((t) => t.rank === 4)} /></label>
        </div>
        <div className="row end"><Button kind="quiet" onClick={close}>Cancel</Button><Button kind="main" type="submit" disabled={!who}>Share</Button></div>
      </form>
    </Dialog>
  )
}

function Trusted({ list }: { list: Shares['trust'] }) {
  const me = useStore(world, (v) => v.me)!
  const [people, setPeople] = useState<{ id: string; name: string; email: string }[] | null>(null)
  const [who, setWho] = useState('')
  const [how, setHow] = useState<TrustFor>('always')
  const load = () => { if (!people) void api.get('/people').then(setPeople).catch(oops) }
  const until = (at: number | null) => (at === null ? 'always' : `until ${new Date(at).toLocaleString(undefined, { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' })}`)
  return (
    <Card title="No need to ask" note="What these people share from now on goes straight to your canvas. Take someone off the list and their next share waits for you again.">
      <form className="row" onSubmit={(e) => { e.preventDefault(); if (who) void act(api.put(`/trust/${encodeURIComponent(who)}`, { for: how })).then(() => setWho('')) }}>
        <Picker named className="grow" label="Person" value={who} onOpen={load} onPick={setWho} fixed={[{ id: '*', label: 'Everyone' }]} items={(people ?? []).filter((p) => p.id !== me.id).map((p) => ({ id: p.id, label: p.name, hint: p.email }))} />
        <label className="field">How long<select value={how} onChange={(e) => setHow(e.target.value as TrustFor)}>{FOR.map((f) => <option key={f.value} value={f.value}>{f.label}</option>)}</select></label>
        <Button type="submit" kind="main" disabled={!who}>Allow</Button>
      </form>
      {list.length > 0 && (
        <div className="table">
          {list.map((t) => (
            <div key={t.id} className="person">
              <span className="grow">{t.name ?? 'Everyone'}<small>{until(t.until)}</small></span>
              <IconButton icon="close" label={`Ask again before ${t.name ?? 'everyone'} adds modules`} size={16} onClick={() => void act(api.del(`/trust/${encodeURIComponent(t.id)}`))} />
            </div>
          ))}
        </div>
      )}
    </Card>
  )
}
