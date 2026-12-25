import { useEffect, useState } from 'react'
import { ROLES, type Access, type Binned, type Rank, type TreeModule } from '../../../shared/model.ts'
import { paint, themeOf, THEMES } from '../engine/theme.ts'
import { api } from '../lib/api.ts'
import { copy } from '../lib/copy.ts'
import { useLoad } from '../lib/load.ts'
import { look, savePrefs } from '../lib/look.ts'
import { go } from '../lib/nav.ts'
import { ask, oops, say } from '../lib/notes.ts'
import { exportRift, setOff, setPrivate } from '../lib/session.ts'
import { DEMO, SITE } from '../lib/site.ts'
import { useSource } from '../lib/source.ts'
import { useStore } from '../lib/store.ts'
import { loadTree, mod, pathTo, world } from '../lib/world.ts'
import { signOut } from '../main.tsx'
import { Icon, Logo, type IconName } from '../ui/icons.tsx'
import { ago, Avatar, Button, Card, IconButton, NeedsServer, Segments, Switch } from '../ui/kit.tsx'
import { Picker } from '../ui/Picker.tsx'
import { count, names, PickBar, Sift, usePicks, useSteps } from '../ui/Pick.tsx'
import { ManageModules, RoleSelect, roleName } from '../ui/Shares.tsx'
import { Integrations } from './Integrations.tsx'
import { AskForInvites, Invites } from './Invites.tsx'
import { Learn } from './Learn.tsx'
import { AccountsAdmin, LimitsAdmin, YourSpace, YourTeam } from './Limits.tsx'
import { Stats } from './Stats.tsx'

const TABS: { id: string; label: string; icon: IconName; admin?: boolean }[] = [
  { id: 'profile', label: 'Profile', icon: 'user' },
  { id: 'appearance', label: 'Appearance', icon: 'palette' },
  { id: 'sharing', label: 'Modules and sharing', icon: 'share' },
  { id: 'integrations', label: 'Integrations', icon: 'chain' },
  { id: 'trash', label: 'Trash', icon: 'trash' },
  { id: 'learn', label: 'Learn', icon: 'learn' },
  { id: 'invite', label: 'Invite people', icon: 'send', admin: false },
  { id: 'people', label: 'People', icon: 'users', admin: true },
  { id: 'limits', label: 'Limits', icon: 'lock', admin: true },
  { id: 'accounts', label: 'Accounts', icon: 'groups', admin: true },
  { id: 'stats', label: 'Monitoring', icon: 'chart', admin: true },
]

export default function Settings({ path }: { path: string }) {
  const [, , tab = 'profile', sub] = path.split('/')
  const me = useStore(world, (v) => v.me)!
  const source = useSource()
  const { requests, asks, knocks } = useStore(world, (v) => v.shares)
  const waiting: Record<string, number> = { sharing: requests.length + knocks.length, people: asks }
  useStore(look, (v) => v.theme)
  useEffect(() => { document.title = 'Settings · Rift' }, [])
  useEffect(() => {
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape' && !(e.target as HTMLElement).closest?.('input, select, [role=dialog]')) go(sub && mod(sub) ? `/m/${sub}` : '/') }
    addEventListener('keydown', key)
    return () => removeEventListener('keydown', key)
  }, [sub])
  const tabs = TABS.filter((t) => (t.admin === undefined || t.admin === !!me.admin) && (t.id !== 'accounts' || me.team !== undefined))
  // Admins invite people themselves, everyone else asks. Links to either lead to the right one.
  const now = tabs.find((t) => t.id === (tab === 'invite' && me.admin ? 'people' : tab === 'people' && !me.admin ? 'invite' : tab)) ?? tabs[0]
  return (
    <div className="settings">
      <nav aria-label="Settings">
        <button type="button" className="brand" onClick={() => go(sub && mod(sub) ? `/m/${sub}` : '/')}><Logo size={30} /><span>Back to canvas</span></button>
        {tabs.map((t, i) => (
          <span key={t.id}>
            {t.admin && !tabs[i - 1]?.admin && <h3>Admin</h3>}
            <button type="button" className={now.id === t.id ? 'on' : ''} aria-current={now.id === t.id ? 'page' : undefined} onClick={() => go(`/settings/${t.id}`)}><Icon name={t.icon} size={18} />{t.label}{waiting[t.id] > 0 && <em>{waiting[t.id]}</em>}</button>
          </span>
        ))}
        {source && <a className="leave" href={source} target="_blank" rel="noreferrer"><Icon name="branch" size={18} />Source code</a>}
        {!DEMO && <button type="button" className={source ? '' : 'leave'} onClick={() => void signOut()}><Icon name="signout" size={18} />Sign out</button>}
      </nav>
      <main key={now.id}>
        {now.id !== 'integrations' && <h1>{now.label}</h1>}
        {now.id === 'profile' && <Profile />}
        {now.id === 'appearance' && <Appearance />}
        {now.id === 'sharing' && <Sharing id={sub} />}
        {now.id === 'integrations' && <Integrations which={sub} />}
        {now.id === 'trash' && <><Trash /><RecordTrash /></>}
        {now.id === 'learn' && <Learn />}
        {now.id === 'invite' && <AskForInvites />}
        {now.id === 'people' && <PeopleAdmin />}
        {now.id === 'limits' && <LimitsAdmin />}
        {now.id === 'accounts' && <AccountsAdmin />}
        {now.id === 'stats' && <Stats />}
      </main>
    </div>
  )
}

function Profile() {
  const me = useStore(world, (v) => v.me)!
  const [name, setName] = useState(me.name)
  const [pw, setPw] = useState({ now: '', next: '' })
  return (
    <>
      <Card title="You" note={me.email}>
        <form className="row" onSubmit={(e) => { e.preventDefault(); void api.post('/auth/update-user', { name: name.trim() }).then(() => { world.set({ me: { ...me, name: name.trim() } }); say('Name saved. Others see it when you next open Rift.') }).catch(oops) }}>
          <Avatar name={me.name} color={me.color} size={44} />
          <label className="field grow">Name<input value={name} maxLength={80} onChange={(e) => setName(e.target.value)} /></label>
          <Button type="submit" kind="main" disabled={!name.trim() || name.trim() === me.name}>Save</Button>
        </form>
      </Card>
      {DEMO ? <NeedsServer title="Signing in">In your own Rift, everyone has an account, with a password or through Google. Here there is only you.</NeedsServer> : !me.password ? <Card title="Password" note="You sign in with Google, so there is no password to change here. An admin can give you one if you ever need it." /> : <Card title="Password" note="At least 8 characters. Changing it signs you out everywhere else.">
        <form className="row" onSubmit={(e) => { e.preventDefault(); void api.post('/auth/change-password', { currentPassword: pw.now, newPassword: pw.next, revokeOtherSessions: true }).then(() => { setPw({ now: '', next: '' }); say('Password changed.') }).catch(oops) }}>
          <label className="field grow">Current<input type="password" autoComplete="current-password" value={pw.now} onChange={(e) => setPw({ ...pw, now: e.target.value })} /></label>
          <label className="field grow">New<input type="password" autoComplete="new-password" minLength={8} value={pw.next} onChange={(e) => setPw({ ...pw, next: e.target.value })} /></label>
          <Button type="submit" kind="main" disabled={!pw.now || pw.next.length < 8}>Change</Button>
        </form>
      </Card>}
      <YourSpace />
      {me.team?.lead && <YourTeam />}
      {DEMO ? (
        <>
          <NeedsServer title="Your day by email">What is overdue, what is for today, and what is new from others, once a morning.</NeedsServer>
          <NeedsServer title="If your account is deactivated">Choose who gets your modules when you leave. Without anyone, they go with you.</NeedsServer>
        </>
      ) : <><Morning /><Heir /></>}
    </>
  )
}

/** One email a day at most, for those who want it. */
function Morning() {
  const [now, load] = useLoad<{ can: boolean; on: boolean }>('/task-mail')
  const zone = useStore(world, (v) => v.me!.prefs.zone)
  if (!now) return null
  const note = now.can || now.on
    ? `Between 7 and 8 in the morning${zone ? ` where you are (${zone.replace(/_/g, ' ')})` : ''}: what is overdue, what is for today, and what is new from others. Nothing comes when there is nothing to say.`
    : 'An admin has to set up email for this Rift first.'
  return <Card title="Your day by email" note={note} action={(now.can || now.on) && <Switch label="Your day by email" on={now.on} onChange={(on) => void api.put('/task-mail', { on }).then(load).catch(oops)} />} />
}

/** Only the person themselves decides who takes over. */
function Heir() {
  const [now, load] = useLoad<{ to: string | null }>('/heir')
  const [everyone] = useLoad<Person[]>('/people')
  const me = useStore(world, (v) => v.me)!
  if (!now || !everyone) return null
  return (
    <Card title="If your account is deactivated" note="Optional. Modules that have other owners stay with them. The person you choose here gets the rest, and nobody else, admins included. Without anyone, those modules disappear with your account, and are deleted after 30 days.">
      <Picker named label="Give my modules to" value={now.to ?? ''} fixed={[{ id: '', label: 'Nobody' }]} items={choices(everyone.filter((p) => p.id !== me.id))}
        onPick={(id) => void api.put('/heir', { to: id || null }).then(() => { load(); say('Saved.') }).catch(oops)} />
    </Card>
  )
}

function Appearance() {
  const { prefs } = useStore(world, (v) => v.me)!
  const now = themeOf(prefs.theme).id
  return (
    <>
      <Card title="Theme" note="Drawings follow the theme too. Colours you picked by hand stay exactly as picked.">
        <div className="themes">
          {THEMES.map((t) => (
            <button type="button" key={t.id} className={now === t.id ? 'on' : ''} aria-pressed={now === t.id} style={{ background: t.paper, color: t.hues.ink }} onClick={() => savePrefs({ theme: t.id })}>
              <span>{t.name}</span>
              <svg viewBox="0 0 120 46" fill="none" strokeWidth="3" strokeLinecap="round" aria-hidden>
                <path d="M6 8C20 6 32 7 42 7C43 18 42 28 42 38C30 40 18 39 6 39C5 28 5 18 6 8" stroke={t.hues.blue} />
                <path d="M48 23C56 17 60 17 66 22M61 17.5L66.5 22.5L60 26" stroke={t.hues.ink} />
                <circle cx="80" cy="23" r="9" fill={t.hues.red} /><path d="M97 12H115V34H97Z" fill={t.hues.yellow} />
              </svg>
            </button>
          ))}
        </div>
      </Card>
      <Card title="Canvas grid"><Segments label="Canvas grid" value={prefs.grid} onChange={(grid) => savePrefs({ grid })} options={[{ value: 'dots', label: 'Dots' }, { value: 'lines', label: 'Lines' }, { value: 'none', label: 'None' }]} /></Card>
      <Card title="Acrylic panels" note="See-through, blurred panels. Turn off on slower computers." action={<Switch label="Acrylic panels" on={prefs.material === 'acrylic'} onChange={(v) => savePrefs({ material: v ? 'acrylic' : 'solid' })} />} />
      <Card title="Animations" note="Turn off to jump straight to the end of every move." action={<Switch label="Animations" on={prefs.motion === 'full'} onChange={(v) => savePrefs({ motion: v ? 'full' : 'calm' })} />} />
    </>
  )
}

// ── Modules and sharing ──────────────────────────────────────────────────────

type Person = { id: string; name: string; email: string }
const choices = (list: Person[]) => list.map((p) => ({ id: p.id, label: p.name, hint: p.email }))
type Member = Person & { rank: Rank; canDelete: boolean; canManage: boolean }
type Share = {
  access: Access; title: string; private: boolean; nested: boolean; people: Member[]; waiting: Member[]; inherited: (Person & { rank: Rank })[]
  link: { token: string; rank: Rank } | null; reviewFirst: boolean; snapshots: boolean; leaves: boolean
}

function Sharing({ id }: { id?: string }) {
  useStore(world, (v) => v.tree)
  const m = mod(id)
  return id && m ? <ShareOne key={id} m={m} /> : <ManageModules />
}

function ShareOne({ m }: { m: TreeModule }) {
  const [s, load] = useLoad<Share>(`/modules/${m.id}/sharing`)
  const [everyone] = useLoad<Person[]>('/people')
  const me = useStore(world, (v) => v.me)!
  const [add, setAdd] = useState('')
  const [found, setFound] = useState<Person[]>([])
  /** Where Rift has teams, people outside one's own aren't on the list. */
  const byEmail = async () => {
    const email = await ask({ title: 'Someone outside your team', body: 'They need an account on this Rift.', yes: 'Find', input: { label: 'Their email address', value: '' } })
    if (!email) return
    await api.get<Person>(`/people/find?email=${encodeURIComponent(email)}`).then((p) => { setFound((f) => [...f, p]); setAdd(p.id) }).catch(oops)
  }
  const [role, setRole] = useState<Rank>(2)
  useEffect(load, [m, load])
  const locked = (p: Member) => !s?.access.canManage || p.id === me.id || (p.rank === 4 && s.people.includes(p)) || (s.access.rank < 4 && (p.rank === 4 || p.canManage))
  const picks = usePicks(s ? [...s.people, ...s.waiting] : [], (p) => p.id, (p) => !locked(p))
  if (!s) return null
  const run = (p: Promise<unknown>, done?: string) => p.then(() => { load(); void loadTree(); if (done) say(done) }).catch(oops)
  const { canManage, rank } = s.access
  const setRoleOf = (u: string, r: Rank, more: Partial<Member> = {}) => run(api.put(`/modules/${m.id}/people/${u}`, { rank: r, ...more }))
  const free = [...(everyone ?? []), ...found.filter((p) => !everyone?.some((e) => e.id === p.id))].filter((p) => ![...s.people, ...s.waiting].some((x) => x.id === p.id))
  const url = s.link && `${SITE}/g/${s.link.token}`
  const mine = s.people.find((p) => p.id === me.id)
  const owners = s.people.filter((p) => p.rank === 4).length
  const { list } = picks

  return (
    <>
      <p className="path"><button type="button" className="textlink" onClick={() => go('/settings/sharing')}>All modules</button>{pathTo(m.id).slice(0, -1).map((p) => <span key={p.id}><Icon name="right" size={11} /><button type="button" className="textlink" onClick={() => go(`/settings/sharing/${p.id}`)}>{p.title}</button></span>)}</p>
      <Card title={m.title} note={`You are ${rank === 4 ? 'an owner' : `a ${roleName(rank).toLowerCase()}`} here. Whoever can see this module can also see what is nested in it, except modules marked private.`} action={<div className="row tight">{!m.parentId && <Button icon={m.off ? 'eye' : 'eyeOff'} onClick={() => void setOff([m.id], !m.off)}>{m.off ? 'Put on my canvas' : 'Take off my canvas'}</Button>}<Button icon="download"onClick={() => void exportRift(m.id).catch(oops)}>Export .rift</Button><Button kind="main" onClick={() => go(`/m/${m.id}`)}>Open</Button></div>} />

      {DEMO && <NeedsServer title="Sharing">In your own Rift, you add people here, each with a role: look, draw, look after it, or own it together with you. A public link lets others in without an account. Everyone in a module sees the others’ cursors and changes as they happen.</NeedsServer>}
      <Card title="People">
        {!DEMO && canManage && (
          <form className="row" onSubmit={(e) => { e.preventDefault(); if (add) { void run(api.put(`/modules/${m.id}/people/${add}`, { rank: role }).then((r) => { if (r.waiting) say('Invited. It reaches their canvas once they accept.') })); setAdd('') } }}>
            <Picker named className="grow" label="Add someone" value={add} items={choices(free)} fixed={me.team !== undefined ? [{ id: '@', label: 'Someone else, by email…' }] : []}
              placeholder={free.length || me.team !== undefined ? 'Type a name or email' : 'Everyone is already here'} onPick={(id) => { if (id === '@') void byEmail(); else setAdd(id) }} />
            <label className="field">Role<RoleSelect value={role} onChange={setRole} owner={rank === 4} /></label>
            <Button type="submit" kind="main" disabled={!add}>Add</Button>
          </form>
        )}
        {!DEMO && canManage && <p className="hint">{ROLES.find((r) => r.rank === role)!.can}</p>}
        <div className="table">
          {picks.total > 1 && <PickBar picks={picks}>
            <select aria-label="Role of the picked people" value="" onChange={(e) => { const r = +e.target.value as Rank; if (r) void picks.each(list, (p) => api.put(`/modules/${m.id}/people/${p.id}`, { rank: r, canDelete: p.canDelete, canManage: p.canManage }), (n) => `${count(n, 'person is', 'people are')} now ${roleName(r).toLowerCase()}.`).then(load) }}><option value="">Change role…</option>{ROLES.filter((r) => r.rank < 4 || rank === 4).map((r) => <option key={r.rank} value={r.rank}>{r.name}</option>)}</select>
            <Button kind="danger" onClick={async () => { if ((await ask({ title: `Remove ${count(list.length, 'person', 'people')}?`, body: `${list.map((p) => p.name).join(', ')} lose the access that was given to them here.`, yes: 'Remove', danger: true })) !== null) void picks.each(list, (p) => api.del(`/modules/${m.id}/people/${p.id}`), (n) => `${count(n, 'person', 'people')} removed.`).then(load) }}>Remove</Button>
          </PickBar>}
          {s.people.map((p) => {
            const locked = !canManage || p.rank === 4 || (rank < 4 && p.canManage)
            return (
              <div key={p.id} className={`person ${picks.has(p) ? 'picked' : ''}`}>
                {picks.total > 1 && picks.box(p, p.name)}
                <Avatar name={p.name} color={paint('gray')} />
                <span className="grow">{p.name}{p.id === me.id && ' (you)'}<small>{p.email}</small></span>
                {p.rank === 3 && rank === 4 && (
                  <>
                    <label className="tick"><input type="checkbox" checked={p.canDelete} onChange={(e) => void setRoleOf(p.id, 3, { canDelete: e.target.checked, canManage: p.canManage })} />Can delete</label>
                    <label className="tick"><input type="checkbox" checked={p.canManage} onChange={(e) => void setRoleOf(p.id, 3, { canDelete: p.canDelete, canManage: e.target.checked })} />Can manage people</label>
                  </>
                )}
                {locked ? <span className="badge">{roleName(p.rank)}</span> : <RoleSelect value={p.rank} owner={rank === 4} label={`Role of ${p.name}`} onChange={(r) => void setRoleOf(p.id, r, p)} />}
                {!locked && p.id !== me.id && <IconButton icon="close" label={`Remove ${p.name}`} size={16} onClick={() => void run(api.del(`/modules/${m.id}/people/${p.id}`))} />}
              </div>
            )
          })}
          {s.waiting.map((p) => {
            const locked = !canManage || (rank < 4 && (p.rank === 4 || p.canManage))
            return (
              <div key={p.id} className={`person ${picks.has(p) ? 'picked' : ''}`}>
                {picks.total > 1 && picks.box(p, p.name)}
                <Avatar name={p.name} color={paint('gray')} faint />
                <span className="grow">{p.name}<small>hasn’t answered yet</small></span>
                {locked ? <span className="badge">{roleName(p.rank)}</span> : <RoleSelect value={p.rank} owner={rank === 4} label={`Role of ${p.name}`} onChange={(r) => void setRoleOf(p.id, r, p)} />}
                {!locked && <IconButton icon="close" label={`Take back the invitation to ${p.name}`} size={16} onClick={() => void run(api.del(`/modules/${m.id}/people/${p.id}`))} />}
              </div>
            )
          })}
          {s.inherited.map((p) => <div key={p.id} className="person faint"><Avatar name={p.name} color={paint('gray')} /><span className="grow">{p.name}{p.id === me.id && ' (you)'}<small>through the space above</small></span><span className="badge">{roleName(p.rank)}</span></div>)}
        </div>
        {mine && (mine.rank < 4 || owners > 1 || s.nested) && (
          <Button kind="quiet" icon="signout" onClick={async () => {
            const own = mine.rank === 4
            if ((await ask({ title: own ? 'Step down as owner?' : 'Leave this module?', body: own ? 'The other owners carry on without you. Only they can make you an owner again.' : 'You lose the access that was given to you here.', yes: own ? 'Step down' : 'Leave', danger: true })) === null) return
            await run(api.del(`/modules/${m.id}/people/${me.id}`))
            if (!mod(m.id)) go('/settings/sharing')
          }}>{mine.rank === 4 ? 'Step down' : 'Leave'}</Button>
        )}
      </Card>

      {!DEMO && canManage && (
        <Card title="Public link" note={s.link ? 'Anyone with this link can open the module and what is nested in it, without an account. Guests get a pet name of their own.' : 'Let people in without an account. They see this module and what is nested in it, and nothing above or beside it.'}
          action={<Switch label="Public link" on={!!s.link} onChange={(on) => void run(on ? api.put(`/modules/${m.id}/link`, { rank: 1 }) : api.del(`/modules/${m.id}/link`), on ? undefined : 'Link turned off. Guests are out.')} />}>
          {s.link && (
            <div className="row">
              <label className="field grow">Link<input readOnly value={url!} onFocus={(e) => e.target.select()} /></label>
              <Button icon="copy" onClick={() => void copy(url!, 'Link copied.')}>Copy</Button>
              <label className="field">Guests can<select value={s.link.rank} onChange={(e) => void run(api.put(`/modules/${m.id}/link`, { rank: +e.target.value }))}><option value={1}>look (spectator)</option><option value={2}>draw (contributor)</option></select></label>
              <Button kind="quiet" onClick={async () => { if ((await ask({ title: 'Replace the link?', body: 'The old link stops working and everyone who used it is out until they get the new one.', yes: 'Replace' })) !== null) void run(api.put(`/modules/${m.id}/link`, { rank: s.link!.rank, fresh: true })) }}>Replace</Button>
            </div>
          )}
        </Card>
      )}

      {rank === 4 && (
        <>
          {s.nested && <Card title="Private" note={s.leaves ? 'This module sits in someone else’s space, whose owners can always see everything in it. Going private moves it out, to your home.' : 'Hidden from everyone except the owners of this space and the people added above. Others see no trace of it.'} action={<Switch label="Private" on={s.private} onChange={(v) => void setPrivate(m.id, v).then(load).catch(oops)} />} />}
          <Card title="Review changes first" note="Contributors can’t draw here directly. They work in a snapshot of their own and send you the changes to merge." action={<Switch label="Review changes first" on={s.reviewFirst} onChange={(v) => void run(api.put(`/modules/${m.id}/rules`, { reviewFirst: v }))} />} />
          <Card title="Snapshots" note="Contributors and maintainers may take a personal, linked copy. Copies already taken stay with their owners." action={<Switch label="Allow snapshots" on={s.snapshots} onChange={(v) => void run(api.put(`/modules/${m.id}/rules`, { snapshots: v }))} />} />
        </>
      )}
      {s.access.canDelete && (
        <Card title="Move to trash" note="Everyone loses sight of it until it is restored. Nested modules that belong to other people move to their own spaces." action={<Button kind="danger" icon="trash" onClick={async () => { if ((await ask({ title: `Move “${m.title}” to the trash?`, body: 'You can bring it back from Settings, Trash.', yes: 'Move to trash', danger: true })) !== null) void api.post(`/modules/${m.id}/trash`).then(loadTree).then(() => go('/settings/sharing')).catch(oops) }}>Move to trash</Button>} />
      )}
    </>
  )
}

/** What was taken out of the record of plans and sprints. Only there when something is. */
function RecordTrash() {
  const [list, load] = useLoad<Binned[]>('/record/trash')
  const picks = usePicks(list ?? [], (b) => b.id)
  const [rows, more] = useSteps(list ?? [])
  const restore = (some: Binned[]) => void picks.each(some, (b) => api.post(`/record/trash/${b.id}/restore`), (n) => (n === 1 ? 'It is back in the record.' : `${n} things are back in the record.`)).then(load)
  const destroy = async (some: Binned[]) => {
    if ((await ask({ title: `Delete ${some.length === 1 ? 'this' : `${some.length} things`} for good?`, body: 'It is gone from the record for everyone. This can’t be undone.', yes: 'Delete for good', danger: true })) === null) return
    await picks.each(some, (b) => api.del(`/record/trash/${b.id}`), (n) => (n === 1 ? 'Deleted for good.' : `${n} things deleted for good.`), { gone: true })
    load()
  }
  if (!list?.length) return null
  return (
    <Card title="From the record" note="Sprints, tasks and lines taken out of the record of your modules. They stay here until you restore them or delete them for good.">
      <div className="table">
        <PickBar picks={picks}>
          <Button icon="undo" onClick={() => restore(picks.list)}>Restore</Button>
          <Button kind="danger" icon="trash" onClick={() => void destroy(picks.list)}>Delete for good</Button>
        </PickBar>
        {rows.map((b) => (
          <div key={b.id} className={`person ${picks.has(b) ? 'picked' : ''}`}>
            {picks.box(b, b.name)}
            <b className="dot" style={{ background: paint(b.color) }} />
            <span className="grow">{b.name}<small>{b.module ?? 'Home'}, deleted by {b.by} {ago(b.at)}</small></span>
            <Button disabled={picks.busy} onClick={() => restore([b])}>Restore</Button>
            <Button disabled={picks.busy} kind="danger" onClick={() => void destroy([b])}>Delete for good</Button>
          </div>
        ))}
      </div>
      {more}
    </Card>
  )
}

type Trashed = { id: string; title: string; color: string; trashedAt: number }
type When = 'any' | 'day' | 'week' | 'old'
const DAY = 86_400_000
const WHEN: Record<When, (age: number) => boolean> = { any: () => true, day: (a) => a < DAY, week: (a) => a < 7 * DAY, old: (a) => a >= 7 * DAY }
const ORDER: Record<string, (a: Trashed, b: Trashed) => number> = { new: (a, b) => b.trashedAt - a.trashedAt, old: (a, b) => a.trashedAt - b.trashedAt, name: (a, b) => a.title.localeCompare(b.title) }

function Trash() {
  const [list, load] = useLoad<Trashed[]>('/trash')
  const [find, setFind] = useState('')
  const [when, setWhen] = useState<When>('any')
  const [order, setOrder] = useState('new')
  const q = find.trim().toLowerCase()
  const now = Date.now()
  const shown = (list ?? []).filter((t) => t.title.toLowerCase().includes(q) && WHEN[when](now - t.trashedAt)).sort(ORDER[order])
  const picks = usePicks(shown, (t) => t.id)
  const [rows, more] = useSteps(shown)
  const restore = (some: Trashed[]) => void picks.each(some, (t) => api.post(`/modules/${t.id}/restore`), (n) => (n === 1 ? `“${some[0].title}” is back.` : `${n} modules are back.`)).then(load)
  const destroy = async (some: Trashed[]) => {
    const one = some.length === 1
    if ((await ask({
      title: one ? `Delete “${some[0].title}” for good?` : `Delete ${some.length} modules for good?`,
      body: `${one ? 'The module, its' : `${names(some.map((t) => t.title))}: the modules, their`} versions and everything of yours nested in ${one ? 'it' : 'them'} are gone for everyone. This can’t be undone. Snapshots people took of ${one ? 'it' : 'them'} stay with them.`,
      yes: 'Delete for good', danger: true,
    })) === null) return
    await picks.each(some, (t) => api.del(`/modules/${t.id}`), (n) => `${count(n, 'module')} deleted for good.`, { gone: true })
    load()
  }
  return (
    <Card title="Deleted modules" note="They stay here until you restore them or delete them for good.">
      {!!list?.length && (
        <Sift what="Find in the trash" find={find} setFind={setFind} value={when} onChange={setWhen} options={[{ value: 'any', label: 'Any time' }, { value: 'day', label: 'Today' }, { value: 'week', label: 'This week' }, { value: 'old', label: 'Older' }]}>
          <select aria-label="Order" value={order} onChange={(e) => setOrder(e.target.value)}><option value="new">Newest first</option><option value="old">Oldest first</option><option value="name">By name</option></select>
        </Sift>
      )}
      <div className="table">
        <PickBar picks={picks}>
          <Button icon="undo" onClick={() => restore(picks.list)}>Restore</Button>
          <Button kind="danger" icon="trash" onClick={() => void destroy(picks.list)}>Delete for good</Button>
        </PickBar>
        {rows.map((t) => (
          <div key={t.id} className={`person ${picks.has(t) ? 'picked' : ''}`}>
            {picks.box(t, t.title)}
            <b className="dot" style={{ background: paint(t.color) }} />
            <span className="grow">{t.title}<small>{ago(t.trashedAt)}</small></span>
            <Button disabled={picks.busy} onClick={() => restore([t])}>Restore</Button>
            <Button disabled={picks.busy} kind="danger" onClick={() => void destroy([t])}>Delete for good</Button>
          </div>
        ))}
        {list && !shown.length && <p className="hint">{list.length ? 'Nothing in the trash matches.' : 'The trash is empty.'}</p>}
      </div>
      {more}
    </Card>
  )
}

// ── Admin ────────────────────────────────────────────────────────────────────

type User = { id: string; name: string; email: string; admin: boolean; off: boolean; lastSeen: string | null; modules: number }

type Who = 'all' | 'admin' | 'new' | 'off'
const WHO: Record<Who, (u: User) => boolean> = { all: () => true, admin: (u) => u.admin, new: (u) => !u.lastSeen, off: (u) => u.off }

function PeopleAdmin() {
  return DEMO ? (
    <>
      <NeedsServer title="Invite people">By email, or with a link you pass on yourself. Each invite lets one person in, once.</NeedsServer>
      <NeedsServer title="Everyone">Who has an account, who is an admin, and who has left. Admins never see what is in other people’s modules.</NeedsServer>
    </>
  ) : <Everyone />
}
function Everyone() {
  const [users, load] = useLoad<User[]>('/admin/users')
  const [mail] = useLoad<{ mail: boolean }>('/admin/invites')
  const me = useStore(world, (v) => v.me)!
  const [form, setForm] = useState({ name: '', email: '', admin: false })
  const [fresh, setFresh] = useState<{ who: string; password: string } | null>(null)
  const act = (p: Promise<unknown>) => p.then(load).catch(oops)
  const [find, setFind] = useState('')
  const [which, setWhich] = useState<Who>('all')
  const q = find.trim().toLowerCase()
  const shown = (users ?? []).filter((u) => WHO[which](u) && `${u.name} ${u.email}`.toLowerCase().includes(q))
  const picks = usePicks(shown, (u) => u.id)
  const [rows, more] = useSteps(shown)
  const { list } = picks
  const on = list.filter((u) => !u.off)
  const off = list.filter((u) => u.off)
  const others = on.filter((u) => u.id !== me.id)
  const patch = (some: User[], change: object, done: (n: number) => string) => void picks.each(some, (u) => api.patch(`/admin/users/${u.id}`, change), done).then(load)
  const people = (n: number) => count(n, 'person', 'people')
  const reset = async (u: User) => {
    const yes = await ask({ title: `Help ${u.name} back in?`, body: mail?.mail ? `${u.email} gets a link to choose a new password. Only they see it, and their old password works until they use it.` : 'Email isn’t set up, so you get a temporary password to pass on. They are signed out, and have to choose their own when they use it.', yes: mail?.mail ? 'Send the link' : 'Make a temporary password' })
    if (yes === null) return
    await api.post(`/admin/users/${u.id}/password`).then((r) => { if (r.password) setFresh({ who: u.name, password: r.password }); else say(`Link sent to ${r.sentTo}.`) }).catch(oops)
  }
  /** Say what becomes of their modules before anyone is deactivated. The admin has no say in that. */
  const sure = async (some: User[]) => {
    type Left = { stay: number; pass: number; gone: number; chosen: boolean }
    const all = await Promise.all(some.map((u) => api.get<Left>(`/admin/users/${u.id}/leaving`))).catch(oops)
    if (!all) return false
    const sum = (k: 'stay' | 'pass' | 'gone') => all.reduce((n, x) => n + x[k], 0)
    const one = some.length === 1
    const does = (n: number, one: string, more: string) => `${count(n, 'module')} ${n === 1 ? one : more}`
    const body = [
      `${one ? 'They are' : `${names(some.map((u) => u.name))} are`} signed out at once and can’t sign in.`,
      sum('stay') && `${does(sum('stay'), 'has', 'have')} other owners and ${sum('stay') === 1 ? 'stays' : 'stay'}.`,
      sum('pass') && `${does(sum('pass'), 'goes', 'go')} to ${one ? 'the person they chose' : 'the people they chose'}.`,
      sum('gone') && `${does(sum('gone'), 'disappears', 'disappear')} for everyone, because ${one ? 'they haven’t chosen' : 'nobody was chosen'} ${one ? 'anyone ' : ''}to take over. ${sum('gone') === 1 ? 'It comes' : 'They come'} back if you reactivate ${one ? 'the account' : 'the accounts'} within 30 days, and ${sum('gone') === 1 ? 'is' : 'are'} deleted after that.`,
    ].filter(Boolean).join(' ')
    return (await ask({ title: `Deactivate ${one ? some[0].name : people(some.length)}?`, body, yes: 'Deactivate', danger: true })) !== null
  }
  return (
    <>
      <Invites />
      <Card title="Add without an invite" note="The account exists at once, with a temporary password that you pass on. They choose their own when they first sign in.">
        <form className="row" onSubmit={(e) => { e.preventDefault(); void api.post('/admin/users', form).then((r) => { setFresh({ who: form.name, password: r.password }); setForm({ name: '', email: '', admin: false }); load() }).catch(oops) }}>
          <label className="field grow">Name<input required value={form.name} maxLength={80} onChange={(e) => setForm({ ...form, name: e.target.value })} /></label>
          <label className="field grow">Email<input required type="email" value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} /></label>
          <label className="tick"><input type="checkbox" checked={form.admin} onChange={(e) => setForm({ ...form, admin: e.target.checked })} />Admin</label>
          <Button type="submit" kind="main" icon="plus">Add</Button>
        </form>
        {fresh && <p className="secret" role="status">Password for <b>{fresh.who}</b>: <code>{fresh.password}</code> <small>Shown only once.</small><IconButton icon="close" label="Hide" size={15} onClick={() => setFresh(null)} /></p>}
      </Card>
      <Card title="Everyone" note={users && `${users.filter((u) => !u.off).length} active`}>
        <Sift what="Find someone" find={find} setFind={setFind} value={which} onChange={setWhich} options={[{ value: 'all', label: 'Everyone' }, { value: 'admin', label: 'Admins' }, { value: 'new', label: 'Never signed in' }, { value: 'off', label: 'Deactivated' }]} />
        <div className="table">
          <PickBar picks={picks}>
            {on.some((u) => !u.admin) && <Button onClick={() => patch(on.filter((u) => !u.admin), { admin: true }, (n) => `${people(n)} made admin.`)}>Make admin</Button>}
            {others.some((u) => u.admin) && <Button onClick={() => patch(others.filter((u) => u.admin), { admin: false }, (n) => `${people(n)} no longer admin.`)}>Remove admin</Button>}
            {off.length > 0 && <Button onClick={() => patch(off, { off: false }, (n) => `${people(n)} reactivated.`)}>Reactivate</Button>}
            {others.length > 0 && <Button kind="danger" onClick={async () => { if (await sure(others)) patch(others, { off: true }, (n) => `${people(n)} deactivated.`) }}>Deactivate</Button>}
          </PickBar>
          {rows.map((u) => (
            <div key={u.id} className={`person ${u.off ? 'faint' : ''} ${picks.has(u) ? 'picked' : ''}`}>
              {picks.box(u, u.name)}
              <Avatar name={u.name} color={paint(u.admin ? 'blue' : 'gray')} />
              <span className="grow">{u.name}{u.id === me.id && ' (you)'}<small>{u.email}</small></span>
              <small className="meta">{u.modules} {u.modules === 1 ? 'module' : 'modules'}<br />{u.lastSeen ? ago(+new Date(u.lastSeen)) : 'never signed in'}</small>
              {u.off ? <span className="badge">Deactivated</span> : <label className="tick"><input type="checkbox" checked={u.admin} onChange={(e) => void act(api.patch(`/admin/users/${u.id}`, { admin: e.target.checked }))} />Admin</label>}
              {!u.off && <Button kind="quiet" onClick={() => void reset(u)}>Reset password</Button>}
              {u.id !== me.id && <Button kind={u.off ? 'plain' : 'danger'} onClick={async () => { if (u.off || (await sure([u]))) void act(api.patch(`/admin/users/${u.id}`, { off: !u.off })) }}>{u.off ? 'Reactivate' : 'Deactivate'}</Button>}
            </div>
          ))}
          {users && !shown.length && <p className="hint">Nobody matches.</p>}
        </div>
        {more}
      </Card>
    </>
  )
}
