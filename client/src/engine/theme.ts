import { HUES, type Hue } from '../../../shared/model.ts'

/**
 * A theme redefines the named colours, so drawings follow it: "ink" is black on
 * Paper and white on Carbon. Custom #rrggbb colours stay as picked.
 */
export type Theme = { id: string; name: string; dark: boolean; paper: string; hues: Record<Hue, string> }

const t = (id: string, name: string, dark: boolean, paper: string, hues: string): Theme => {
  const h = hues.split(' ')
  return { id, name, dark, paper, hues: Object.fromEntries(HUES.map((n, i) => [n, h[i]])) as Record<Hue, string> }
}

//                                        ink     red     blue    yellow  orange  green   teal    purple  pink    brown   gray
export const THEMES: Theme[] = [
  t('paper', 'Paper', false, '#ffffff', '#1a1a1e #e5322d #1f5eea #ffc800 #f5791f #1b9654 #0e93a2 #7943d6 #e2408d #8a5a3c #8b8f98'),
  t('linen', 'Linen', false, '#f8f5ee', '#221e18 #d3362b #2458c9 #f2b705 #d9661a #24804a #147f8a #6c42bd #c93b7d #82553a #8b857a'),
  t('mist', 'Mist', false, '#eff2f6', '#151c28 #d92f3a #1c57d9 #f7bd0a #df661b #158050 #0b7f92 #6a40cc #cd3a82 #7b563f #808997'),
  t('carbon', 'Carbon', true, '#131315', '#f5f5f2 #ff5a4f #5a92ff #ffd338 #ff9447 #45cf86 #3cc8d6 #ab84ff #ff77b4 #c99772 #8e929c'),
  t('slate', 'Slate', true, '#18202c', '#eef2f8 #ff6b66 #6fa3ff #ffd257 #ff9d5c #5cd39a #55cbdc #b494ff #ff86ba #cda184 #8f9bae'),
  t('pine', 'Pine', true, '#16211d', '#eff4ee #ff7065 #78abf5 #fbd05e #fb9f62 #62d197 #5ccabf #b99bf5 #f98bb6 #cda483 #8fa198'),
]
/** Themes that are no longer here, and what comes closest. */
const GONE: Record<string, string> = { blueprint: 'slate', chalkboard: 'pine', plum: 'slate', signal: 'linen' }

export const themeOf = (id: string) => THEMES.find((x) => x.id === (GONE[id] ?? id)) ?? THEMES[0]

let now = THEMES[0]
let cache = new Map<string, string>()
export function useTheme(theme: Theme) { now = theme; cache = new Map() }
export const theme = () => now

const rgb = (hex: string) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16))
export function mix(a: string, b: string, part: number): string {
  const [x, y] = [rgb(a), rgb(b)]
  return `#${x.map((v, i) => Math.round(v * part + y[i] * (1 - part)).toString(16).padStart(2, '0')).join('')}`
}
const luminance = (hex: string) => {
  const [r, g, b] = rgb(hex).map((v) => (v /= 255) <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)
  return 0.2126 * r + 0.7152 * g + 0.0722 * b
}

/** Resolve a stored colour ("red", "red.soft", "#a1b2c3") to hex under the current theme. */
export function paint(c: string, on: Theme = now): string {
  if (c[0] === '#') return c
  const key = on === now ? c : ''
  const hit = key && cache.get(key)
  if (hit) return hit
  const [name, soft] = c.split('.')
  const base = name === 'paper' ? on.paper : on.hues[name as Hue] ?? on.hues.ink
  const out = soft ? mix(base, on.paper, on.dark ? 0.34 : 0.24) : base
  if (key) cache.set(key, out)
  return out
}
/** Canvas backgrounds use a much lighter tint, so drawings stay readable on them. */
export const ground = (c: string, on: Theme = now) => (c === 'paper' || c[0] === '#' ? paint(c, on) : mix(on.hues[c.split('.')[0] as Hue] ?? on.paper, on.paper, on.dark ? 0.16 : 0.09))
/** Black or white, whichever reads better on a colour. */
export const readable = (hex: string) => (luminance(hex) > 0.3 ? '#1a1a1e' : '#ffffff')
