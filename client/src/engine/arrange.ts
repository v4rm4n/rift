import type { Obj } from '../../../shared/model.ts'
import { bounds, boxOf, corners, clamp, grow, holds, meets, mid, within, type Box, type Pt } from './geom.ts'

/**
 * Tidying up a selection. What is connected is laid out along its arrows, in layers and with few
 * crossings; the rest becomes an even grid in reading order. What belongs together (a group, a
 * frame and what is in it) moves as one piece, and nothing changes its size.
 */
type Find = (id: string) => Obj | undefined
/** One piece: what it is made of, the room it takes, and where it goes. */
type Unit = { ids: string[]; box: Box; to: Pt }
/** `bend` is for the arrow, once everything has its place. */
type Edge = { from: number; to: number; label: number; elbow: boolean; bend: [number, number] }
export type Moves = Record<string, Partial<Obj>>

const GAP = 44
const LAYER = 96
/** Wider than high, like a screen. */
const SHAPE = 1.6
const FRAMES = new Set(['rect', 'ellipse', 'diamond', 'draw', 'image'])
const sum = (l: number[]) => l.reduce((a, b) => a + b, 0)

export function arrange(list: Obj[], all: Obj[], find: Find): Moves | null {
  const things = list.filter((o) => o.type !== 'link')
  // A single group is taken apart, or there would be nothing to do.
  const apart = things.length > 1 && !!things[0].group && things.every((o) => o.group === things[0].group)
  const units = piecesOf(things, find, apart)
  const loose = list.filter((o) => o.type === 'link' && !o.from && !o.to)
  for (const o of loose) { const box = bounds(o, find); units.push({ ids: [o.id], box, to: box }) }
  if (units.length < 2) return null
  const at = new Map(units.flatMap((u, i) => u.ids.map((id) => [id, i] as const)))

  const joins = all.filter((o) => o.type === 'link' && o.from && o.to && at.has(o.from.id) && at.has(o.to.id) && at.get(o.from.id) !== at.get(o.to.id))
  const edges = joins.map((o): Edge => ({ from: at.get(o.from!.id)!, to: at.get(o.to!.id)!, label: o.text ? Math.min(260, Math.max(...o.text.split('\n').map((l) => l.length)) * o.size * 0.55 + 30) : 0, elbow: o.route === 'elbow', bend: [0, 0] }))

  // Each connected part is laid out by itself, then the parts are packed.
  const parts = partsOf(units.length, edges)
  const blocks: number[][] = []
  const single: number[] = []
  for (const p of parts) if (p.length > 1) { layers(units, p, edges.filter((e) => p.includes(e.from))); blocks.push(p) } else single.push(p[0])
  if (single.length) { grid(units, single); blocks.push(single) }
  pack(units, blocks)
  settle(units, all.filter((o) => o.type !== 'link' && !at.has(o.id)).map((o) => bounds(o, find)))

  const moves: Moves = {}
  // Doing it again may still find a pixel or two to round, which is nothing worth doing.
  if (units.every((u) => Math.abs(u.to.x - u.box.x) <= 2 && Math.abs(u.to.y - u.box.y) <= 2)) return moves
  for (const u of units) {
    const [dx, dy] = [Math.round(u.to.x - u.box.x), Math.round(u.to.y - u.box.y)]
    if (dx || dy) for (const id of u.ids) { const o = find(id)!; moves[id] = { x: o.x + dx, y: o.y + dy } }
  }
  const moved = (id: string | undefined) => (id === undefined ? undefined : moves[id])
  for (const o of all) {
    if (o.type !== 'link' || (!o.from && !o.to)) continue
    const [a, b] = [moved(o.from?.id), moved(o.to?.id)]
    if (!a && !b) continue
    if (o.from && o.to) {
      const e = edges[joins.indexOf(o)]
      if (!e) continue
      // Bends and corners were chosen for where things used to be. Cells of a table stay what they are.
      const centred = (a: NonNullable<Obj['from']>) => (['table', 'list', 'chart'].includes(find(a.id)?.type ?? '') ? a : { ...a, u: 0.5, v: 0.5 })
      moves[o.id] = { bend: e.bend, from: centred(o.from), to: centred(o.to) }
    } else {
      // The free end comes along.
      const id = (o.from ?? o.to)!.id
      moves[o.id] = { x: o.x + (moves[id].x! - find(id)!.x), y: o.y + (moves[id].y! - find(id)!.y) }
    }
  }
  return moves
}

/** What moves together: groups, and frames with what lies in them. */
function piecesOf(things: Obj[], find: Find, apart: boolean): Unit[] {
  const boxes = new Map(things.map((o) => [o.id, bounds(o, find)]))
  const lead = new Map(things.map((o) => [o.id, o.id]))
  const top = (id: string): string => { while (lead.get(id) !== id) id = lead.get(id)!; return id }
  const first = new Map<string, string>()
  for (const o of things) {
    if (!o.group || apart) continue
    if (first.has(o.group)) lead.set(top(o.id), top(first.get(o.group)!))
    else first.set(o.group, o.id)
  }
  for (const f of things) {
    if (!FRAMES.has(f.type) || (f.type === 'draw' && !f.closed)) continue
    const room = boxes.get(f.id)!
    for (const o of things) {
      const b = boxes.get(o.id)!
      if (o !== f && holds(room, b) && room.w * room.h >= b.w * b.h * 1.6) lead.set(top(o.id), top(f.id))
    }
  }
  const out = new Map<string, string[]>()
  for (const o of things) { const t = top(o.id); out.set(t, [...(out.get(t) ?? []), o.id]) }
  return [...out.values()].map((ids) => { const box = boxOf(ids.flatMap((id) => corners(boxes.get(id)!))); return { ids, box, to: { x: box.x, y: box.y } } })
}

function partsOf(n: number, edges: Edge[]): number[][] {
  const near: number[][] = Array.from({ length: n }, () => [])
  for (const e of edges) { near[e.from].push(e.to); near[e.to].push(e.from) }
  const seen = new Set<number>()
  const out: number[][] = []
  for (let i = 0; i < n; i++) {
    if (seen.has(i)) continue
    seen.add(i)
    const part = [i]
    for (const p of part) for (const q of near[p]) if (!seen.has(q)) { seen.add(q); part.push(q) }
    out.push(part)
  }
  return out
}

/** Top to bottom, and left to right within what looks like one row. */
function reading<T>(list: T[], box: (t: T) => Box): T[] {
  const left = [...list].sort((a, b) => mid(box(a)).y - mid(box(b)).y)
  const out: T[] = []
  while (left.length) {
    const b = box(left[0])
    const row = left.filter((t) => mid(box(t)).y <= mid(b).y + b.h / 2)
    out.push(...row.sort((a, c) => box(a).x - box(c).x))
    for (const t of row) left.splice(left.indexOf(t), 1)
  }
  return out
}

function grid(units: Unit[], ids: number[]) {
  const list = reading(ids, (i) => units[i].box)
  let best: { cost: number; cols: number[]; rows: number[] } | null = null
  for (let n = 1; n <= list.length; n++) {
    const cols = Array.from({ length: n }, (_, c) => Math.max(...list.filter((_, i) => i % n === c).map((i) => units[i].box.w)))
    const rows = Array.from({ length: Math.ceil(list.length / n) }, (_, r) => Math.max(...list.slice(r * n, r * n + n).map((i) => units[i].box.h)))
    const [w, h] = [sum(cols) + GAP * (n - 1), sum(rows) + GAP * (rows.length - 1)]
    // A last row that is nearly empty looks unfinished.
    const cost = Math.abs(Math.log(w / h / SHAPE)) + ((n * rows.length - list.length) / n) * 0.35
    if (!best || cost < best.cost) best = { cost, cols, rows }
  }
  const { cols, rows } = best!
  for (const [i, id] of list.entries()) {
    const [c, r] = [i % cols.length, Math.floor(i / cols.length)]
    const { w, h } = units[id].box
    units[id].to = { x: sum(cols.slice(0, c)) + GAP * c + (cols[c] - w) / 2, y: sum(rows.slice(0, r)) + GAP * r + (rows[r] - h) / 2 }
  }
}

/** A place in a layer: a unit, or a bend that a long arrow takes to get past a layer. */
type Slot = { unit: number | null; size: number; at: number; up: number[]; down: number[] }

function layers(units: Unit[], ids: number[], edges: Edge[]) {
  // The way it already mostly goes, so that doing this twice changes nothing.
  const lean = edges.map((e) => { const [a, b] = [mid(units[e.from].box), mid(units[e.to].box)]; return Math.abs(b.x - a.x) - Math.abs(b.y - a.y) })
  const wide = sum(lean) >= 0
  const along = (b: Box) => (wide ? b.x : b.y)
  const across = (b: Box) => (wide ? mid(b).y : mid(b).x)
  const [deep, broad] = [(b: Box) => (wide ? b.w : b.h), (b: Box) => (wide ? b.h : b.w)]

  // Arrows that would go round in circles are followed the other way.
  const order = [...ids].sort((a, b) => along(units[a].box) - along(units[b].box) || across(units[a].box) - across(units[b].box))
  // As few as possible: what only leads on goes first, what is only led to last, then whoever leads on most.
  const [front, back, left] = [[] as number[], [] as number[], new Set(order)]
  const count = (i: number, out: boolean) => edges.filter((e) => (out ? e.from === i && left.has(e.to) && e.to !== i : e.to === i && left.has(e.from) && e.from !== i)).length
  while (left.size) {
    const rest = [...left]
    const last = rest.find((i) => !count(i, true) && count(i, false))
    const pick = last ?? rest.find((i) => !count(i, false)) ?? rest.reduce((a, b) => (count(b, true) - count(b, false) > count(a, true) - count(a, false) ? b : a))
    left.delete(pick)
    if (last !== undefined) back.unshift(pick)
    else front.push(pick)
  }
  const turn = new Map([...front, ...back].map((i, k) => [i, k]))
  const next = new Map(ids.map((i) => [i, new Set<number>()]))
  for (const e of edges) { const [a, b] = turn.get(e.from)! < turn.get(e.to)! ? [e.from, e.to] : [e.to, e.from]; next.get(a)!.add(b) }

  const layer = new Map(ids.map((i) => [i, 0]))
  for (let some = true, n = 0; some && n <= ids.length; n++) {
    some = false
    for (const [i, to] of next) for (const j of to) if (layer.get(j)! <= layer.get(i)!) { layer.set(j, layer.get(i)! + 1); some = true }
  }
  // Something with nothing before it stands right before what it leads to.
  const led = new Set([...next.values()].flatMap((s) => [...s]))
  for (const i of ids) if (!led.has(i) && next.get(i)!.size) layer.set(i, Math.min(...[...next.get(i)!].map((j) => layer.get(j)!)) - 1)

  const slots: Slot[] = ids.map((i) => ({ unit: i, size: broad(units[i].box), at: across(units[i].box), up: [], down: [] }))
  const slotOf = new Map(ids.map((i, k) => [i, k]))
  const rows: number[][] = Array.from({ length: Math.max(...layer.values()) + 1 }, () => [])
  for (const i of ids) rows[layer.get(i)!].push(slotOf.get(i)!)
  /** The slots an arrow passes, layer by layer. */
  const passes = new Map<string, { slot: number; layer: number }[]>()
  for (const [i, to] of next) for (const j of to) {
    const via: { slot: number; layer: number }[] = []
    passes.set(`${i} ${j}`, via)
    let last = slotOf.get(i)!
    const [a, b] = [layer.get(i)!, layer.get(j)!]
    for (let l = a + 1; l <= b; l++) {
      const k = l === b ? slotOf.get(j)! : slots.push({ unit: null, size: 6, at: across(units[i].box) + ((across(units[j].box) - across(units[i].box)) * (l - a)) / (b - a), up: [], down: [] }) - 1
      if (l < b) { rows[l].push(k); via.push({ slot: k, layer: l }) }
      slots[last].down.push(k)
      slots[k].up.push(last)
      last = k
    }
  }

  // Who stands beside whom: each goes to the middle of its neighbours, and the best of many tries is kept.
  for (const r of rows) r.sort((a, b) => slots[a].at - slots[b].at || a - b)
  const crossings = () => sum(rows.slice(1).map((r, l) => {
    const place = new Map(rows[l].map((s, i) => [s, i]))
    const ends = r.flatMap((s) => slots[s].up.map((u) => place.get(u)!).sort((a, b) => a - b))
    let n = 0
    for (let i = 0; i < ends.length; i++) for (let j = i + 1; j < ends.length; j++) if (ends[i] > ends[j]) n++
    return n
  }))
  let best = { n: crossings(), rows: rows.map((r) => [...r]) }
  for (let go = 0; go < 24 && best.n; go++) {
    const down = go % 2 === 0
    for (let k = 1; k < rows.length; k++) {
      const l = down ? k : rows.length - 1 - k
      const place = new Map(rows[down ? l - 1 : l + 1].map((s, i) => [s, i]))
      const pull = new Map(rows[l].map((s, i) => { const n = (down ? slots[s].up : slots[s].down).map((x) => place.get(x)!); return [s, n.length ? sum(n) / n.length : i] }))
      rows[l].sort((a, b) => pull.get(a)! - pull.get(b)!)
    }
    // Two neighbours that would do better the other way round.
    for (const r of rows) for (let i = 0; i + 1 < r.length && rows.length * ids.length < 1500; i++) {
      const was = crossings()
      ;[r[i], r[i + 1]] = [r[i + 1], r[i]]
      if (crossings() >= was) [r[i], r[i + 1]] = [r[i + 1], r[i]]
    }
    const n = crossings()
    if (n < best.n) best = { n, rows: rows.map((r) => [...r]) }
  }

  // Where they stand: as close to the middle of their neighbours as the others beside them allow.
  const apart = (a: Slot, b: Slot) => (a.size + b.size) / 2 + (a.unit === null || b.unit === null ? GAP * 0.6 : GAP)
  for (const r of best.rows) { let at = 0; r.forEach((s, i) => { if (i) at += apart(slots[r[i - 1]], slots[s]); slots[s].at = at }); for (const s of r) slots[s].at -= at / 2 }
  for (let go = 0; go < 40; go++) {
    const down = go % 2 === 0
    for (let k = 0; k < best.rows.length; k++) {
      const r = best.rows[down ? k : best.rows.length - 1 - k]
      const want = r.map((s) => { const near = go > 30 ? [...slots[s].up, ...slots[s].down] : down ? slots[s].up : slots[s].down; return near.length ? sum(near.map((x) => slots[x].at)) / near.length : slots[s].at })
      stand(r.map((s) => slots[s]), want, apart)
    }
  }

  let at = 0
  const starts: { at: number; depth: number }[] = []
  best.rows.forEach((r, l) => {
    const here = r.flatMap((s) => slots[s].unit ?? [])
    const depth = Math.max(0, ...here.map((i) => deep(units[i].box)))
    starts.push({ at, depth })
    for (const s of r) {
      const { unit, at: a, size } = slots[s]
      if (unit === null) continue
      const c = a - size / 2
      units[unit].to = wide ? { x: at, y: c } : { x: c, y: at }
    }
    // Room for what is written on the arrows to the next layer.
    const label = wide ? Math.max(0, ...edges.filter((e) => layer.get(e.from) === l || layer.get(e.to) === l).map((e) => e.label)) : 0
    at += depth + Math.max(LAYER, label)
  })

  const placed = (i: number): Box => ({ ...units[i].to, w: units[i].box.w, h: units[i].box.h })
  for (const e of edges) {
    const [i, j] = turn.get(e.from)! < turn.get(e.to)! ? [e.from, e.to] : [e.to, e.from]
    const [a, b] = [placed(i), placed(j)]
    const [p, q] = [mid(a), mid(b)]
    const [dx, dy] = [q.x - p.x, q.y - p.y]
    if (e.elbow) {
      // It turns in the gap before the layer it leads to, not across something in its own.
      if (Math.abs(dx) > Math.abs(dy) !== wide) continue
      const turnAt = starts[layer.get(j)!].at - LAYER / 2
      e.bend = wide ? [turnAt - (a.x + a.w + b.x) / 2, 0] : [0, turnAt - (a.y + a.h + b.y) / 2]
      continue
    }
    const twins = edges.filter((x) => !x.elbow && ((x.from === i && x.to === j) || (x.from === j && x.to === i)))
    let by = (twins.indexOf(e) - (twins.length - 1) / 2) * 44
    // Straight through something else: follow the way that was kept free for it.
    const blocked = ids.some((k) => k !== i && k !== j && Array.from({ length: 23 }, (_, n) => (n + 1) / 24).some((t) => within({ x: p.x + dx * t, y: p.y + dy * t }, grow(placed(k), 8))))
    if (blocked) {
      let most = 0
      for (const v of passes.get(`${i} ${j}`)!) {
        const t = clamp((starts[v.layer].at + starts[v.layer].depth / 2 - (wide ? p.x : p.y)) / (wide ? dx : dy), 0.12, 0.88)
        const off = (slots[v.slot].at - (wide ? p.y + dy * t : p.x + dx * t)) / (4 * t * (1 - t))
        if (Math.abs(off) > Math.abs(most)) most = off
      }
      by += most
    }
    e.bend = wide ? [0, Math.round(by)] : [Math.round(by), 0]
  }
}
/** The positions nearest to `want` that keep everyone's distance, in the same order. */
function stand(row: Slot[], want: number[], apart: (a: Slot, b: Slot) => number) {
  let off = 0
  const shift = row.map((s, i) => (off += i ? apart(row[i - 1], s) : 0))
  const runs: { at: number; n: number }[] = []
  for (const [i, w] of want.entries()) {
    runs.push({ at: w - shift[i], n: 1 })
    while (runs.length > 1 && runs.at(-2)!.at > runs.at(-1)!.at) { const [b, a] = [runs.pop()!, runs.pop()!]; runs.push({ at: (a.at * a.n + b.at * b.n) / (a.n + b.n), n: a.n + b.n }) }
  }
  let i = 0
  for (const r of runs) for (let k = 0; k < r.n; k++, i++) row[i].at = r.at + shift[i]
}

const roomOf = (units: Unit[], ids: number[], where: 'box' | 'to') => boxOf(ids.flatMap((i) => { const { box, to } = units[i]; const p = where === 'box' ? box : to; return [p, { x: p.x + box.w, y: p.y + box.h }] }))

/** Parts beside and below one another, in the shape that comes closest to a screen. */
function pack(units: Unit[], blocks: number[][]) {
  if (blocks.length < 2) return
  const far = GAP * 2
  const list = reading(blocks, (b) => roomOf(units, b, 'box')).map((ids) => ({ ids, box: roomOf(units, ids, 'to') }))
  let best: { cost: number; at: Pt[] } | null = null
  for (let n = 1; n <= list.length; n++) {
    const most = sum(list.slice(0, n).map((b) => b.box.w + far))
    const at: Pt[] = []
    let [x, y, high, w] = [0, 0, 0, 0]
    for (const { box } of list) {
      if (x && x + box.w > most) { x = 0; y += high + far; high = 0 }
      at.push({ x, y })
      x += box.w + far
      high = Math.max(high, box.h)
      w = Math.max(w, x - far)
    }
    const h = y + high
    const cost = Math.abs(Math.log(w / h / SHAPE)) + Math.log(w * h) * 0.5
    if (!best || cost < best.cost) best = { cost, at }
  }
  list.forEach(({ ids, box }, k) => { for (const i of ids) units[i].to = { x: units[i].to.x - box.x + best!.at[k].x, y: units[i].to.y - box.y + best!.at[k].y } })
}

/** Back to where it all was, or to the nearest place where it covers nothing else. */
function settle(units: Unit[], others: Box[]) {
  const ids = units.map((_, i) => i)
  const [was, now] = [mid(roomOf(units, ids, 'box')), mid(roomOf(units, ids, 'to'))]
  for (const u of units) u.to = { x: u.to.x + was.x - now.x, y: u.to.y + was.y - now.y }
  // What lay around or under a piece all along, like a backdrop, is not in the way.
  const walls = others.filter((o) => !units.some((u) => holds(o, u.box)))
  const free = (dx: number, dy: number) => units.every((u) => { const b = grow({ x: u.to.x + dx, y: u.to.y + dy, w: u.box.w, h: u.box.h }, 12); return !walls.some((o) => meets(o, b)) })
  if (free(0, 0)) return
  for (let r = 40; r < 12_000; r += r < 600 ? 40 : 160) {
    for (let k = 0; k < 16; k++) {
      // Down and to the right first: that is where there usually is room.
      const a = [0, 4, 8, 12, 2, 6, 10, 14, 1, 3, 5, 7, 9, 11, 13, 15][k] * (Math.PI / 8) + Math.PI / 2
      const [dx, dy] = [Math.cos(a) * r, Math.sin(a) * r]
      if (free(dx, dy)) { for (const u of units) u.to = { x: u.to.x + dx, y: u.to.y + dy }; return }
    }
  }
}
