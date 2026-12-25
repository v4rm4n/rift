import '@fontsource-variable/onest'
import './styles.css'
import { domAnimation, LazyMotion, MotionConfig } from 'motion/react'
import { lazy, StrictMode, Suspense, useCallback, useEffect, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { placeOf, type Me, type Notice } from '../../shared/model.ts'
import { forgetText } from './engine/text.ts'
import { api } from './lib/api.ts'
import { applyPrefs, lastPrefs, look, savePrefs } from './lib/look.ts'
import { docs } from './lib/docs.ts'
import { go, nav } from './lib/nav.ts'
import { oops, say } from './lib/notes.ts'
import { jump, space } from './lib/session.ts'
import { pathNow, pathOf } from './lib/site.ts'
import { useStore } from './lib/store.ts'
import { connect, disconnect } from './lib/sync.ts'
import { startTips } from './lib/tips.ts'
import { loadTree, mod, world } from './lib/world.ts'
import { Login, type Asked, type Renew } from './screens/Login.tsx'
import { Space } from './screens/Space.tsx'
import { whyNot } from './screens/google.ts'
import { Overlays } from './ui/kit.tsx'

const Settings = lazy(() => import('./screens/Settings.tsx'))

/** Where a notice leads. After a # comes the mention in a doc that it is about. */
function lead(link: string) {
  const [path, seek] = link.split('#')
  if (seek) docs.set((v) => ({ seek, mode: v.mode === 'edit' ? 'rich' : v.mode }))
  go(path)
}
async function notices() {
  if (world.get().me?.guest) return
  for (const n of await api.get<Notice[]>('/notices')) {
    if (n.link && n.link === pathNow()) { await loadTree(); continue } // already looking at it
    await loadTree()
    say(n.text, n.link ? { action: { label: 'Look', run: () => lead(n.link!) } } : n.module && mod(n.module) ? { action: { label: 'Show', run: () => { if (!space.get().board) go(`/m/${n.module}`); else void jump(n.module!) } } } : {})
  }
}

/** Sign out here, or because the server ended the session. */
export async function signOut(ended = false) {
  if (!ended) await api.post('/auth/sign-out').catch(() => {})
  disconnect()
  location.assign(pathOf('/'))
}

function App() {
  const path = useStore(nav, (v) => v.path)
  const me = useStore(world, (v) => v.me)
  const calm = useStore(look, (v) => v.calm)
  const [state, setState] = useState<'loading' | 'out' | 'in'>('loading')
  const [notice, setNotice] = useState(whyNot)

  const [invite, setInvite] = useState<Asked | null>(null)
  const [renew, setRenew] = useState<Renew | null>(null)

  const enter = useCallback(async () => {
    const who = await api.get<Me | null>('/me')
    if (!who) { setState('out'); return }
    setRenew(who.renew ? { email: who.email!, name: who.name } : null)
    if (who.renew) { setState('out'); return }
    world.set({ me: who })
    applyPrefs(who.guest ? lastPrefs() : who.prefs)
    // Dates and reminders go by the clock where they are.
    const { timeZone: zone } = Intl.DateTimeFormat().resolvedOptions()
    if (!who.guest && zone && zone !== who.prefs.zone) savePrefs({ zone })
    await loadTree()
    if (who.guest) {
      const at = /^\/m\/([\w-]+)/.exec(pathNow())?.[1]
      const first = world.get().tree[0]
      if (pathNow() === '/login' || !first) { setState('out'); if (!first) setNotice('That link no longer opens anything.'); return }
      if (!mod(at)) go(`/m/${first.id}`, true)
    } else {
      if (/^\/(login|g\/|invite\/|reset\/)/.test(pathNow())) go('/', true)
      const at = /^\/m\/([\w-]+)/.exec(pathNow())?.[1]
      // A link to an object may still find it elsewhere, see `visit`.
      if (at && !mod(at) && !placeOf(pathNow())?.object) { go('/', true); say('That module doesn’t exist, or you don’t have access to it.') }
      void api.get('/focus').then((focusGroups) => world.set({ focusGroups })).catch(() => {})
    }
    disconnect()
    connect({ notice: () => void notices().catch(() => {}), bye: () => void signOut(true) })
    setState('in')
    void notices().catch(() => {})
  }, [])

  useEffect(() => {
    void (async () => {
      if (location.search) history.replaceState(null, '', pathOf(pathNow()))
      const link = /^\/g\/(\w+)$/.exec(pathNow())
      if (link) {
        try { go(`/m/${(await api.post(`/join/${link[1]}`)).module}`, true) } catch (e: any) { setNotice(e.message); go('/', true) }
      }
      const asked = /^\/invite\/([\w-]+)$/.exec(pathNow())?.[1]
      if (asked) {
        const who = await api.get<Me | null>('/me')
        if (who && !who.guest) say(`You’re already signed in as ${who.name}.`)
        else {
          try { const { email, by } = await api.get(`/invites/${asked}`); setInvite({ token: asked, email, by }); setState('out'); return } catch (e: any) { setNotice(e.message); go('/login', true) }
        }
      }
      const lost = /^\/reset\/([\w-]+)$/.exec(pathNow())?.[1]
      if (lost) {
        try { setRenew({ ...(await api.get<{ name: string; email: string }>(`/reset/${lost}`)), token: lost }); setState('out'); return } catch (e: any) { setNotice(e.message); go('/login', true) }
      }
      await enter()
    })().catch((e) => { oops(e); setState('out') })
  }, [enter])

  const settings = path.startsWith('/settings') && me && !me.guest
  const out = state === 'out' || (state === 'in' && path === '/login')
  return (
    <MotionConfig reducedMotion={calm ? 'always' : 'never'}>
      {out ? <Login key={renew ? 'renew' : 'in'} renew={renew} done={enter} notice={notice} invite={invite} /> : state === 'in' && (settings ? <Suspense><Settings path={path} /></Suspense> : <Space />)}
      <Overlays />
    </MotionConfig>
  )
}

applyPrefs(lastPrefs())
void document.fonts.load('20px Excalifont').then(() => { forgetText(); space.get().board?.redraw() })
startTips()
createRoot(document.getElementById('root')!).render(<StrictMode><LazyMotion features={domAnimation} strict><App /></LazyMotion></StrictMode>)
