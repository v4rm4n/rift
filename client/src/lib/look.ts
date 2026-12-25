import { DEFAULT_PREFS, type Prefs } from '../../../shared/model.ts'
import { HUES } from '../../../shared/model.ts'
import { mix, readable, themeOf, useTheme } from '../engine/theme.ts'
import { api } from './api.ts'
import { oops } from './notes.ts'
import { space } from './session.ts'
import { Store } from './store.ts'
import { world } from './world.ts'

/** Themes, panel material and motion, applied to both the page and the canvas. */
export const look = new Store({ theme: 'paper', calm: false, bubbles: true, snap: true })
const KEY = 'rift-look'

export function applyTheme(id: string) {
  const t = themeOf(id)
  useTheme(t)
  const s = document.documentElement.style
  const { ink } = t.hues
  s.setProperty('--paper', t.paper)
  for (const h of HUES) s.setProperty(`--${h}`, t.hues[h])
  s.setProperty('--panel', t.dark ? mix(ink, t.paper, 0.09) : mix('#ffffff', t.paper, 0.6))
  s.setProperty('--item', t.dark ? mix(ink, t.paper, 0.16) : mix(ink, t.paper, 0.045))
  s.setProperty('--rule', mix(ink, t.paper, t.dark ? 0.26 : 0.16))
  s.setProperty('--muted', mix(ink, t.paper, 0.66))
  s.setProperty('--on-blue', readable(t.hues.blue))
  s.setProperty('--on-red', readable(t.hues.red))
  s.colorScheme = t.dark ? 'dark' : 'light'
  document.querySelector('meta[name=theme-color]')?.setAttribute('content', t.paper)
  look.set({ theme: t.id })
  space.get().board?.redraw()
}

export function applyPrefs(p: Prefs) {
  applyTheme(p.theme)
  const calm = p.motion === 'calm' || matchMedia('(prefers-reduced-motion: reduce)').matches
  document.documentElement.dataset.material = p.material
  document.documentElement.dataset.motion = calm ? 'calm' : 'full'
  look.set({ calm, bubbles: p.bubbles, snap: p.snap })
  const b = space.get().board
  if (b) { b.calm = calm; b.grid = p.grid; b.snapping = p.snap; b.redraw() }
  localStorage.setItem(KEY, JSON.stringify(p))
}
/** The look from last time, so there is no flash while the account loads. */
export const lastPrefs = (): Prefs => { try { return { ...DEFAULT_PREFS, ...JSON.parse(localStorage.getItem(KEY) ?? '{}') } } catch { return DEFAULT_PREFS } }

export function savePrefs(change: Partial<Prefs>) {
  const me = world.get().me
  const prefs = { ...(me?.prefs ?? lastPrefs()), ...change }
  if (me) world.set({ me: { ...me, prefs } })
  applyPrefs(prefs)
  if (me && !me.guest) void api.put('/prefs', prefs).catch(oops)
}
