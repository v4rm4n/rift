import type { Obj } from '../../../shared/model.ts'
import type { Pt } from './geom.ts'
import { convert, drawLines, gen, type Part, type Pen } from './paint.ts'
import { cellText, lines } from './table.ts'
import { layout, onForget } from './text.ts'
import { paint, readable, theme } from './theme.ts'

/**
 * Charts, loaded the first time one is on screen. A chart turns the text in a table
 * into numbers, lays itself out once for each version of both, and is drawn with the
 * same shaky pen as everything else.
 */

/** Series colours in a fixed order. Neighbours stay apart for colour-blind readers too, on every theme's paper. */
const LIGHT = ['#257de0', '#f47230', '#00b894', '#f2a600', '#ee7fac', '#008a17', '#6a4ce2', '#ec4647']
const DARK = ['#338ced', '#e76624', '#00a888', '#d28e05', '#e24d8b', '#0aac23', '#9887ef', '#eb6263']
const REST = 8
export const hue = (slot: number) => (slot === REST ? paint('gray') : (theme().dark ? DARK : LIGHT)[slot])
/** How many series each kind can tell apart. */
const ROOM = { bar: 8, line: 8, area: 8, pie: 1, scatter: 3 }

export type Series = { id: string; name: string; slot: number; values: (number | null)[] }
export type Data = { labels: string[]; series: Series[]; over: number; unit: [string, string]; along: string }

const NUMBER = /^([^\d\s.,+-]{0,3})\s?([+-]?(?:\d[\d,\s]*)?(?:\.\d+)?)\s?([KMBkmb]?)(%|[^\d\s]{0,3})$/
/** Reads "1,200", "$4.5", "-12 %" or "3.2k". */
export function number(text: string): { n: number; pre: string; post: string } | null {
  const minus = /^[-−]\s?(?=\D)/.test(text)
  const m = NUMBER.exec(text.trim().replace(/^[-−]\s?(?=\D)/, '').replace('−', '-'))
  if (!m || !/\d/.test(m[2])) return null
  const n = Number(m[2].replace(/[,\s]/g, '')) * ({ k: 1e3, m: 1e6, b: 1e9 }[m[3].toLowerCase()] ?? 1)
  return Number.isFinite(n) ? { n: minus ? -n : n, pre: m[1], post: m[4] } : null
}

type Side = { along: { id: string }[]; points: { id: string; track: [string, number, boolean] }[]; text: (p: string, l: string) => string; head: boolean }
/** A table as lines of data: its columns, or its rows when flipped. */
function side(o: Obj, t: Obj): Side {
  const [rows, cols] = [lines(t, 'r'), lines(t, 'c')]
  const [along, points] = o.flip ? [rows, cols] : [cols, rows]
  const text = o.flip ? (p: string, l: string) => cellText(t, l, p).trim() : (p: string, l: string) => cellText(t, p, l).trim()
  const first = points[0]
  const head = points.length > 1 && (first.track[2] || along.slice(1).some((l) => { const x = text(first.id, l.id); return !!x && !number(x) }))
  return { along, points, text, head }
}
const naming = (o: Obj, s: Side) => (o.labels === '-' ? null : s.along.find((l) => l.id === o.labels)?.id ?? (s.along.length > 1 ? s.along[0].id : null))
const letter = (i: number): string => (i >= 26 ? letter(Math.floor(i / 26) - 1) : '') + String.fromCharCode(65 + (i % 26))

/** Every line of the table a chart can use, for choosing between them. */
export function choices(o: Obj, t: Obj): { id: string; name: string; naming: boolean; numbers: boolean }[] {
  const s = side(o, t)
  const by = naming(o, s)
  const body = s.head ? s.points.slice(1) : s.points
  return s.along.map((l, i) => ({
    id: l.id, naming: l.id === by, numbers: body.some((p) => number(s.text(p.id, l.id))),
    name: (s.head && s.text(s.points[0].id, l.id)) || `${o.flip ? 'Row' : 'Column'} ${o.flip ? i + 1 : letter(i)}`,
  }))
}

export function read(o: Obj, t: Obj): Data {
  const s = side(o, t)
  const all = choices(o, t)
  const by = all.find((l) => l.naming)
  // A colour belongs to its column, so leaving one out doesn't repaint the others.
  const able = all.filter((l) => l.numbers && !l.naming).map((l, slot) => ({ ...l, slot }))
  const shown = able.filter((l) => !o.skip?.includes(l.id))
  const kept = shown.filter((l) => l.slot < 8).slice(0, ROOM[o.chart])
  const body = (s.head ? s.points.slice(1) : s.points).filter((p) => shown.some((l) => number(s.text(p.id, l.id))) || (by && s.text(p.id, by.id)))
  const read = kept.map((l) => body.map((p) => number(s.text(p.id, l.id))))
  const marks = read.flat().filter((v) => !!v)
  const common = (k: 'pre' | 'post') => (marks.length && marks.every((v) => v[k] === marks[0][k]) ? marks[0][k] : '')
  return {
    labels: body.map((p, i) => (by ? s.text(p.id, by.id) : String(i + 1))), over: shown.length - kept.length,
    series: kept.map((l, i) => ({ id: l.id, name: l.name, slot: l.slot, values: read[i].map((v) => v?.n ?? null) })),
    unit: [common('pre'), common('post')], along: by?.name ?? '',
  }
}

const full = new Intl.NumberFormat(undefined, { maximumFractionDigits: 2 })
const brief = new Intl.NumberFormat(undefined, { notation: 'compact', maximumFractionDigits: 1 })
const say = (n: number, [a, b]: Data['unit'], short = false) => `${n < 0 ? '-' : ''}${a}${(short ? brief : full).format(Math.abs(n))}${b}`

/** Round steps covering a range. */
function ticks(lo: number, hi: number, n: number): number[] {
  if (lo === hi) { lo = Math.min(0, lo); hi = hi > lo ? hi : lo + 1 }
  const raw = (hi - lo) / Math.max(1, n)
  const ten = 10 ** Math.floor(Math.log10(raw))
  const step = [1, 2, 2.5, 5, 10].find((k) => k * ten >= raw)! * ten
  const out: number[] = []
  for (let i = Math.floor(lo / step + 1e-9); ; i++) { out.push(Number((i * step).toPrecision(12))); if (i * step >= hi - step * 1e-9 || out.length > 40) break }
  return out
}

type Words = { text: string; x: number; y: number; w: number; align: Obj['align']; size: number; soft?: boolean; heavy?: boolean; on?: string }
type Mark = { parts: Part[]; slot: number; width?: number; wash?: boolean; ring?: Path2D }
type Zone = { i: number; x: number; y: number; w: number; h: number } | { i: number; from: number; to: number; r: number; x: number; y: number }
type View = { data: Data; words: Words[]; keys: { x: number; y: number; slot: number }[]; grid: Path2D; axis: Part[]; marks: Mark[]; zones: Zone[]; plot: { x: number; y: number; w: number; h: number }; slices: { name: string; n: number; part: number; slot: number }[]; points: { x: number; y: number; s: number; i: number }[] }

let views = new WeakMap<Obj, { t: Obj | undefined; v: View }>()
onForget(() => { views = new WeakMap() })
/** The table a chart reads: the one it is linked to, or itself. */
export const sheetOf = (o: Obj, find: (id: string) => Obj | undefined): Obj => { const t = o.source ? find(o.source) : undefined; return t?.type === 'table' ? t : o }

function view(o: Obj, find: (id: string) => Obj | undefined): View {
  const t = sheetOf(o, find)
  const known = views.get(o)
  if (known?.t === t) return known.v
  const v = plan(o, read(o, t))
  views.set(o, { t, v })
  return v
}

function plan(o: Obj, data: Data): View {
  const f = o.size
  const wide = (s: string, size = f) => layout(s, o.font, size).w
  const cut = (s: string, max: number, size = f) => {
    if (wide(s, size) <= max) return s
    while (s.length > 1 && wide(`${s}…`, size) > max) s = s.slice(0, -1)
    return `${s}…`
  }
  const pen = (seed: number, calm = 0.6) => ({ seed: o.seed + seed, roughness: o.rough * calm, bowing: o.rough ? 1 : 0, disableMultiStroke: o.rough === 0 || o.dash !== 'solid', preserveVertices: true, strokeWidth: 1 })
  const filled = (seed: number) => ({ ...pen(seed), fill: '#000', fillStyle: o.fillStyle === 'cross' ? 'cross-hatch' : o.fillStyle, hachureGap: o.fillStyle === 'dots' ? 7 : 5.5, fillWeight: o.fillStyle === 'dots' ? 1.6 : 1, hachureAngle: -41 })
  const pad = 14
  const v: View = { data, words: [], keys: [], grid: new Path2D(), axis: [], marks: [], zones: [], plot: { x: pad, y: pad, w: o.w - pad * 2, h: o.h - pad * 2 }, slices: [], points: [] }
  const p = v.plot
  const down = (by: number) => { p.y += by; p.h -= by }

  if (o.text.trim()) {
    const size = f * 1.35
    const l = layout(o.text.trim(), o.font, size, p.w).lines.slice(0, 3)
    l.forEach((text, i) => v.words.push({ text, x: p.x, y: p.y + size * 1.25 * (i + 0.5), w: p.w, align: 'left', size }))
    down(size * 1.25 * l.length + 6)
  }
  const { series, labels, unit } = data
  if (!series.length || !series.some((s) => s.values.some((n) => n !== null))) {
    const text = layout('Add some numbers to see them here', o.font, f, p.w).lines
    text.forEach((x, i) => v.words.push({ text: x, x: p.x, y: p.y + p.h / 2 + (i - (text.length - 1) / 2) * f * 1.3, w: p.w, align: 'center', size: f, soft: true }))
    return v
  }

  if (o.chart === 'pie') {
    const all = series[0].values.map((n, i) => ({ name: labels[i] || `Row ${i + 1}`, n: Math.max(0, n ?? 0), i })).filter((x) => x.n > 0)
    const total = all.reduce((a, x) => a + x.n, 0) || 1
    const kept = all.length > 8 ? all.slice(0, 7) : all
    const rest = all.slice(kept.length).reduce((a, x) => a + x.n, 0)
    v.slices = [...kept.map((x, slot) => ({ name: x.name, n: x.n, part: x.n / total, slot })), ...(rest ? [{ name: 'Other', n: rest, part: rest / total, slot: REST }] : [])]
  }
  // Names for the colours, unless there is only one.
  const names = o.chart === 'pie' ? v.slices : series.length > 1 ? series : []
  const extra = data.over > 0 ? `${data.over} more not shown` : ''
  if (names.length || extra) {
    let [x, y] = [p.x, p.y + f * 0.7]
    for (const n of [...names, ...(extra ? [{ name: extra, slot: -1 }] : [])]) {
      const text = cut(n.name, Math.min(p.w - 20, 180))
      const w = wide(text) + (n.slot < 0 ? 0 : 18)
      if (x > p.x && x + w > p.x + p.w) { x = p.x; y += f * 1.5 }
      if (n.slot >= 0) v.keys.push({ x, y, slot: n.slot })
      v.words.push({ text, x: x + (n.slot < 0 ? 0 : 18), y, w: w, align: 'left', size: f, soft: true })
      x += w + 16
    }
    down(y - p.y + f * 1.1)
  }
  if (p.h < 24 || p.w < 40) return v

  if (o.chart === 'pie') {
    const r = Math.min(p.w, p.h) / 2 - 2
    const [cx, cy] = [p.x + p.w / 2, p.y + p.h / 2]
    let a = -Math.PI / 2
    v.slices.forEach((s, i) => {
      const b = a + s.part * Math.PI * 2
      const parts = s.part > 0.999 ? gen.circle(cx, cy, r * 2, filled(i)) : gen.arc(cx, cy, r * 2, r * 2, a, b, true, filled(i))
      v.marks.push({ parts: convert(parts), slot: s.slot })
      const text = `${Math.round(s.part * 100)}%`
      if (s.part * Math.PI * 2 * r * 0.66 > wide(text) + 8 && r > f * 2) {
        const m = (a + b) / 2
        const k = s.part > 0.999 ? 0 : 0.66
        v.words.push({ text, x: cx + Math.cos(m) * r * k - 40, y: cy + Math.sin(m) * r * k, w: 80, align: 'center', size: f, on: o.fillStyle === 'solid' ? String(s.slot) : 'paper' })
      }
      v.zones.push({ i, from: a, to: b, r, x: cx, y: cy })
      a = b
    })
    return v
  }

  // Both axes, one scale each.
  const n = labels.length
  const stacked = o.stack && series.length > 1 && (o.chart === 'bar' || o.chart === 'area')
  const sums = stacked ? labels.map((_, i) => series.reduce(([lo, hi], s) => { const x = s.values[i] ?? 0; return x < 0 ? [lo + x, hi] : [lo, hi + x] }, [0, 0])) : []
  const values = stacked ? sums.flat() : series.flatMap((s) => s.values.filter((x) => x !== null))
  let [lo, hi] = [Math.min(...values), Math.max(...values)]
  if (o.chart === 'bar' || o.chart === 'area' || (lo >= 0 && lo < hi * 0.6)) lo = Math.min(0, lo)
  if (o.chart === 'bar' || o.chart === 'area' || (hi <= 0 && hi > lo * 0.6)) hi = Math.max(0, hi)
  const xs = labels.map((l) => number(l)?.n ?? null)
  const spread = o.chart === 'scatter' && xs.some((x) => x !== null)
  p.h -= f * 1.7
  const ys = ticks(lo, hi, Math.min(6, Math.max(2, Math.round(p.h / (f * 3.2)))))
  ;[lo, hi] = [ys[0], ys.at(-1)!]
  const short = Math.max(Math.abs(lo), Math.abs(hi)) >= 10_000
  const left = Math.max(...ys.map((y) => wide(say(y, unit, short)))) + 9
  p.x += left; p.w -= left
  p.y += f * 0.6; p.h -= f * 0.6
  const Y = (x: number) => p.y + p.h - ((x - lo) / (hi - lo)) * p.h
  for (const y of ys) {
    v.words.push({ text: say(y, unit, short), x: p.x - left, y: Y(y), w: left - 9, align: 'right', size: f, soft: true })
    if (y !== 0 && y !== lo) { v.grid.moveTo(p.x, Y(y)); v.grid.lineTo(p.x + p.w, Y(y)) }
  }
  const base = Math.min(hi, Math.max(lo, 0))
  v.axis = convert(gen.line(p.x, Y(base), p.x + p.w, Y(base), pen(1, 0.8)))
  const under = p.y + p.h + f * 0.95

  if (o.chart === 'scatter') {
    const seen = xs.map((x, i) => (spread ? x : i + 1))
    const real = seen.filter((x) => x !== null)
    const at = ticks(Math.min(...real), Math.max(...real), Math.max(2, Math.round(p.w / (f * 6))))
    const X = (x: number) => p.x + 8 + ((x - at[0]) / (at.at(-1)! - at[0])) * (p.w - 16)
    for (const x of at) v.words.push({ text: say(x, ['', ''], Math.abs(at.at(-1)!) >= 1e6), x: X(x) - 50, y: under, w: 100, align: 'center', size: f, soft: true })
    series.forEach((s, k) => s.values.forEach((y, i) => {
      if (y === null || seen[i] === null) return
      const at = { x: X(seen[i]!), y: Y(y), s: k, i }
      v.points.push(at)
      const ring = new Path2D()
      ring.arc(at.x, at.y, 7, 0, 7)
      v.marks.push({ parts: convert(gen.circle(at.x, at.y, 10, { ...pen(k * 97 + i, 0.5), fill: '#000', fillStyle: 'solid' })), slot: s.slot, width: 1, ring })
    }))
    return v
  }

  const band = p.w / n
  const points = o.chart !== 'bar'
  const X = (i: number) => p.x + band * (i + 0.5)
  const most = Math.max(...labels.map((l) => Math.min(120, wide(l))))
  // Room for a few letters is enough to name every point; the pointer shows the rest.
  const every = band >= f * 4 ? 1 : Math.max(1, Math.ceil((most + 10) / band))
  labels.forEach((l, i) => {
    v.zones.push({ i, x: p.x + band * i, y: p.y, w: band, h: p.h })
    if (l && i % every === 0) v.words.push({ text: cut(l, Math.max(band * every - 6, 24)), x: X(i) - 80, y: under, w: 160, align: 'center', size: f, soft: true })
  })

  if (!points) {
    const count = stacked ? 1 : series.length
    const bw = Math.max(1, Math.min(28, (band * 0.78) / count - 2))
    const tops = labels.map(() => [0, 0])
    series.forEach((s, k) => s.values.forEach((x, i) => {
      if (!x) return
      const from = stacked ? tops[i][x < 0 ? 0 : 1] : 0
      if (stacked) tops[i][x < 0 ? 0 : 1] += x
      const x0 = X(i) + (stacked ? 0 : (k - (count - 1) / 2) * (bw + 2)) - bw / 2
      const [y0, y1] = [Y(from) + (stacked && from ? (x < 0 ? 2 : -2) : 0), Y(from + x)]
      if (Math.abs(y1 - y0) < 0.5) return
      const r = Math.min(4, bw / 2, Math.abs(y1 - y0)) * (stacked && Math.abs(tops[i][x < 0 ? 0 : 1] - sums[i][x < 0 ? 0 : 1]) > 1e-9 ? 0 : 1)
      const q = y1 < y0 ? r : -r
      const d = `M${x0} ${y0}L${x0} ${y1 + q}Q${x0} ${y1} ${x0 + r} ${y1}L${x0 + bw - r} ${y1}Q${x0 + bw} ${y1} ${x0 + bw} ${y1 + q}L${x0 + bw} ${y0}Z`
      v.marks.push({ parts: convert(gen.path(d, filled(k * 997 + i))), slot: s.slot, width: 1.6 })
      const text = say(x, unit, short)
      if (series.length === 1 && n <= 14 && wide(text) < band - 4) v.words.push({ text, x: X(i) - 60, y: y1 + (x < 0 ? 0.75 : -0.7) * f, w: 120, align: 'center', size: f, on: 'paper' })
    }))
    return v
  }

  const floor = labels.map(() => 0)
  series.forEach((s, k) => {
    const under = [...floor]
    const runs: [number, number][][] = [[]]
    s.values.forEach((x, i) => {
      if (stacked) floor[i] += x ?? 0
      if (x === null && !stacked) { runs.push([]); return }
      runs.at(-1)!.push([X(i), Y(stacked ? floor[i] : x!)])
      v.points.push({ x: X(i), y: Y(stacked ? floor[i] : x!), s: k, i })
    })
    for (const run of runs) {
      if (o.chart === 'area' && run.length > 1) {
        const from = Math.round((run[0][0] - p.x) / band - 0.5)
        const back = run.map((_, j): [number, number] => [run[j][0], stacked ? Y(under[from + j]) : Y(base)]).reverse()
        const wash = new Path2D(`M${[...run, ...back].join('L')}Z`)
        v.marks.push({ parts: [{ path: wash, how: 'fill' }], slot: s.slot, wash: true })
      }
      if (run.length > 1) v.marks.push({ parts: convert(gen.linearPath(run, pen(k * 31 + 5, 0.7))), slot: s.slot, width: 2.2 })
      if (run.length === 1 || band > 22) for (const [i, [x, y]] of run.entries()) {
        const ring = new Path2D()
        ring.arc(x, y, 6, 0, 7)
        v.marks.push({ parts: convert(gen.circle(x, y, 8, { ...pen(k * 97 + i, 0.4), fill: '#000', fillStyle: 'solid' })), slot: s.slot, width: 1, ring })
      }
    }
  })
  return v
}

export function drawChart(g: Pen, o: Obj, find: (id: string) => Obj | undefined, z: number) {
  const v = view(o, find)
  const alpha = g.globalAlpha
  const ink = paint(o.stroke === 'none' ? 'ink' : o.stroke)
  g.lineCap = g.lineJoin = 'round'
  g.strokeStyle = ink
  g.lineWidth = 1
  g.globalAlpha = alpha * 0.16
  g.stroke(v.grid)
  g.globalAlpha = alpha * 0.55
  g.lineWidth = 1.4
  for (const p of v.axis) g.stroke(p.path)
  g.globalAlpha = alpha
  for (const m of v.marks) {
    const c = hue(m.slot)
    if (m.ring) { g.fillStyle = theme().paper; g.fill(m.ring) }
    for (const p of m.parts) {
      if (p.how === 'fill') { g.globalAlpha = alpha * (m.wash ? 0.13 : 1); g.fillStyle = c; g.fill(p.path); g.globalAlpha = alpha } else {
        g.strokeStyle = c
        g.lineWidth = p.how === 'hatch' ? (o.fillStyle === 'dots' ? 1.6 : 1.5) : m.width ?? 1.6
        g.stroke(p.path)
      }
    }
  }
  for (const k of v.keys) {
    g.fillStyle = hue(k.slot)
    g.beginPath()
    g.roundRect(k.x, k.y - 5.5, 11, 11, 3)
    g.fill()
  }
  for (const w of v.words) {
    g.globalAlpha = alpha * (w.soft ? 0.72 : 1)
    const colour = w.on && w.on !== 'paper' ? readable(hue(Number(w.on))) : ink
    drawLines(g, { ...o, size: w.size, align: w.align }, [w.text], w.x, w.w, w.y - w.size * 0.64, colour, z, w.on === 'paper')
  }
  g.globalAlpha = alpha
}

export type Readout = { title: string; rows: { slot: number; name: string; value: string }[]; band: { x: number; y: number; w: number; h: number; line: boolean } | null }
/** What the numbers under a point are. `q` is in the chart's own space. */
export function readout(o: Obj, find: (id: string) => Obj | undefined, q: Pt): Readout | null {
  const v = view(o, find)
  const { series, labels, unit } = v.data
  if (o.chart === 'scatter') {
    let best: View['points'][number] | null = null
    let d = 22
    for (const p of v.points) { const e = Math.hypot(p.x - q.x, p.y - q.y); if (e < d) { d = e; best = p } }
    return best && { title: [v.data.along, labels[best.i]].filter(Boolean).join(' '), rows: [{ slot: series[best.s].slot, name: series[best.s].name, value: say(series[best.s].values[best.i]!, unit) }], band: null }
  }
  if (o.chart === 'pie') {
    const z = v.zones.find((z) => {
      if (!('from' in z) || Math.hypot(q.x - z.x, q.y - z.y) > z.r) return false
      let a = Math.atan2(q.y - z.y, q.x - z.x)
      if (a < -Math.PI / 2) a += Math.PI * 2
      return a >= z.from && a < z.to
    })
    const s = z && v.slices[z.i]
    return s ? { title: s.name, rows: [{ slot: s.slot, name: `${full.format(Math.round(s.part * 1000) / 10)}%`, value: say(s.n, unit) }], band: null } : null
  }
  const z = v.zones.find((z) => 'w' in z && q.x >= z.x && q.x < z.x + z.w && q.y >= z.y - 6 && q.y <= z.y + z.h + 24)
  if (!z || !('w' in z)) return null
  const rows = series.flatMap((s) => (s.values[z.i] === null ? [] : [{ slot: s.slot, name: s.name, value: say(s.values[z.i]!, unit) }]))
  return rows.length ? { title: labels[z.i], rows, band: { x: z.x, y: z.y, w: z.w, h: z.h, line: o.chart !== 'bar' } } : null
}
