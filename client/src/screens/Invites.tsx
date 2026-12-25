import { useCallback, useEffect, useState } from 'react'
import type { Invite, InviteAsk } from '../../../shared/model.ts'
import { api } from '../lib/api.ts'
import { copy } from '../lib/copy.ts'
import { ask, oops, say } from '../lib/notes.ts'
import { useStore } from '../lib/store.ts'
import { loadTree, world } from '../lib/world.ts'
import { ago, Button, Card, IconButton } from '../ui/kit.tsx'
import { Picker } from '../ui/Picker.tsx'
import { count, PickBar, Sift, usePicks, useSteps } from '../ui/Pick.tsx'

const left = (until: number) => {
  const h = (until - Date.now()) / 3_600_000
  return h <= 0 ? 'the link has run out' : h < 1 ? 'less than an hour left' : h < 48 ? `${Math.floor(h)} h left` : `${Math.round(h / 24)} days left`
}

const Addresses = ({ value, onChange }: { value: string; onChange: (v: string) => void }) => (
  <label className="field">Addresses<textarea required rows={2} placeholder="one@example.com, two@example.com" value={value} onChange={(e) => onChange(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) e.currentTarget.form!.requestSubmit() }} /></label>
)
const have = (known: string[]) => known.length > 0 && `${known.join(', ')} ${known.length === 1 ? 'has' : 'have'} an account already.`

const STATE: Record<InviteAsk['state'], string> = { open: 'Waiting', invited: 'Invited', joined: 'Joined', declined: 'Declined', lapsed: 'Invite ran out' }

/** For everyone who isn't an admin: name people, and an admin sends the invites. */
export function AskForInvites() {
  const [list, setList] = useState<InviteAsk[] | null>(null)
  const tree = useStore(world, (v) => v.tree)
  const load = useCallback(() => { api.get('/invite-asks').then(setList).catch(oops) }, [])
  useEffect(load, [load, tree])
  const [emails, setEmails] = useState('')
  const [note, setNote] = useState('')
  const [busy, setBusy] = useState(false)
  const picks = usePicks(list ?? [], (a) => a.id)
  const send = async (e: React.FormEvent) => {
    e.preventDefault()
    setBusy(true)
    try {
      const r = await api.post('/invite-asks', { emails, note })
      say([
        r.asked && `Asked for ${count(r.asked, 'person', 'people')}. You’ll hear when an admin decides.`,
        have(r.known),
        r.invited && `${count(r.invited, 'person is', 'people are')} invited already.`,
        r.waiting && `${count(r.waiting, 'request')} of yours ${r.waiting === 1 ? 'is' : 'are'} still waiting.`,
      ].filter(Boolean).join(' '), { bad: !r.asked && !r.invited })
      setEmails('')
      setNote('')
      load()
    } catch (err) { oops(err) }
    setBusy(false)
  }
  const drop = (some: InviteAsk[]) => void picks.each(some, (a) => api.del(`/invite-asks/${a.id}`), (n) => `${count(n, 'request')} taken off the list.`).then(load)
  return (
    <>
      <Card title="Who should join?" note="An admin looks at your request and sends the invites. The email says it comes from you.">
        <form className="invite" onSubmit={(e) => void send(e)}>
          <Addresses value={emails} onChange={setEmails} />
          <label className="field">Note for the admins, if it helps<input value={note} maxLength={300} placeholder="Who they are, or what they’ll work on" onChange={(e) => setNote(e.target.value)} /></label>
          <div className="row end"><Button type="submit" kind="main" icon="send" disabled={busy || !emails.trim()}>{busy ? 'Asking…' : 'Ask an admin'}</Button></div>
        </form>
      </Card>
      {!!list?.length && (
        <Card title="Your requests">
          <div className="table">
            {list.length > 1 && <PickBar picks={picks}><Button onClick={() => drop(picks.list)}>Take off the list</Button></PickBar>}
            {list.map((a) => (
              <div key={a.id} className={`person ${picks.has(a) ? 'picked' : ''}`}>
                {list.length > 1 && picks.box(a, a.email)}
                <span className="grow">{a.email}<small>asked {ago(a.at)}{a.note && `, “${a.note}”`}</small></span>
                <span className="badge">{STATE[a.state]}</span>
                <IconButton icon="close" label={a.state === 'open' ? `Withdraw the request for ${a.email}` : `Take ${a.email} off the list`} size={16} onClick={() => drop([a])} />
              </div>
            ))}
          </div>
        </Card>
      )}
    </>
  )
}

/** For admins: the people others would like to have here. */
function Asks({ list, mail, load }: { list: InviteAsk[]; mail: boolean; load: () => void }) {
  const [busy, setBusy] = useState(false)
  const picks = usePicks(list, (a) => a.id)
  if (!list.length) return null
  const decide = async (some: InviteAsk[], approve: boolean) => {
    setBusy(true)
    try {
      const r = await api.post('/admin/invite-asks', { ids: some.map((a) => a.id), approve })
      const who = some.length === 1 ? some[0].by.name : 'Whoever asked'
      if (!approve) say(`Declined. ${who} will be told.`)
      else if (r.unsent) say(`${count(r.unsent, 'email')} didn’t go out, see below.`, { bad: true })
      else say(mail ? `${count(some.length, 'person', 'people')} invited. ${who} will be told.` : 'Invited. Copy the link below and pass it on.')
    } catch (e) { oops(e) }
    setBusy(false)
    load()
    void loadTree().catch(oops)
  }
  return (
    <Card title="Waiting for you" note="People others would like to have here. The invite goes out in the name of whoever asked.">
      <div className="table">
        {list.length > 1 && (
          <PickBar picks={picks}>
            <Button kind="main" disabled={busy} onClick={() => void decide(picks.list, true)}>Invite</Button>
            <Button disabled={busy} onClick={() => void decide(picks.list, false)}>Decline</Button>
          </PickBar>
        )}
        {list.map((a) => (
          <div key={a.id} className={`person ${picks.has(a) ? 'picked' : ''}`}>
            {list.length > 1 && picks.box(a, a.email)}
            <span className="grow">{a.email}<small>{a.by.name} asked {ago(a.at)}{a.note && `, “${a.note}”`}</small></span>
            <Button kind="main" disabled={busy} onClick={() => void decide([a], true)}>Invite</Button>
            <Button disabled={busy} onClick={() => void decide([a], false)}>Decline</Button>
          </div>
        ))}
      </div>
    </Card>
  )
}

/** Asking people to join: many addresses at once, and what became of them. */
export function Invites() {
  const [d, setD] = useState<{ mail: boolean; mailProblem: string | null; base: string; list: Invite[]; asks: InviteAsk[] } | null>(null)
  const load = useCallback(() => { api.get('/admin/invites').then(setD).catch(oops) }, [])
  const asks = useStore(world, (v) => v.shares.asks)
  useEffect(load, [load, asks])
  const me = useStore(world, (v) => v.me)!
  const [test, setTest] = useState<{ to: string; problem?: string | null } | null>(null)
  const [emails, setEmails] = useState('')
  const [admin, setAdmin] = useState(false)
  const [teams, setTeams] = useState<{ id: string; name: string }[]>([])
  const [team, setTeam] = useState('')
  useEffect(() => { if (me.team !== undefined) api.get('/admin/teams').then((r) => setTeams(r.teams)).catch(oops) }, [me.team])
  const [busy, setBusy] = useState(false)
  const [find, setFind] = useState('')
  const all = d?.list ?? []
  const q = find.trim().toLowerCase()
  const shown = all.filter((i) => i.email.includes(q))
  const picks = usePicks(shown, (i) => i.id)
  const [rows, more] = useSteps(shown)
  if (!d) return null

  const invite = async (e: React.FormEvent) => {
    e.preventDefault()
    setBusy(true)
    try {
      const r = await api.post('/admin/invites', { emails, admin, team })
      const parts = [
        r.made && `${count(r.made, 'person', 'people')} invited.`,
        r.unsent && `${count(r.unsent, 'email')} didn’t go out, see below.`,
        have(r.known),
        r.waiting && `${count(r.waiting, 'person was', 'people were')} invited before.`,
      ].filter(Boolean)
      say(parts.join(' '), { bad: r.unsent > 0 || !r.made })
      setEmails('')
      setAdmin(false)
      load()
    } catch (err) { oops(err) }
    setBusy(false)
  }
  const tryOut = async () => {
    const to = await ask({ title: 'Send a test email', body: 'It goes out with the same settings as the invites.', yes: 'Send', input: { label: 'To', value: me.email ?? '' } })
    if (!to) return
    setTest({ to })
    api.post('/admin/mail-test', { to }).then(setTest).catch((e) => { setTest(null); oops(e) })
  }
  const again = (some: Invite[]) => void picks.each(some, (i) => api.post(`/admin/invites/${i.id}`, { send: true }), (n) => `${count(n, 'invite')} sent again, with a new link.`).then(load)
  const cancel = (some: Invite[]) => void picks.each(some, (i) => api.del(`/admin/invites/${i.id}`), (n) => `${count(n, 'invite')} cancelled. The link no longer works.`).then(load)
  const renew = (i: Invite) => void api.post(`/admin/invites/${i.id}`).then((r) => copy(r.link, `New link for ${i.email} copied.`)).then(load).catch(oops)
  const stuck = /^https?:\/\/(localhost|127\.|\[::1\])/.test(d.base)

  return (
    <>
      <Asks list={d.asks} mail={d.mail} load={load} />
      <Card title="Invite people" note={d.mail ? 'Each person gets an email with a link of their own. They pick a password, or use Google where that is on.' : d.mailProblem ? 'Until email works, you get a link for each person to pass on yourself.' : 'Email isn’t set up, so you get a link for each person to pass on yourself. The RIFT_SMTP settings in the example env turn email on.'} action={d.mail && <Button kind="quiet" disabled={!!test && test.problem === undefined} onClick={() => void tryOut()}>Send a test</Button>}>
        {d.mailProblem && <p className="error" role="alert">Email is off. {d.mailProblem} Change it in .env, then run docker compose up -d.</p>}
        {test && <p className={test.problem ? 'error' : 'hint'} role="status">{test.problem === undefined ? `Sending a test to ${test.to}…` : test.problem ?? `Sent to ${test.to}. If it doesn’t show up in a minute, look in spam.`}</p>}
        <form className="invite" onSubmit={(e) => void invite(e)}>
          <Addresses value={emails} onChange={setEmails} />
          <div className="row end">
            {stuck && <p className="hint grow">These links start with {d.base}, which only opens on this machine. For others, open Rift by an address they can reach.</p>}
            {teams.length > 0 && <Picker label="Which team they join" value={team} fixed={[{ id: '', label: 'As individuals' }]} items={teams.map((t) => ({ id: t.id, label: t.name }))} empty="No team by that name." onPick={setTeam} />}
            <label className="tick"><input type="checkbox" checked={admin} onChange={(e) => setAdmin(e.target.checked)} />As admin</label>
            <Button type="submit" kind="main" icon={d.mail ? 'send' : 'link'} disabled={busy || !emails.trim()}>{busy ? 'Inviting…' : d.mail ? 'Send invites' : 'Make links'}</Button>
          </div>
        </form>
      </Card>
      {all.length > 0 && (
        <Card title="Invited, not here yet" note="A link works once and lasts 7 days.">
          {all.length > 5 && <Sift what="Find an invite" find={find} setFind={setFind} />}
          <div className="table">
            {all.length > 1 && (
              <PickBar picks={picks}>
                {d.mail && <Button icon="send" onClick={() => again(picks.list)}>Send again</Button>}
                <Button icon="copy" onClick={() => void copy(picks.list.map((i) => `${i.email} ${i.link}`).join('\n'), `${count(picks.list.length, 'link')} copied, one a line.`)}>Copy links</Button>
                <Button kind="danger" onClick={() => cancel(picks.list)}>Cancel invites</Button>
              </PickBar>
            )}
            {rows.map((i) => {
              const over = i.until <= Date.now()
              return (
                <div key={i.id} className={`person ${picks.has(i) ? 'picked' : ''}`}>
                  {all.length > 1 && picks.box(i, i.email)}
                  <span className="grow">{i.email}<small className={i.problem ? 'error' : ''}>{i.problem ? `Email didn’t go out. ${i.problem}` : `${i.sentAt ? `emailed ${ago(i.sentAt)}` : `link made ${ago(i.at)}`}, ${left(i.until)}${i.for ? `, for ${i.for}` : ''}`}</small></span>
                  {i.admin && <span className="badge">Admin</span>}
                  {over ? <Button icon="link" onClick={() => renew(i)}>New link</Button> : <Button icon="copy" onClick={() => void copy(i.link, `Link for ${i.email} copied.`)}>Copy link</Button>}
                  {d.mail && <Button icon="send" disabled={picks.busy} onClick={() => again([i])}>Send again</Button>}
                  <IconButton icon="close" label={`Cancel the invite for ${i.email}`} size={16} onClick={() => cancel([i])} />
                </div>
              )
            })}
            {!shown.length && <p className="hint">No invite for that address.</p>}
          </div>
          {more}
        </Card>
      )}
    </>
  )
}
