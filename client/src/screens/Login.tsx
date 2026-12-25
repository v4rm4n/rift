import { m } from 'motion/react'
import { useEffect, useRef, useState } from 'react'
import { NUTSHELL } from '../../../shared/model.ts'
import { Board } from '../engine/board.ts'
import { Scene } from '../engine/scene.ts'
import { api } from '../lib/api.ts'
import { look } from '../lib/look.ts'
import { useSource } from '../lib/source.ts'
import { pathNow } from '../lib/site.ts'
import { setPreview, setTree, world } from '../lib/world.ts'
import { Icon, Logo } from '../ui/icons.tsx'
import { Button, Panel, spring } from '../ui/kit.tsx'
import ChartTip from '../ui/ChartTip.tsx'
import { company, FIGURE, furnish, hint, holeId, holes, levelOf, LEVELS, liven, press, scenery, usher, type Act } from './burrow.ts'

const GoogleMark = () => (
  <svg width="19" height="19" viewBox="0 0 48 48" aria-hidden><path fill="#ea4335" d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z" /><path fill="#4285f4" d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z" /><path fill="#fbbc05" d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z" /><path fill="#34a853" d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z" /></svg>
)

export type Asked = { token: string; email: string; by: string }
/** Choosing a new password, from an emailed link or, without one, after a temporary password. */
export type Renew = { email: string; name: string; token?: string }

/** The way in. Someone holding an invite sees who asked them, and makes their account right here. */
export function Login({ done, notice, invite, renew }: { done: () => Promise<void>; notice?: string; invite?: Asked | null; renew?: Renew | null }) {
  const root = useRef<HTMLDivElement>(null)
  const board = useRef<Board | null>(null)
  const [email, setEmail] = useState(invite?.email ?? renew?.email ?? '')
  const [name, setName] = useState('')
  const [password, setPassword] = useState('')
  const [error, setError] = useState(notice ?? '')
  const [busy, setBusy] = useState(false)
  const [leaving, setLeaving] = useState(false)

  const [google, setGoogle] = useState(false)
  const source = useSource()
  useEffect(() => { void api.get('/door').then((d) => setGoogle(d.google)).catch(() => {}) }, [])
  const viaGoogle = () => {
    setBusy(true)
    setError('')
    void api.post('/auth/sign-in/social', { to: pathNow() })
      .then((r) => location.assign(r.url))
      .catch((e) => { setError(e.message); setBusy(false) })
  }

  const [depth, setDepth] = useState(0)
  const [shown, setShown] = useState<Board | null>(null)
  const move = useRef({ down: () => {}, up: () => {} })

  useEffect(() => {
    const none = () => {}
    const before = world.get().tree
    const tree = holes()
    setTree(tree)
    const { width: w, height: h } = root.current!.getBoundingClientRect()
    const calm = look.get().calm
    LEVELS.forEach((l, i) => setPreview(holeId(i), furnish(i, w, h), l.ground, [FIGURE]))
    // One scene for each depth, so whatever visitors draw on the way down is there on the way up.
    const scenes: Scene[] = []
    const acts = new Map<Scene, Act>()
    const sceneAt = (d: number) => {
      if (!scenes[d]) {
        const s = scenes[d] = new Scene(holeId(d), false)
        s.setBackground(levelOf(d).ground)
        s.setGroup(FIGURE)
        s.put(furnish(d, w, h))
        s.forget()
        company(s, d)
        acts.set(s, { depth: d, w, h, since: performance.now(), posed: false, moving: false, share: 0 })
      }
      return scenes[d]
    }
    const still = { x: -w / 2, y: -h / 2, z: 1 }
    let at = 0
    const down = () => {
      if (b.diving) return
      const inner = sceneAt(at + 1)
      acts.get(inner)!.since = performance.now() + 260
      b.enter(b.scene.all().find((o) => o.type === 'module')!, inner, still, () => setDepth(++at))
    }
    const up = () => {
      if (!at || b.diving) return
      const outer = sceneAt(at - 1)
      b.exit(outer.all().find((o) => o.type === 'module'), outer, still, () => setDepth(--at))
    }
    move.current = { down, up }
    const b = new Board(root.current!, sceneAt(0), {
      makeModule: none, open: down, leave: up, pickImage: none, menu: none, comment: none, copyObjects: async () => [],
      // The way down can't be erased.
      removeObjects: (l) => b.scene.remove(l.filter((o) => o.type !== 'module').map((o) => o.id)), undo: () => b.scene.undo(), redo: () => b.scene.redo(),
      press: (p, o, touch) => press(b.scene, acts.get(b.scene)!, p, o, touch), hint: (p, o) => hint(b.scene, p, o),
    })
    b.plain = true
    b.calm = calm
    b.backdrop = (g, s, now, pointer) => { const act = acts.get(s); if (act) scenery(g, now, pointer, act, calm) }
    b.decor = (g, s, now) => { const act = acts.get(s); if (!act) return false; if (!calm) liven(s, now, act, s !== b.scene || b.dragging || !!b.diving); usher(g, s, now, act, calm); return !calm }
    board.current = b
    setShown(b)
    b.jump(still)
    b.tool('pencil')
    b.ui.set((u) => ({ style: { ...u.style, stroke: 'blue', width: 4 } }))
    void document.fonts.load('20px Excalifont').then(b.redraw)
    return () => {
      board.current = null
      b.destroy()
      for (const s of scenes) s.destroy()
      if (world.get().tree === tree) setTree(before)
    }
  }, [])

  const submit = async (e: React.FormEvent) => {
    e.preventDefault()
    setBusy(true)
    setError('')
    try {
      if (invite) await api.post(`/invites/${invite.token}`, { name, password })
      else if (renew) await api.post(renew.token ? `/reset/${renew.token}` : '/password', { password })
      else await api.post('/auth/sign-in/email', { email: email.trim(), password })
      setLeaving(true) // fly into the card while the space loads
      const b = board.current
      if (b && !b.calm) { const s = b.size(); b.flyTo({ z: 5, x: -s.w / 10, y: -s.h / 10 }, 460) }
      await Promise.all([done(), new Promise((r) => setTimeout(r, look.get().calm ? 0 : 400))])
    } catch (err: any) {
      setError(err.status === 401 ? 'That email and password don’t match.' : err.status === 429 ? 'Too many tries. Wait a minute and try again.' : err.message)
      setBusy(false)
      setLeaving(false)
    }
  }

  const known = !!invite || !!renew // so all that is missing is a password
  return (
    <div className="login">
      <div ref={root} className="board" />
      {shown && !leaving && <ChartTip board={shown} />}
      <m.form className="panel gate" onSubmit={submit} initial={{ opacity: 0, scale: 0.94 }} animate={leaving ? { opacity: 0, scale: 3.2 } : { opacity: 1, scale: 1 }} transition={leaving ? { duration: 0.42, ease: [0.6, 0, 0.8, 0.4] } : spring}>
        <header><Logo size={44} /><h1>Rift</h1></header>
        <p className="nut">{NUTSHELL}</p>
        {invite && <p><b>{invite.by}</b> invited you. Come on in!</p>}
        {renew && <p>Welcome{renew.token ? ' back' : ''}, <b>{renew.name}</b>. {renew.token ? 'Choose a new password.' : 'That password was only temporary. Choose one of your own.'}</p>}
        <label className="field">Email<input type="email" name="email" autoComplete="username" required autoFocus={!known} readOnly={known} value={email} onChange={(e) => setEmail(e.target.value)} /></label>
        {invite && <label className="field">Your name<input name="name" autoComplete="name" required autoFocus maxLength={80} value={name} onChange={(e) => setName(e.target.value)} /></label>}
        <label className="field">{known ? 'Pick a password' : 'Password'}<input type="password" name="password" autoComplete={known ? 'new-password' : 'current-password'} required autoFocus={!!renew} minLength={known ? 8 : undefined} placeholder={known ? 'At least 8 characters' : undefined} value={password} onChange={(e) => setPassword(e.target.value)} /></label>
        {error && <p className="error" role="alert">{error}</p>}
        <Button kind="main" type="submit" disabled={busy}>{busy ? 'Opening…' : invite ? 'Join Rift' : renew ? 'Save and dive in' : 'Dive in'}<Icon name="right" size={16} /></Button>
        {google && !renew && <><span className="or">or</span><Button disabled={busy} onClick={viaGoogle}><GoogleMark />Continue with Google</Button></>}
        {renew ? null : invite ? google && <small>With Google, use {invite.email}.</small> : <small>No account? Ask your admin to invite you.</small>}
        {source && <small><a className="textlink" href={source} target="_blank" rel="noreferrer">Source code</a></small>}
      </m.form>
      {depth > 0 && !leaving && (
        <Panel from="bottom" className="strip hole" label="Rabbit hole">
          <Button kind="quiet" icon="up" onClick={() => move.current.up()}>Back up</Button>
          <span>{depth} {depth === 1 ? 'level' : 'levels'} down</span>
        </Panel>
      )}
      <button type="button" className="unseen" onClick={() => move.current.down()}>Go down the rabbit hole</button>
    </div>
  )
}
