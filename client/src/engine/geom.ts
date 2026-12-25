import type { Anchor, Obj } from '../../../shared/model.ts'

export type Pt = { x: number; y: number }
export type Box = { x: number; y: number; w: number; h: number }
export type Cam = { x: number; y: number; z: number }

export const mid = (b: Box): Pt => ({ x: b.x + b.w / 2, y: b.y + b.h / 2 })
export const dist = (a: Pt, b: Pt) => Math.hypot(a.x - b.x, a.y - b.y)
export const lerp = (a: number, b: number, t: number) => a + (b - a) * t
export const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v))
export function turn(p: Pt, c: Pt, a: number): Pt {
  if (!a) return p
  const [s, k] = [Math.sin(a), Math.cos(a)]
  return { x: c.x + (p.x - c.x) * k - (p.y - c.y) * s, y: c.y + (p.x - c.x) * s + (p.y - c.y) * k }
}
export const boxOf = (pts: Pt[]): Box => {
  let [x0, y0, x1, y1] = [Infinity, Infinity, -Infinity, -Infinity]
  for (const p of pts) { x0 = Math.min(x0, p.x); y0 = Math.min(y0, p.y); x1 = Math.max(x1, p.x); y1 = Math.max(y1, p.y) }
  return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 }
}
export const grow = (b: Box, by: number): Box => ({ x: b.x - by, y: b.y - by, w: b.w + by * 2, h: b.h + by * 2 })
export const meets = (a: Box, b: Box) => a.x <= b.x + b.w && b.x <= a.x + a.w && a.y <= b.y + b.h && b.y <= a.y + a.h
export const holds = (a: Box, b: Box) => a.x <= b.x && a.y <= b.y && a.x + a.w >= b.x + b.w && a.y + a.h >= b.y + b.h
export const within = (p: Pt, b: Box) => p.x >= b.x && p.y >= b.y && p.x <= b.x + b.w && p.y <= b.y + b.h
export const corners = (b: Box): Pt[] => [{ x: b.x, y: b.y }, { x: b.x + b.w, y: b.y }, { x: b.x + b.w, y: b.y + b.h }, { x: b.x, y: b.y + b.h }]

export const toWorld = (p: Pt, c: Cam): Pt => ({ x: p.x / c.z + c.x, y: p.y / c.z + c.y })
export const toScreen = (p: Pt, c: Cam): Pt => ({ x: (p.x - c.x) * c.z, y: (p.y - c.y) * c.z })

/** Freehand points in canvas coordinates, stretched to the object's current size. */
export function strokePts(o: Obj): Pt[] {
  const out: Pt[] = []
  const [kx, ky] = [o.pw ? o.w / o.pw : 1, o.ph ? o.h / o.ph : 1]
  for (let i = 0; i < o.pts!.length; i += 3) out.push({ x: o.x + o.pts![i] * kx, y: o.y + o.pts![i + 1] * ky })
  return out
}

/** The outline as a polygon, rotated into place. */
export function outline(o: Obj): Pt[] {
  const c = mid(o)
  let pts: Pt[]
  if (o.type === 'ellipse') {
    pts = Array.from({ length: 40 }, (_, i) => {
      const a = (i / 40) * Math.PI * 2
      return { x: c.x + (Math.cos(a) * o.w) / 2, y: c.y + (Math.sin(a) * o.h) / 2 }
    })
  } else if (o.type === 'diamond') {
    pts = [{ x: c.x, y: o.y }, { x: o.x + o.w, y: c.y }, { x: c.x, y: o.y + o.h }, { x: o.x, y: c.y }]
  } else if (o.type === 'draw' && o.closed) pts = strokePts(o)
  else pts = corners(o)
  return o.angle ? pts.map((p) => turn(p, c, o.angle)) : pts
}

export function inside(p: Pt, poly: Pt[]): boolean {
  let hit = false
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [a, b] = [poly[i], poly[j]]
    if (a.y > p.y !== b.y > p.y && p.x < ((b.x - a.x) * (p.y - a.y)) / (b.y - a.y) + a.x) hit = !hit
  }
  return hit
}
export function toSegment(p: Pt, a: Pt, b: Pt): number {
  const [dx, dy] = [b.x - a.x, b.y - a.y]
  const l = dx * dx + dy * dy
  const t = l ? clamp(((p.x - a.x) * dx + (p.y - a.y) * dy) / l, 0, 1) : 0
  return Math.hypot(p.x - a.x - t * dx, p.y - a.y - t * dy)
}
export function toPath(p: Pt, path: Pt[], closed = false): number {
  let d = path.length === 1 ? dist(p, path[0]) : Infinity
  for (let i = 1; i < path.length; i++) d = Math.min(d, toSegment(p, path[i - 1], path[i]))
  return closed && path.length > 2 ? Math.min(d, toSegment(p, path.at(-1)!, path[0])) : d
}
function crossing(a: Pt, b: Pt, c: Pt, d: Pt): number | null {
  const den = (b.x - a.x) * (d.y - c.y) - (b.y - a.y) * (d.x - c.x)
  if (Math.abs(den) < 1e-9) return null
  const t = ((c.x - a.x) * (d.y - c.y) - (c.y - a.y) * (d.x - c.x)) / den
  const u = ((c.x - a.x) * (b.y - a.y) - (c.y - a.y) * (b.x - a.x)) / den
  return t >= 0 && t <= 1 && u >= 0 && u <= 1 ? t : null
}

// ── Connectors ───────────────────────────────────────────────────────────────

export const anchorPt = (o: Obj, a: Anchor): Pt => turn({ x: o.x + o.w * a.u, y: o.y + o.h * a.v }, mid(o), o.angle)
export function anchorAt(o: Obj, p: Pt): Anchor {
  const q = turn(p, mid(o), -o.angle)
  const [u, v] = [clamp((q.x - o.x) / o.w, 0, 1), clamp((q.y - o.y) / o.h, 0, 1)]
  // Near the middle means "attach to the whole thing".
  return Math.abs(u - 0.5) < 0.22 && Math.abs(v - 0.5) < 0.22 ? { id: o.id, u: 0.5, v: 0.5 } : { id: o.id, u, v }
}

/** Where a line coming from `from` towards `aim` first touches the object, with a small gap. */
function landing(o: Obj, from: Pt, aim: Pt, gap: number): Pt {
  const poly = outline(o)
  if (inside(from, poly)) return aim
  const far = { x: aim.x + (aim.x - from.x) * 0.001, y: aim.y + (aim.y - from.y) * 0.001 }
  let t = Infinity
  for (let i = 0; i < poly.length; i++) {
    const k = crossing(from, far, poly[i], poly[(i + 1) % poly.length])
    if (k !== null && k < t) t = k
  }
  if (t === Infinity) return aim
  const back = Math.max(0, t - gap / (dist(from, aim) || 1))
  return { x: lerp(from.x, aim.x, back), y: lerp(from.y, aim.y, back) }
}

export type Route = { a: Pt; b: Pt; mid: Pt; pts: Pt[]; elbow: boolean }

/** The real course of a connector, following whatever it is attached to. */
export function route(o: Obj, find: (id: string) => Obj | undefined): Route {
  const [oa, ob] = [o.from && find(o.from.id), o.to && find(o.to.id)]
  let a: Pt = oa ? anchorPt(oa, o.from!) : { x: o.x, y: o.y }
  let b: Pt = ob ? anchorPt(ob, o.to!) : { x: o.x + o.w, y: o.y + o.h }
  const gap = 5 + o.width

  if (o.route === 'elbow') {
    const flat = Math.abs(b.x - a.x) > Math.abs(b.y - a.y)
    const side = (x: Obj, other: Pt): Pt => {
      const c = mid(x)
      return flat
        ? { x: other.x > c.x ? x.x + x.w + gap : x.x - gap, y: c.y }
        : { x: c.x, y: other.y > c.y ? x.y + x.h + gap : x.y - gap }
    }
    const [ca, cb] = [a, b]
    if (oa) a = side(oa, cb)
    if (ob) b = side(ob, ca)
    const m = flat ? (a.x + b.x) / 2 + o.bend[0] : (a.y + b.y) / 2 + o.bend[1]
    const pts = flat ? [a, { x: m, y: a.y }, { x: m, y: b.y }, b] : [a, { x: a.x, y: m }, { x: b.x, y: m }, b]
    return { a, b, mid: flat ? { x: m, y: (a.y + b.y) / 2 } : { x: (a.x + b.x) / 2, y: m }, pts, elbow: true }
  }

  const m = { x: (a.x + b.x) / 2 + o.bend[0], y: (a.y + b.y) / 2 + o.bend[1] }
  const bent = Math.hypot(...o.bend) > 1
  const ctrl = { x: 2 * m.x - (a.x + b.x) / 2, y: 2 * m.y - (a.y + b.y) / 2 }
  if (oa) a = landing(oa, bent ? ctrl : b, a, gap)
  if (ob) b = landing(ob, bent ? ctrl : a, b, gap)
  if (!bent) return { a, b, mid: { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }, pts: [a, b], elbow: false }
  const pts = Array.from({ length: 17 }, (_, i) => {
    const t = i / 16
    const s = 1 - t
    return { x: s * s * a.x + 2 * s * t * ctrl.x + t * t * b.x, y: s * s * a.y + 2 * s * t * ctrl.y + t * t * b.y }
  })
  return { a, b, mid: pts[8], pts, elbow: false }
}

/** Axis-aligned bounds, including rotation and a connector's real course. */
export function bounds(o: Obj, find: (id: string) => Obj | undefined): Box {
  if (o.type === 'link') return boxOf(route(o, find).pts)
  if (!o.angle) return { x: o.x, y: o.y, w: o.w, h: o.h }
  return boxOf(corners(o).map((p) => turn(p, mid(o), o.angle)))
}
export function boundsOf(list: Obj[], find: (id: string) => Obj | undefined): Box | null {
  return list.length ? boxOf(list.flatMap((o) => { const b = bounds(o, find); return [{ x: b.x, y: b.y }, { x: b.x + b.w, y: b.y + b.h }] })) : null
}

export type Hit = 'solid' | 'hollow' | null
/** `solid`: on the object itself. `hollow`: inside an unfilled shape, which should only count when nothing else does. */
export function hit(o: Obj, p: Pt, slack: number, find: (id: string) => Obj | undefined): Hit {
  const near = slack + o.width / 2
  if (o.type === 'link') return toPath(p, route(o, find).pts) <= near + 3 ? 'solid' : null
  const q = turn(p, mid(o), -o.angle)
  if (!within(q, grow(o, near))) return null
  if (o.type === 'draw') {
    const pts = strokePts(o)
    if (toPath(q, pts, o.closed) <= near + 2) return 'solid'
    if (o.fill !== 'none' && inside(q, pts)) return 'solid'
    return o.closed && inside(q, pts) ? 'hollow' : null
  }
  if (o.type !== 'rect' && o.type !== 'ellipse' && o.type !== 'diamond') return 'solid'
  const poly = outline({ ...o, angle: 0 })
  if (toPath(q, poly, true) <= near) return 'solid'
  if (!inside(q, poly)) return null
  return o.fill !== 'none' || o.text ? 'solid' : 'hollow'
}

/** Drop points that don't change the shape (Ramer–Douglas–Peucker). */
export function simplify(pts: Pt[], eps: number): Pt[] {
  if (pts.length < 3) return pts
  const keep = new Uint8Array(pts.length)
  keep[0] = keep[pts.length - 1] = 1
  const stack = [[0, pts.length - 1]]
  while (stack.length) {
    const [i, j] = stack.pop()!
    let [far, at] = [eps, -1]
    for (let k = i + 1; k < j; k++) {
      const d = toSegment(pts[k], pts[i], pts[j])
      if (d > far) { far = d; at = k }
    }
    if (at > 0) { keep[at] = 1; stack.push([i, at], [at, j]) }
  }
  return pts.filter((_, i) => keep[i])
}
