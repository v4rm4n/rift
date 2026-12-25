import { clean, slim, type Anchor, type Obj } from './model.ts'

/**
 * Beta 8 had custom shapes: one object that carried a small drawing of its own.
 * Drawings from then, wherever they are kept, are read through here: each shape becomes
 * the ordinary objects it was made of, as a group in the same place. The same shape
 * always gives the same objects with the same ids, so versions and snapshots still
 * compare as equal.
 */
type Raw = Record<string, any>
type Pt = { x: number; y: number }
const PARTS = ['rect', 'ellipse', 'diamond', 'draw', 'link', 'text']
const DIGITS = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ'

const num = (v: unknown, d: number) => (typeof v === 'number' && Number.isFinite(v) ? v : d)
const turn = (p: Pt, c: Pt, a: number): Pt => {
  const [cos, sin, x, y] = [Math.cos(a), Math.sin(a), p.x - c.x, p.y - c.y]
  return { x: c.x + x * cos - y * sin, y: c.y + x * sin + y * cos }
}
const mid = (o: Obj): Pt => ({ x: o.x + o.w / 2, y: o.y + o.h / 2 })

/** How a length along one side carries over: stretched, or the same size held at 0, 0.5 or 1 of that side. */
type Along = { k: number; d: number }
const along = (size: number, was: number, pin: unknown, least: number): Along =>
  pin === 0 || pin === 0.5 || pin === 1 ? { k: least, d: (size - was * least) * pin } : { k: size / was, d: 0 }

/** A part at the size the shape has, with the shape's corner at 0,0. */
function place(p: Obj, pin: unknown[], s: Raw, w: number, h: number): Obj {
  const [aw, ah] = [Math.max(1, num(s.art.w, 100)), Math.max(1, num(s.art.h, 100))]
  const least = Math.min(1, w / aw, h / ah)
  const [x, y] = [along(w, aw, pin[0], least), along(h, ah, pin[1], least)]
  const k = Math.min(x.k, y.k)
  const n: Obj = { ...p, width: p.width * Math.min(1, Math.max(0.3, k)), size: p.size * k }
  if (s.stroke !== 'own' && p.stroke !== 'none') n.stroke = s.stroke ?? 'ink'
  if (s.fill !== 'own' && p.fill !== 'none') n.fill = s.fill ?? 'none'
  if (p.type === 'link') Object.assign(n, { x: p.x * x.k + x.d, y: p.y * y.k + y.d, w: p.w * x.k, h: p.h * y.k, bend: [p.bend[0] * x.k, p.bend[1] * y.k] })
  else {
    const [cos, sin] = [Math.cos(p.angle), Math.sin(p.angle)]
    // A turned part can't be skewed, so it takes the stretch along its own sides.
    let [kw, kh] = p.angle ? [Math.hypot(x.k * cos, y.k * sin), Math.hypot(x.k * sin, y.k * cos)] : [x.k, y.k]
    if (p.type === 'text') { kh = k; if (!p.wrap) kw = k }
    const c = mid(p)
    n.w = Math.max(1, p.w * kw)
    n.h = Math.max(1, p.h * kh)
    n.x = c.x * x.k + x.d - n.w / 2
    n.y = c.y * y.k + y.d - n.h / 2
    if (p.angle && p.type !== 'text') n.angle = Math.atan2(y.k * sin, x.k * cos)
  }
  if (s.flipX) mirror(n, 0, w)
  if (s.flipY) mirror(n, 1, h)
  return n
}
/** Seen in a mirror, except that text stays readable. */
function mirror(n: Obj, axis: 0 | 1, size: number) {
  const [at, len] = axis ? (['y', 'h'] as const) : (['x', 'w'] as const)
  const away = (a: Anchor | null): Anchor | null => a && { ...a, u: axis ? a.u : 1 - a.u, v: axis ? 1 - a.v : a.v }
  if (n.type === 'link') {
    n[at] = size - n[at]
    n[len] = -n[len]
    n.bend = axis ? [n.bend[0], -n.bend[1]] : [-n.bend[0], n.bend[1]]
    n.from = away(n.from)
    n.to = away(n.to)
    return
  }
  n[at] = size - n[at] - n[len]
  if (n.type === 'text') return
  n.angle = -n.angle
  if (n.type === 'draw') n.pts = n.pts!.map((v, i) => (i % 3 === axis ? (axis ? n.ph : n.pw) - v : v))
}

/** What one shape was made of, where it is now, bottom to top. The largest part keeps its id, and with it its comments, links and tasks. */
function burst(s: Raw): { parts: Obj[]; group: Raw | null } {
  const [x, y, w, h, angle] = [num(s.x, 0), num(s.y, 0), Math.max(1, num(s.w, 100)), Math.max(1, num(s.h, 100)), num(s.angle, 0)]
  const c = { x: x + w / 2, y: y + h / 2 }
  const drawn = (Array.isArray(s.art?.parts) ? (s.art.parts as Raw[]) : []).slice(0, 300).flatMap((raw) => {
    const p = raw && PARTS.includes(raw.type) ? clean(raw) : null
    return p ? [{ from: p.id, o: place(p, Array.isArray(raw.pin) ? raw.pin : [], s, w, h) }] : []
  })
  const label = typeof s.text === 'string' && s.text.trim() && clean({ ...s, id: 'label', type: 'text', art: undefined, stroke: s.stroke === 'own' ? 'ink' : s.stroke, fill: 'none', wrap: true, align: s.align ?? 'center' })
  if (label) {
    const tall = Math.min(h, label.text.split('\n').length * label.size * 1.28)
    drawn.push({ from: '', o: { ...label, x: w * 0.06, y: (h - tall) / 2, w: w * 0.88, h: tall, angle: 0, opacity: 100 } })
  }
  if (!drawn.length) return { parts: [], group: null }
  const size = (o: Obj) => (o.type === 'link' ? 0 : o.w * o.h * (o.type === 'text' ? 1e-6 : 1))
  const main = drawn.reduce((a, b) => (size(b.o) > size(a.o) ? b : a))
  const stem = String(s.id).slice(0, 56)
  const ids = new Map(drawn.map((d, i) => [d, d === main ? (s.id as string) : `${stem}-${i}`]))
  const named = new Map(drawn.filter((d) => d.from).map((d) => [d.from, ids.get(d)!]))
  const to = (a: Anchor | null) => (a && named.has(a.id) ? { ...a, id: named.get(a.id)! } : null)
  const group = s.group ?? (drawn.length > 1 ? `${stem}-g` : null)
  const z = typeof s.z === 'string' ? s.z : 'a0'
  const parts = drawn.map((d, i): Obj => {
    const p = d.o
    const n: Obj = {
      ...p, id: ids.get(d)!, group, from: to(p.from), to: to(p.to), opacity: (p.opacity * num(s.opacity, 100)) / 100,
      // Right above where the shape was, and below whatever came next.
      z: `${z}00000000${DIGITS[Math.floor(i / 36)]}${DIGITS[i % 36]}V`,
      href: d === main ? s.href ?? null : null,
    }
    if (p.type === 'link') {
      const [a, b] = [{ x: x + p.x, y: y + p.y }, { x: x + p.x + p.w, y: y + p.y + p.h }].map((q) => turn(q, c, angle))
      const bend = turn({ x: p.bend[0], y: p.bend[1] }, { x: 0, y: 0 }, angle)
      return { ...n, x: a.x, y: a.y, w: b.x - a.x, h: b.y - a.y, bend: [bend.x, bend.y] }
    }
    const m = turn({ x: x + p.x + p.w / 2, y: y + p.y + p.h / 2 }, c, angle)
    return { ...n, x: m.x - p.w / 2, y: m.y - p.h / 2, angle: p.angle + angle }
  })
  return { parts, group: group && !s.group ? { id: group, name: s.art?.name || 'Shape', hidden: false, locked: false, faded: false } : null }
}

/** The same spot as an anchor on whichever part is nearest to it. */
function reattach(a: Raw, s: Raw, parts: Obj[]): Anchor | null {
  const [w, h] = [num(s.w, 1), num(s.h, 1)]
  const p = turn({ x: num(s.x, 0) + w * num(a.u, 0.5), y: num(s.y, 0) + h * num(a.v, 0.5) }, { x: num(s.x, 0) + w / 2, y: num(s.y, 0) + h / 2 }, num(s.angle, 0))
  let best: { a: Anchor; far: number; area: number } | null = null
  for (const o of parts) {
    if (o.type === 'link' || (o.type === 'draw' && !o.closed)) continue
    const q = turn(p, mid(o), -o.angle)
    const [u, v] = [(q.x - o.x) / o.w, (q.y - o.y) / o.h].map((n) => Math.min(1, Math.max(0, n)))
    const far = Math.round(Math.hypot(q.x - (o.x + u * o.w), q.y - (o.y + v * o.h)))
    const area = o.w * o.h
    if (!best || far < best.far || (far === best.far && area > best.area)) best = { a: { id: o.id, u, v }, far, area }
  }
  return best?.a ?? null
}

/** A drawing without custom shapes. Hands back the same lists when there are none, which is nearly always. */
export function unshape<O, G>(objects: O[], groups: G[]): { objects: (O | Raw)[]; groups: (G | Raw)[] } {
  const shapes = new Map((objects as Raw[]).filter((o) => o?.type === 'shape' && typeof o.id === 'string').map((s) => [s.id as string, { s, ...burst(s) }]))
  if (!shapes.size) return { objects, groups }
  const end = (a: Raw | null | undefined) => { const x = a && shapes.get(a.id); return x ? reattach(a, x.s, x.parts) : a }
  return {
    objects: (objects as Raw[]).flatMap((o) => {
      const x = shapes.get(o?.id)
      if (x) return x.parts.map(slim)
      return o?.type === 'link' && (shapes.has(o.from?.id) || shapes.has(o.to?.id)) ? [{ ...o, from: end(o.from), to: end(o.to) }] : [o]
    }),
    groups: [...groups, ...[...shapes.values()].flatMap((x) => (x.group ? [x.group] : []))],
  }
}
