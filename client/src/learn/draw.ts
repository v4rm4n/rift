import type { Block } from '../../../shared/body.ts'
import type { ChartKind, RiftFile, RiftModule } from '../../../shared/model.ts'

/** Short ways to write down drawings for lessons and templates. */
type Raw = Record<string, unknown> & { id: string }
let seed = 1
const on = (o: Raw): Raw => ({ seed: (seed = (seed * 48271) % 2147483647), ...o })

export const note = (id: string, x: number, y: number, text: string, hue = 'yellow', w = 210, h = 120): Raw =>
  on({ id, type: 'note', x, y, w, h, text, fill: `${hue}.soft`, fillStyle: 'solid', stroke: 'none' })
export const box = (id: string, x: number, y: number, w: number, h: number, text = '', more: object = {}): Raw =>
  on({ id, type: 'rect', x, y, w, h, text, round: true, ...more })
export const words = (id: string, x: number, y: number, text: string, size = 20, more: object = {}): Raw => {
  const l = text.split('\n')
  return on({ id, type: 'text', x, y, w: Math.max(...l.map((t) => t.length)) * size * 0.52, h: l.length * size * 1.28, text, size, align: 'left', ...more })
}
/** A connector between two things, by their ids. */
export const arrow = (id: string, from: string, to: string, more: object = {}): Raw =>
  on({ id, type: 'link', from: { id: from, u: 0.5, v: 0.5 }, to: { id: to, u: 0.5, v: 0.5 }, ...more })
/** The card of a module nested in this one. */
export const card = (m: RiftModule, x: number, y: number, w = 320, h = 210): Raw => on({ id: `p:${m.id}`, type: 'module', module: m.id, x, y, w, h })

const key = (i: number) => (i < 62 ? `a${'0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz'[i]}` : 'az')
export function table(id: string, x: number, y: number, cells: string[][], widths: number[] = [], more: object = {}): Raw {
  const o: Raw = { id, type: 'table', x, y, w: 1, h: 1, fill: 'blue.soft', align: 'left', size: 18, ...more }
  cells[0].forEach((_, c) => { o[`c:${c}`] = [key(c), widths[c] ?? 130, c === 0] })
  cells.forEach((row, r) => { o[`r:${r}`] = [key(r), 0, r === 0]; row.forEach((t, c) => { if (t) o[`x:${r}:${c}`] = t }) })
  return on(o)
}
export function list(id: string, x: number, y: number, items: string[], done = 0, w = 280): Raw {
  const o: Raw = { id, type: 'list', x, y, w, h: items.length * 42, align: 'left', size: 20, 'c:a': ['a0', w, false] }
  items.forEach((t, i) => { o[`r:${i}`] = [key(i), 0, i < done]; o[`x:${i}:a`] = t })
  return on(o)
}
export const para = (text: string): Block => ({ type: 'paragraph', content: [{ type: 'text', text }] })
export const head = (text: string): Block => ({ type: 'heading', attrs: { level: 2 }, content: [{ type: 'text', text }] })
export const doc = (id: string, x: number, y: number, text: string, body: Block[], more: object = {}): Raw =>
  on({ id, type: 'doc', x, y, w: 320, h: 380, text, body, align: 'left', font: 'plain', size: 15, width: 1.6, ...more })
export const chart = (id: string, x: number, y: number, source: string, text: string, kind: ChartKind = 'bar', more: object = {}): Raw =>
  on({ id, type: 'chart', x, y, w: 470, h: 300, chart: kind, source, text, align: 'left', size: 15, ...more })

/** A stroke drawn by hand, through points measured from its own corner. */
export const ink = (id: string, x: number, y: number, pts: [number, number][], more: object = {}): Raw => {
  const [l, t] = [Math.min(...pts.map((p) => p[0])), Math.min(...pts.map((p) => p[1]))]
  const [w, h] = [Math.max(...pts.map((p) => p[0])) - l, Math.max(...pts.map((p) => p[1])) - t]
  return on({ id, type: 'draw', x: x + l, y: y + t, w, h, pw: w, ph: h, pts: pts.flatMap(([a, b]) => [a - l, b - t, 0.5]), ...more })
}
/** A picture, by the name its upload has in the lesson. */
export const image = (id: string, x: number, y: number, w: number, h: number, text: string, asset: string, more: object = {}): Raw =>
  on({ id, type: 'image', x, y, w, h, text, asset, ...more })

/** A module, its objects from bottom to top. The colour is that of its card. */
export const mod = (id: string, title: string, color: string, objects: Raw[], modules: RiftModule[] = []): RiftModule =>
  ({ id, title, color, background: 'paper', groups: [], modules, objects: objects.map((o, i) => ({ ...o, z: key(i) })) })
export const file = (root: RiftModule, assets: Record<string, string> = {}): RiftFile => ({ type: 'rift', version: 1, root, assets })
/** Uploads the way a .rift file holds them. */
export async function packed(media: Record<string, string> = {}): Promise<Record<string, string>> {
  const all = await Promise.all(Object.entries(media).map(async ([id, from]) => {
    const r = await fetch(from)
    if (!r.ok) throw new Error('A picture or video for this couldn’t be fetched. Try again.')
    const b = await r.blob()
    return [id, await new Promise<string>((done, fail) => { const f = new FileReader(); f.onload = () => done(String(f.result)); f.onerror = () => fail(f.error); f.readAsDataURL(b) })]
  }))
  return Object.fromEntries(all)
}
