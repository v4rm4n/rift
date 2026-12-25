import { generateNKeysBetween } from 'fractional-indexing'
import { MOST, newId, type ChartKind, type Obj, type Track } from '../../../shared/model.ts'
import { clamp, mid, turn, type Box, type Pt } from './geom.ts'
import type { Patch } from './scene.ts'
import { LEADING, layout, onForget } from './text.ts'

/**
 * Tables. A table is one object whose rows (`r:id`), columns (`c:id`) and cells
 * (`x:row:column`) are fields of their own. Unframed it is exactly as large as its
 * content; framed it keeps its size and scrolls. A checklist is a table with one
 * column, whose rows are its items.
 */

export type Kind = 'r' | 'c'
export type Line = { id: string; key: string; pos: number; size: number; bold: boolean; done: boolean }
export type Grid = { rows: Line[]; cols: Line[]; w: number; h: number }
export type Spot = { r: string; c: string }

export const [WIDE, NARROW] = [130, 36]
export const [PADX, PADY] = [10, 8]
export const isGrid = (o: Obj) => o.type === 'table' || o.type === 'list'
/** Room for the box in front of a checklist item. */
export const gutter = (o: Obj) => (o.type === 'list' ? o.size * 1.5 : 0)
export const boxSize = (o: Obj) => o.size * 0.98
export const cellKey = (s: Spot) => `x:${s.r}:${s.c}` as const
export const cellText = (o: Obj, r: string, c: string): string => o[`x:${r}:${c}`] ?? ''

/** Rows or columns in order. */
export function lines(o: Obj, kind: Kind): { id: string; track: Track }[] {
  const out: { id: string; track: Track }[] = []
  for (const k in o) if (k[0] === kind && k[1] === ':') { const track = o[k as `r:${string}`]; if (track) out.push({ id: k.slice(2), track }) }
  return out.sort((a, b) => (a.track[0] < b.track[0] ? -1 : a.track[0] > b.track[0] ? 1 : a.id < b.id ? -1 : 1))
}

let grids = new WeakMap<Obj, Grid>()
let fits = new WeakMap<Obj, Obj>()
onForget(() => { grids = new WeakMap(); fits = new WeakMap() })

/** Where every row and column goes, in the table's own space and before any scrolling. */
export function gridOf(o: Obj): Grid {
  const known = grids.get(o)
  if (known) return known
  let [x, y] = [0, 0]
  const list = o.type === 'list'
  const pad = padY(o)
  const cols = lines(o, 'c').map(({ id, track }): Line => {
    const size = Math.max(NARROW, track[1] || WIDE)
    return { id, key: `c:${id}`, pos: (x += size) - size, size, bold: track[2] && !list, done: false }
  })
  const rows = lines(o, 'r').map(({ id, track }): Line => {
    let size = Math.max(track[1], lowest(o))
    for (const c of cols) {
      const text = cellText(o, id, c.id)
      if (text) size = Math.max(size, layout(text, o.font, o.size, c.size - PADX * 2 - gutter(o)).h + pad * 2)
    }
    return { id, key: `r:${id}`, pos: (y += size) - size, size, bold: track[2] && !list, done: track[2] && list }
  })
  const g = { rows, cols, w: x, h: y }
  grids.set(o, g)
  return g
}
const padY = (o: Obj) => (o.type === 'list' ? 5 : PADY)
export const lowest = (o: Obj) => o.size * LEADING + padY(o) * 2
/** Where the text of a cell goes, `h` tall. Bold rows and columns centre theirs. */
export const inkBox = (o: Obj, r: Line, c: Line, h: number): Box => ({
  x: c.pos + PADX + gutter(o), w: c.size - PADX * 2 - gutter(o), h,
  y: r.pos + (r.bold || c.bold ? (r.size - h) / 2 : Math.min(padY(o), (r.size - h) / 2)),
})
/** The item whose box is under a point on the canvas. */
export function boxAt(o: Obj, at: Pt): string | null {
  if (o.type !== 'list') return null
  const q = turn(at, mid(o), -o.angle)
  const x = q.x - o.x + scrollOf(o).x
  return x > 0 && x < PADX + gutter(o) - 2 ? cellAt(o, at)?.r ?? null : null
}

/** A table at its real size. Everything else is returned as it is. */
export function settle(o: Obj): Obj {
  if (!isGrid(o)) return o
  let out = fits.get(o)
  if (!out) {
    const g = gridOf(o)
    const [w, h] = o.framed ? [Math.min(o.w, g.w), Math.min(o.h, g.h)] : [g.w, g.h]
    out = Math.abs(w - o.w) < 0.01 && Math.abs(h - o.h) < 0.01 ? o : { ...o, w, h }
    if (out !== o) grids.set(out, g)
    fits.set(o, out)
  }
  return out
}
/** Add the new size to a change, and keep the corner of a turned table where it is. */
export function pinned(o: Obj, p: Patch): Patch {
  const n = settle({ ...o, ...p })
  if (!o.angle || (n.w === o.w && n.h === o.h)) return { ...p, w: n.w, h: n.h }
  const at = turn({ x: o.x, y: o.y }, mid(o), o.angle)
  const c = turn({ x: at.x + n.w / 2, y: at.y + n.h / 2 }, at, o.angle)
  return { ...p, w: n.w, h: n.h, x: c.x - n.w / 2, y: c.y - n.h / 2 }
}

// ── Scrolling inside a frame ─────────────────────────────────────────────────

/** How far each framed table is scrolled. Everyone scrolls for themselves. */
const scrolls = new Map<string, Pt>()
export function scrollOf(o: Obj): Pt {
  const s = o.framed && scrolls.get(o.id)
  if (!s) return { x: 0, y: 0 }
  const g = gridOf(o)
  return { x: clamp(s.x, 0, Math.max(0, g.w - o.w)), y: clamp(s.y, 0, Math.max(0, g.h - o.h)) }
}
/** Returns false when there is nothing left to scroll that way. */
export function scrollBy(o: Obj, dx: number, dy: number): boolean {
  const s = scrollOf(o)
  scrolls.set(o.id, { x: s.x + dx, y: s.y + dy })
  const n = scrollOf(o)
  scrolls.set(o.id, n)
  return n.x !== s.x || n.y !== s.y
}
/** The first row and column stay in view while they stand out. */
const heads = (o: Obj, g: Grid) => ({
  x: o.framed && g.cols[0]?.bold && g.cols[0].size < o.w * 0.7 ? g.cols[0].size : 0,
  y: o.framed && g.rows[0]?.bold && g.rows[0].size < o.h * 0.7 ? g.rows[0].size : 0,
})
/** The parts of a table that scroll differently: where each is, and how far it is shifted. */
export type Zone = Box & { dx: number; dy: number }
export function zones(o: Obj): Zone[] {
  const g = gridOf(o)
  const s = scrollOf(o)
  const h = heads(o, g)
  const out: Zone[] = [{ x: h.x, y: h.y, w: o.w - h.x, h: o.h - h.y, dx: s.x, dy: s.y }]
  if (h.y) out.push({ x: h.x, y: 0, w: o.w - h.x, h: h.y, dx: s.x, dy: 0 })
  if (h.x) out.push({ x: 0, y: h.y, w: h.x, h: o.h - h.y, dx: 0, dy: s.y })
  if (h.x && h.y) out.push({ x: 0, y: 0, w: h.x, h: h.y, dx: 0, dy: 0 })
  return out
}
/** Where a row or column shows in the table's own space, and whether all of it does. */
export function placed(o: Obj, kind: Kind, i: number): { pos: number; size: number; whole: boolean } {
  const g = gridOf(o)
  const [l, s, h, room] = kind === 'c' ? [g.cols[i], scrollOf(o).x, heads(o, g).x, o.w] : [g.rows[i], scrollOf(o).y, heads(o, g).y, o.h]
  const pos = l.pos - (h && i === 0 ? 0 : s)
  return { pos, size: l.size, whole: pos + l.size <= room + 0.5 && (i === 0 ? pos >= -0.5 : pos >= h - 0.5) }
}

/** The cell under a point on the canvas. */
export function cellAt(o: Obj, at: Pt): Spot | null {
  const q = turn(at, mid(o), -o.angle)
  const p = { x: q.x - o.x, y: q.y - o.y }
  const z = zones(o).findLast((b) => p.x >= b.x && p.y >= b.y && p.x <= b.x + b.w && p.y <= b.y + b.h)
  if (!z) return null
  const g = gridOf(o)
  const pick = (l: Line[], v: number) => l.find((x) => v <= x.pos + x.size)?.id
  const [r, c] = [pick(g.rows, p.y + z.dy), pick(g.cols, p.x + z.dx)]
  return r && c ? { r, c } : null
}
/** A cell's place on the canvas, before the table is turned. */
export function cellBox(o: Obj, s: Spot): Box | null {
  const g = gridOf(o)
  const [r, c] = [g.rows.findIndex((l) => l.id === s.r), g.cols.findIndex((l) => l.id === s.c)]
  if (r < 0 || c < 0) return null
  const [y, x] = [placed(o, 'r', r), placed(o, 'c', c)]
  return { x: o.x + x.pos, y: o.y + y.pos, w: x.size, h: y.size }
}
/** Scroll a cell into view. */
export function showCell(o: Obj, s: Spot) {
  if (!o.framed) return
  const g = gridOf(o)
  const [h, at] = [heads(o, g), scrollOf(o)]
  const [r, c] = [g.rows.find((l) => l.id === s.r), g.cols.find((l) => l.id === s.c)]
  if (!r || !c) return
  const go = (l: Line, first: boolean, now: number, head: number, room: number) =>
    first && head ? now : l.pos - now < head ? l.pos - head : l.pos + l.size - now > room ? l.pos + l.size - room : now
  scrolls.set(o.id, { x: go(c, c === g.cols[0], at.x, h.x, o.w), y: go(r, r === g.rows[0], at.y, h.y, o.h) })
}
/** The cell `n` further along, wrapping at the end of a row; null past either end. */
export function nextCell(o: Obj, s: Spot, n: number): Spot | null {
  const g = gridOf(o)
  const i = g.rows.findIndex((l) => l.id === s.r) * g.cols.length + g.cols.findIndex((l) => l.id === s.c) + n
  return i < 0 || i >= g.rows.length * g.cols.length ? null : { r: g.rows[Math.floor(i / g.cols.length)].id, c: g.cols[i % g.cols.length].id }
}

// ── Changing ─────────────────────────────────────────────────────────────────

const short = () => newId(6)
const track = (kind: Kind, id: string, t: Track): Patch => ({ [`${kind}:${id}`]: t } as unknown as Patch)
/** Fields for an empty table, or one holding these cells. */
export function makeCells(rows: number, cols: number, cells: string[][] = [], bold = true): Patch {
  const out: Patch = {}
  const ids = (n: number) => Array.from({ length: n }, short)
  const [rs, cs] = [ids(clamp(rows, 1, MOST.r)), ids(clamp(cols, 1, MOST.c))]
  generateNKeysBetween(null, null, rs.length).forEach((at, i) => { out[`r:${rs[i]}`] = [at, 0, bold && i === 0] })
  generateNKeysBetween(null, null, cs.length).forEach((at, i) => { out[`c:${cs[i]}`] = [at, WIDE, false] })
  rs.forEach((r, i) => cs.forEach((c, j) => { const t = cells[i]?.[j]; if (t) out[`x:${r}:${c}`] = t.slice(0, 4000) }))
  return out
}
export const isCells = (k: string) => k[1] === ':' && (k[0] === 'r' || k[0] === 'c' || k[0] === 'x')
/** The rows, columns and cells of a table or chart, as fields for another one. */
export const cellsOf = (o: Obj): Patch => Object.fromEntries(Object.entries(o).filter(([k]) => isCells(k))) as Patch
export const noCells = (o: Obj): Patch => Object.fromEntries(Object.keys(o).filter(isCells).map((k) => [k, undefined]))
/** The numbers a chart draws, kept inside it for when its table isn't around. */
export function holding(o: Obj, find: (id: string) => Obj | undefined): Obj {
  const t = o.type === 'chart' && o.source ? find(o.source) : undefined
  return t?.type === 'table' ? bare({ ...o, ...noCells(o), ...cellsOf(t) }) : o
}
/** Without the fields that were emptied. */
export const bare = (o: Obj): Obj => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined)) as Obj

/** Add rows or columns so that the first new one ends up at `at`. */
export function insert(o: Obj, kind: Kind, at: number, n = 1): Patch {
  const all = lines(o, kind)
  n = Math.min(n, MOST[kind] - all.length)
  if (n <= 0) return {}
  const like = all[at - 1] ?? all[at]
  const [lo, hi] = [all[at - 1]?.track[0] ?? null, all.slice(at).find((l) => l.track[0] > (all[at - 1]?.track[0] ?? ''))?.track[0] ?? null]
  return Object.assign({}, ...generateNKeysBetween(lo, hi, n).map((key) => track(kind, short(), [key, kind === 'c' ? like?.track[1] || WIDE : 0, false])))
}
export function drop(o: Obj, kind: Kind, id: string): Patch {
  const mine = (k: string) => k === `${kind}:${id}` || (kind === 'r' ? k.startsWith(`x:${id}:`) : k.startsWith('x:') && k.endsWith(`:${id}`))
  return Object.fromEntries(Object.keys(o).filter(mine).map((k) => [k, undefined]))
}
/** Move a row or column one place along. */
export function nudge(o: Obj, kind: Kind, id: string, by: -1 | 1): Patch {
  const all = lines(o, kind)
  const i = all.findIndex((l) => l.id === id)
  if (!all[i + by]) return {}
  const [lo, hi] = by > 0 ? [all[i + 1], all[i + 2]] : [all[i - 2], all[i - 1]]
  const [a, b] = [lo?.track[0] ?? null, hi?.track[0] ?? null]
  if (a !== null && a === b) return {}
  return track(kind, id, [generateNKeysBetween(a, b, 1)[0], all[i].track[1], all[i].track[2]])
}
export const retrack = (o: Obj, kind: Kind, id: string, p: { size?: number; bold?: boolean }): Patch => {
  const t = o[`${kind}:${id}` as `r:${string}`]
  return t ? track(kind, id, [t[0], p.size ?? t[1], p.bold ?? t[2]]) : {}
}
/** Put a block of text into the cells from `at` on, making room when it doesn't fit. */
export function fillCells(o: Obj, at: Spot, cells: string[][]): Patch {
  const g = gridOf(o)
  const [r, c] = [g.rows.findIndex((l) => l.id === at.r), g.cols.findIndex((l) => l.id === at.c)]
  if (r < 0 || c < 0) return {}
  const wide = Math.max(...cells.map((x) => x.length))
  const more: Patch = {
    ...(r + cells.length > g.rows.length ? insert(o, 'r', g.rows.length, r + cells.length - g.rows.length) : {}),
    ...(c + wide > g.cols.length ? insert(o, 'c', g.cols.length, c + wide - g.cols.length) : {}),
  }
  const n = { ...o, ...more }
  const [rows, cols] = [lines(n, 'r'), lines(n, 'c')]
  cells.forEach((row, i) => row.forEach((t, j) => {
    const [a, b] = [rows[r + i], cols[c + j]]
    if (a && b) more[`x:${a.id}:${b.id}`] = t.slice(0, 4000) || undefined
  }))
  return more
}
/** Resize a table that isn't framed: its columns and rows share the new room. */
export function stretch(o: Obj, kx: number, ky: number, all: boolean): Patch {
  const g = gridOf(o)
  const out: Patch = all ? { size: clamp(o.size * kx, 4, 800) } : {}
  if (all || kx !== 1) for (const l of g.cols) Object.assign(out, retrack(o, 'c', l.id, { size: Math.max(NARROW, l.size * kx) }))
  if (all || ky !== 1) for (const l of g.rows) if (!all || o[`r:${l.id}`]?.[1]) Object.assign(out, retrack(o, 'r', l.id, { size: l.size * ky }))
  return out
}

/** A table as text that a spreadsheet understands. */
export function writeCells(o: Obj): string {
  const g = gridOf(o)
  const safe = (t: string) => (/[\t\n"]/.test(t) ? `"${t.replaceAll('"', '""')}"` : t)
  return g.rows.map((r) => (o.type === 'list' ? `${r.done ? '[x]' : '[ ]'} ` : '') + g.cols.map((c) => safe(cellText(o, r.id, c.id))).join('\t')).join('\n')
}

/** Text copied from a spreadsheet, or a .csv file, as cells. Null when it is just text. */
export function readCells(text: string, file = false): string[][] | null {
  text = text.replace(/^\ufeff/, '').replace(/\r\n?/g, '\n').replace(/\n+$/, '')
  const first = text.split('\n', 1)[0]
  const by = first.includes('\t') || !file ? '\t' : first.split(';').length > first.split(',').length ? ';' : ','
  if (!file && !text.includes('\t')) return null
  const out: string[][] = [['']]
  let quoted = false
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]
    const row = out.at(-1)!
    if (quoted) {
      if (ch !== '"') row[row.length - 1] += ch
      else if (text[i + 1] === '"') { row[row.length - 1] += '"'; i++ } else quoted = false
    } else if (ch === '"' && !row.at(-1)) quoted = true
    else if (ch === by) row.push('')
    else if (ch === '\n') out.push([''])
    else row[row.length - 1] += ch
  }
  return out.slice(0, MOST.r).map((r) => r.slice(0, MOST.c).map((t) => t.trim()))
}

/** Numbers a new chart starts with. */
export function sample(kind: ChartKind): string[][] {
  const start = [['', 'Plan', 'Actual'], ['Jan', '12', '9'], ['Feb', '18', '16'], ['Mar', '15', '21'], ['Apr', '24', '27']]
  return kind === 'pie' ? start.map((r) => r.slice(0, 2)) : kind === 'scatter' ? [['Hours', 'Score'], ['1', '42'], ['2', '51'], ['3', '49'], ['5', '68'], ['7', '77'], ['8', '90']] : start
}
