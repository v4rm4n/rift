import { getStroke } from 'perfect-freehand'
import rough from 'roughjs'
import type { Drawable, Options } from 'roughjs/bin/core'
import type { Head, Obj } from '../../../shared/model.ts'
import { depthBelow, mod, preview, type Preview } from '../lib/world.ts'
import { bounds, boundsOf, meets, mid, route, simplify, strokePts, toWorld, turn, type Box, type Cam, type Pt } from './geom.ts'
import { changed, frameAt, picture } from './images.ts'
import { boxSize, cellText, gridOf, inkBox, PADX, scrollOf, zones, type Line } from './table.ts'
import { FONTS, LEADING, fontOf, labelWidth, layout } from './text.ts'
import { ground, mix, paint, readable, theme } from './theme.ts'

/**
 * Drawing. Every object is turned once into Path2D shapes by the doodle engine
 * and reused until its geometry changes, so panning and zooming only replays them.
 */

export const gen = rough.generator()
export type Part = { path: Path2D; how: 'line' | 'fill' | 'hatch' | 'ink' }
type Made = { key: string; parts: Part[] }
const made = new WeakMap<Obj, Made>()
const byKey = new Map<string, Part[]>()

const OPS = { path: 'line', fillPath: 'fill', fillSketch: 'hatch' } as const
export const convert = (d: Drawable): Part[] => d.sets.map((s) => ({ path: new Path2D(gen.opsToPath(s, 2)), how: OPS[s.type] }))

/** How shaky a line is: calmer on small shapes, where wobble would look like a mistake. */
function options(o: Obj, size: number): Options {
  const calm = size < 40 ? 0.5 : size < 90 ? 0.8 : 1
  return {
    seed: o.seed,
    roughness: o.rough * 1.1 * calm,
    bowing: o.rough ? 1 + o.rough * 0.4 : 0,
    disableMultiStroke: o.dash !== 'solid' || o.rough === 0,
    preserveVertices: o.rough < 1,
    strokeWidth: 1,
    curveFitting: 1,
    curveStepCount: 9,
    ...(o.fill === 'none' ? {} : {
      fill: '#000',
      fillStyle: o.fillStyle === 'cross' ? 'cross-hatch' : o.fillStyle,
      hachureGap: (o.fillStyle === 'dots' ? 9 : 6) + o.width * 1.6,
      fillWeight: o.fillStyle === 'dots' ? 1.4 + o.width * 0.4 : 1,
      hachureAngle: -41,
    }),
  }
}

function roundRect(w: number, h: number, r: number) {
  return `M${r} 0L${w - r} 0Q${w} 0 ${w} ${r}L${w} ${h - r}Q${w} ${h} ${w - r} ${h}L${r} ${h}Q0 ${h} 0 ${h - r}L0 ${r}Q0 0 ${r} 0Z`
}
function roundDiamond(w: number, h: number) {
  const [a, b] = [w * 0.13, h * 0.13]
  const [x, y] = [w / 2, h / 2]
  return `M${x + a} ${b}L${w - a} ${y - b}Q${w} ${y} ${w - a} ${y + b}L${x + a} ${h - b}Q${x} ${h} ${x - a} ${h - b}L${a} ${y + b}Q0 ${y} ${a} ${y - b}L${x - a} ${b}Q${x} 0 ${x + a} ${b}Z`
}

function inkPath(o: Obj): Path2D {
  const pts = strokePts(o)
  const pressures = o.pts!.filter((_, i) => i % 3 === 2)
  const real = pressures.some((p) => p !== 0.5)
  const ring = getStroke(pts.map((p, i) => [p.x - o.x, p.y - o.y, pressures[i]]), {
    size: o.width * 2.1 + 1.2, thinning: 0.55, smoothing: 0.5, streamline: 0.35, simulatePressure: !real, last: true,
  })
  const path = new Path2D()
  if (ring.length < 3) {
    path.arc(pts[0].x - o.x, pts[0].y - o.y, o.width, 0, 7)
    return path
  }
  path.moveTo((ring[0][0] + ring[1][0]) / 2, (ring[0][1] + ring[1][1]) / 2)
  for (let i = 1; i <= ring.length; i++) {
    const [p, q] = [ring[i % ring.length], ring[(i + 1) % ring.length]]
    path.quadraticCurveTo(p[0], p[1], (p[0] + q[0]) / 2, (p[1] + q[1]) / 2)
  }
  path.closePath()
  return path
}

function head(kind: Head, tip: Pt, from: Pt, o: Obj): Part[] {
  if (kind === 'none') return []
  const a = Math.atan2(tip.y - from.y, tip.x - from.x)
  const size = 9 + o.width * 3.2
  const at = (angle: number, len = size): [number, number] => [tip.x + Math.cos(a + angle) * len, tip.y + Math.sin(a + angle) * len]
  const opt: Options = { seed: o.seed + 3, roughness: o.rough * 0.7, bowing: 1, disableMultiStroke: o.rough === 0 }
  const [l, r] = [at(Math.PI - 0.45), at(Math.PI + 0.45)]
  if (kind === 'arrow') return convert(gen.linearPath([l, [tip.x, tip.y], r], opt))
  if (kind === 'triangle') return convert(gen.polygon([l, [tip.x, tip.y], r], { ...opt, fill: '#000', fillStyle: 'solid' }))
  if (kind === 'dot') return convert(gen.circle(tip.x, tip.y, size * 0.75, { ...opt, fill: '#000', fillStyle: 'solid' }))
  return convert(gen.line(...at(Math.PI / 2, size * 0.6), ...at(-Math.PI / 2, size * 0.6), opt))
}

/** Shapes in the object's own space (origin at its top-left corner). */
function partsOf(o: Obj, find: Find): Part[] {
  let key: string
  let r: ReturnType<typeof route> | null = null
  if (o.type === 'link') {
    r = route(o, find)
    key = `l|${r.pts.map((p) => `${(p.x - r!.a.x).toFixed(1)},${(p.y - r!.a.y).toFixed(1)}`).join()}|${o.headA}${o.headB}|${o.width}|${o.rough}|${o.seed}|${o.dash}|${o.round}`
  } else {
    const known = made.get(o)
    if (known) return known.parts
    key = `${o.type}|${o.w.toFixed(1)}|${o.h.toFixed(1)}|${o.rough}|${o.seed}|${o.width}|${o.dash}|${o.round}|${o.fill === 'none' ? '' : o.fillStyle}|${o.type === 'draw' ? `${o.id}${o.pts!.length}${o.closed}${o.pw}` : ''}`
  }
  let parts = byKey.get(key)
  if (!parts) {
    parts = make(o, r)
    if (byKey.size > 6000) byKey.clear()
    byKey.set(key, parts)
  }
  if (o.type !== 'link') made.set(o, { key, parts })
  return parts
}

function make(o: Obj, r: ReturnType<typeof route> | null): Part[] {
  const opt = options(o, Math.max(Math.abs(o.w), Math.abs(o.h)))
  switch (o.type) {
    case 'rect':
    case 'note': {
      const c = o.type === 'note' ? 3 : o.round ? Math.min(26, Math.min(o.w, o.h) * 0.22) : 0
      return convert(c ? gen.path(roundRect(o.w, o.h, c), { ...opt, preserveVertices: true }) : gen.rectangle(0, 0, o.w, o.h, opt))
    }
    case 'module': return convert(gen.path(roundRect(o.w, o.h, 16), { ...opt, preserveVertices: true, fill: undefined }))
    case 'ellipse': return convert(gen.ellipse(o.w / 2, o.h / 2, o.w, o.h, opt))
    case 'diamond': return convert(o.round
      ? gen.path(roundDiamond(o.w, o.h), { ...opt, preserveVertices: true })
      : gen.polygon([[o.w / 2, 0], [o.w, o.h / 2], [o.w / 2, o.h], [0, o.h / 2]], opt))
    case 'draw': {
      const pts = strokePts(o)
      const flat = simplify(pts, 1.4).map((p): [number, number] => [p.x - o.x, p.y - o.y])
      if (o.closed) return flat.length < 3 ? [] : convert(gen.curve([...flat, flat[0], flat[1]], { ...opt, roughness: o.rough * 0.6 }))
      const loop = o.fill !== 'none' && flat.length > 2 && Math.hypot(flat[0][0] - flat.at(-1)![0], flat[0][1] - flat.at(-1)![1]) < Math.max(40, Math.max(o.w, o.h) * 0.25)
      const fill = loop ? convert(gen.polygon(flat, { ...opt, stroke: 'none', roughness: Math.min(1, o.rough) })).filter((p) => p.how !== 'line') : []
      return [...fill, { path: inkPath(o), how: 'ink' }]
    }
    case 'link': {
      const at = (p: Pt): [number, number] => [p.x - r!.a.x, p.y - r!.a.y]
      const zero = { x: 0, y: 0 }
      const pts = r!.pts.map(at)
      const soft = { ...opt, roughness: o.rough * 0.8, fill: undefined }
      let line: Part[]
      if (pts.length === 2) line = convert(gen.line(...pts[0], ...pts[1], soft))
      else if (!r!.elbow) line = convert(gen.curve(pts.filter((_, i) => i % 4 === 0), { ...soft, roughness: o.rough * 0.6 }))
      else {
        let d = `M${pts[0]}`
        for (let i = 1; i < pts.length - 1; i++) {
          const [p, q, n] = [pts[i - 1], pts[i], pts[i + 1]]
          const [d1, d2] = [Math.hypot(q[0] - p[0], q[1] - p[1]), Math.hypot(n[0] - q[0], n[1] - q[1])]
          const c = o.round ? Math.min(14, d1 / 2, d2 / 2) : 0
          if (!c) { d += `L${q}`; continue }
          d += `L${q[0] + ((p[0] - q[0]) / d1) * c} ${q[1] + ((p[1] - q[1]) / d1) * c}Q${q} ${q[0] + ((n[0] - q[0]) / d2) * c} ${q[1] + ((n[1] - q[1]) / d2) * c}`
        }
        line = convert(gen.path(`${d}L${pts.at(-1)}`, { ...soft, preserveVertices: true }))
      }
      const xy = (p: [number, number]) => ({ x: p[0], y: p[1] })
      const [second, before] = [pts[Math.min(1 + (pts.length > 8 ? 1 : 0), pts.length - 1)], pts[Math.max(pts.length - 2 - (pts.length > 8 ? 1 : 0), 0)]]
      return [...line, ...head(o.headA, zero, xy(second), o).map(solid), ...head(o.headB, xy(pts.at(-1)!), xy(before), o).map(solid)]
    }
    default: return []
  }
}
const heads = new WeakSet<Part>()
const solid = (p: Part) => { heads.add(p); return p }

export type Find = (id: string) => Obj | undefined
type Ctx = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D
export type Pen = Ctx
export type Scenery = {
  objects: Iterable<Obj>
  find: Find
  /** 0..1 visibility of one object; 0 skips it. */
  alpha?: (o: Obj) => number
  scale?: (o: Obj) => number
  /** Skip this object's text while it is being edited. */
  editing?: string | null
  /** In a table, only the text of this cell. */
  cell?: string | null
  now?: number
}
/** True when the last frame contained something that moves by itself, i.e. a GIF. */
export let moving = false
export const resetMoving = () => { moving = false }

const DASH = { solid: [], dashed: [3.4, 2.6], dotted: [0.05, 2.1] }

export function drawScene(g: Ctx, s: Scenery, cam: Cam, view: { w: number; h: number }, base: DOMMatrix, depth = 0) {
  const a = toWorld({ x: 0, y: 0 }, cam)
  const seen: Box = { x: a.x, y: a.y, w: view.w / cam.z, h: view.h / cam.z }
  for (const o of s.objects) {
    const alpha = (s.alpha ? s.alpha(o) : 1) * (o.opacity / 100)
    if (alpha <= 0.004) continue
    const b = bounds(o, s.find)
    const pad = o.width * 2 + 16 / cam.z
    if (!meets({ x: b.x - pad, y: b.y - pad - (o.type === 'module' ? 40 : 0), w: b.w + pad * 2, h: b.h + pad * 2 + 40 }, seen)) continue
    g.setTransform(base)
    g.scale(cam.z, cam.z)
    g.translate(-cam.x, -cam.y)
    g.globalAlpha = alpha
    const k = s.scale?.(o) ?? 1
    if (o.type === 'link') {
      const p = route(o, s.find)
      g.translate(p.a.x, p.a.y)
      drawLink(g, o, s, p, cam.z)
      continue
    }
    const c = mid(o)
    if (o.angle || k !== 1) {
      g.translate(c.x, c.y)
      g.rotate(o.angle)
      g.scale(k, k)
      g.translate(-c.x, -c.y)
    }
    g.translate(o.x, o.y)
    // Too small to make out: a plain block is both faster and clearer.
    if (Math.max(o.w, o.h) * cam.z < 5) {
      g.fillStyle = paint(o.fill !== 'none' ? o.fill : o.stroke === 'none' ? 'gray' : o.stroke)
      g.globalAlpha *= 0.6
      g.fillRect(0, 0, o.w, o.h)
      continue
    }
    if (o.type === 'module') drawModule(g, o, s, cam, view, base, depth)
    else if (o.type === 'image') drawImage(g, o, s)
    else if (o.type === 'table' || o.type === 'list') drawTable(g, o, cam.z, s.editing === o.id ? s.cell ?? null : null, o.angle ? null : { x: seen.x - o.x, y: seen.y - o.y, w: seen.w, h: seen.h })
    else if (o.type === 'chart') { if (charts) charts.drawChart(g, o, s.find, cam.z); else needCharts() }
    else if (o.type === 'doc') { if (pages) pages.drawPage(g, o, s.find, cam.z, s.now ?? 0); else needPages() }
    else if (o.type === 'text') {
      if (s.editing !== o.id) drawLines(g, o, layout(o.text, o.font, o.size, o.wrap ? o.w : Infinity).lines, 0, o.w, 0, paint(o.stroke), cam.z)
    } else {
      if (o.type === 'note') drawPaper(g, o)
      drawParts(g, o, partsOf(o, s.find))
      if (o.text && s.editing !== o.id) drawLabel(g, o, cam.z)
    }
  }
  g.globalAlpha = 1
}

function drawParts(g: Ctx, o: Obj, parts: Part[], stroke = o.stroke) {
  const line = stroke === 'none' ? null : paint(stroke)
  const fill = o.fill === 'none' || o.type === 'note' ? null : paint(o.fill)
  g.lineCap = 'round'
  g.lineJoin = 'round'
  for (const p of parts) {
    if (heads.has(p)) {
      if (!line) continue
      g.setLineDash([])
      if (p.how === 'fill') { g.fillStyle = line; g.fill(p.path) } else { g.strokeStyle = line; g.lineWidth = o.width; g.stroke(p.path) }
    } else if (p.how === 'fill') {
      if (fill) { g.fillStyle = fill; g.fill(p.path) }
    } else if (p.how === 'hatch') {
      if (!fill) continue
      g.setLineDash([])
      g.strokeStyle = fill
      g.lineWidth = o.fillStyle === 'dots' ? 1.6 : 0.9 + o.width * 0.55
      g.stroke(p.path)
    } else if (line) {
      if (p.how === 'ink') { g.fillStyle = line; g.fill(p.path); continue }
      g.setLineDash(DASH[o.dash].map((d) => d * (o.width + 1.5)))
      g.strokeStyle = line
      g.lineWidth = o.width
      g.stroke(p.path)
    }
  }
  g.setLineDash([])
}

function drawPaper(g: Ctx, o: Obj) {
  const hex = paint(o.fill === 'none' ? 'yellow.soft' : o.fill)
  g.fillStyle = theme().dark ? 'rgba(0,0,0,.35)' : 'rgba(20,20,40,.13)'
  g.beginPath()
  g.moveTo(5, o.h - 6); g.quadraticCurveTo(o.w / 2, o.h + 2, o.w - 4, o.h + 7); g.lineTo(o.w - 3, o.h - 12); g.lineTo(5, o.h - 14)
  g.fill()
  g.fillStyle = hex
  g.beginPath()
  g.roundRect(0, 0, o.w, o.h, 3)
  g.fill()
}

/** Text on a filled shape picks black or white for itself when the ink would be hard to read. */
export function labelColour(o: Obj): string {
  if (o.type === 'note') return readable(paint(o.fill === 'none' ? 'yellow.soft' : o.fill))
  if (o.fill !== 'none' && o.fillStyle === 'solid') return readable(paint(o.fill))
  return paint(o.stroke === 'none' ? 'ink' : o.stroke)
}
function drawLabel(g: Ctx, o: Obj, z: number) {
  const max = labelWidth(o)
  const l = layout(o.text, o.font, o.size, max)
  // On a scribbled fill, a rim of paper keeps the words readable.
  const rim = o.fill !== 'none' && o.fillStyle !== 'solid' && o.type !== 'note'
  drawLines(g, o, l.lines, (o.w - max) / 2, max, (o.h - l.h) / 2, labelColour(o), z, rim)
}
export function drawLines(g: Ctx, o: Obj, lines: string[], x: number, w: number, y: number, colour: string, z: number, rim = false, heavy = false) {
  const step = o.size * LEADING
  g.fillStyle = colour
  if (o.size * z < 3.2) {
    const a = g.globalAlpha
    g.globalAlpha = a * 0.45
    for (let i = 0; i < lines.length; i++) {
      const lw = Math.min(w, lines[i].length * o.size * 0.5)
      g.fillRect(x + (o.align === 'left' ? 0 : o.align === 'right' ? w - lw : (w - lw) / 2), y + step * i + step * 0.35, lw, step * 0.3)
    }
    g.globalAlpha = a
    return
  }
  g.font = fontOf(o.font, o.size)
  g.textAlign = o.align
  g.textBaseline = 'middle'
  const at = o.align === 'left' ? x : o.align === 'right' ? x + w : x + w / 2
  if (rim) {
    g.strokeStyle = theme().paper
    g.lineWidth = o.size * 0.34
    g.lineJoin = 'round'
    for (let i = 0; i < lines.length; i++) if (lines[i]) g.strokeText(lines[i], at, y + step * (i + 0.5))
  }
  for (let i = 0; i < lines.length; i++) if (lines[i]) g.fillText(lines[i], at, y + step * (i + 0.5))
  if (!heavy) return
  // The hand-drawn font has one weight, so bold is the same pen pressed harder.
  g.strokeStyle = colour
  g.lineWidth = o.size * 0.045
  g.lineJoin = 'round'
  for (let i = 0; i < lines.length; i++) if (lines[i]) g.strokeText(lines[i], at, y + step * (i + 0.5))
}

// ── Tables and charts ────────────────────────────────────────────────────────

/** Charts are fetched the first time one is on screen. */
let charts: typeof import('./chart.ts') | null = null
let coming = false
function needCharts() {
  if (coming) return
  coming = true
  void import('./chart.ts').then((m) => { charts = m; changed() }, () => { coming = false })
}

/** And so is what draws Riftdocs. */
let pages: typeof import('./page.ts') | null = null
let onTheWay = false
function needPages() {
  if (onTheWay) return
  onTheWay = true
  void import('./page.ts').then((m) => { pages = m; changed() }, () => { onTheWay = false })
}

const ruled = new WeakMap<Obj, { edge: Part[]; rules: Part[] }>()
/** The outline of a table and the lines inside it, each with its own wobble so resizing one leaves the rest alone. */
function rulesOf(o: Obj) {
  const known = ruled.get(o)
  if (known) return known
  const t = gridOf(o)
  const opt = { ...options(o, 200), fill: undefined, roughness: o.rough * 0.7 }
  const soft = { ...opt, disableMultiStroke: true, roughness: o.rough * 0.8 }
  const keep = (key: string, make: () => Part[]) => { let p = byKey.get(key); if (!p) byKey.set(key, (p = make())); return p }
  const look = `${o.rough}|${o.seed}|${o.dash}|${o.round}`
  const out = {
    edge: keep(`t|${o.w.toFixed(1)}|${o.h.toFixed(1)}|${look}`, () => convert(o.round ? gen.path(roundRect(o.w, o.h, Math.min(9, o.w / 4, o.h / 4)), { ...opt, preserveVertices: true }) : gen.rectangle(0, 0, o.w, o.h, opt))),
    rules: o.type === 'list' ? [] : [
      ...t.cols.slice(1).map((l, i) => keep(`v|${l.pos.toFixed(1)}|${t.h.toFixed(1)}|${i}|${look}`, () => convert(gen.line(l.pos, 0, l.pos, t.h, { ...soft, seed: o.seed + i + 1 })))),
      ...t.rows.slice(1).map((l, i) => keep(`h|${l.pos.toFixed(1)}|${t.w.toFixed(1)}|${i}|${look}`, () => convert(gen.line(0, l.pos, t.w, l.pos, { ...soft, seed: o.seed + i + 501 })))),
    ].flat(),
  }
  ruled.set(o, out)
  return out
}

/** The box in front of a checklist item, with a tick once it is done. */
function drawBox(g: Ctx, o: Obj, r: Line) {
  const s = boxSize(o)
  const key = `b|${s.toFixed(1)}|${o.rough}|${o.seed}`
  let parts = byKey.get(key)
  if (!parts) byKey.set(key, (parts = convert(gen.path(roundRect(s, s, s * 0.24), { ...options(o, 60), fill: undefined, roughness: o.rough * 0.6, preserveVertices: true }))))
  const y = r.pos + inkBox(o, { ...r, pos: 0 }, ONE, o.size * LEADING).y + (o.size * LEADING - s) / 2
  const c = o.fill === 'none' ? paint('green') : paint(o.fill.split('.')[0])
  g.translate(PADX, y)
  if (r.done) {
    g.fillStyle = c
    g.beginPath()
    g.roundRect(0, 0, s, s, s * 0.24)
    g.fill()
  }
  drawParts(g, { ...o, fill: 'none', width: Math.min(o.width, s * 0.12), stroke: r.done ? c : o.stroke === 'none' ? 'ink' : o.stroke }, parts)
  if (r.done) {
    g.strokeStyle = readable(c)
    g.lineWidth = s * 0.13
    g.beginPath()
    g.moveTo(s * 0.22, s * 0.54); g.quadraticCurveTo(s * 0.36, s * 0.62, s * 0.42, s * 0.76); g.quadraticCurveTo(s * 0.56, s * 0.42, s * 0.82, s * 0.24)
    g.stroke()
  }
  g.translate(-PADX, -y)
}
const ONE: Line = { id: '', key: '', pos: 0, size: 100, bold: false, done: false }

function drawTable(g: Ctx, o: Obj, z: number, editing: string | null, seen: Box | null) {
  const t = gridOf(o)
  const { edge, rules } = rulesOf(o)
  const alpha = g.globalAlpha
  const ink = paint(o.stroke === 'none' ? 'ink' : o.stroke)
  const tint = o.fill === 'none' ? ink : paint(o.fill)
  const strong = o.fill === 'none' ? 0.09 : o.fill.endsWith('.soft') ? 1 : 0.32
  const m = o.framed ? g.getTransform() : null
  for (const b of zones(o)) {
    if (m) {
      g.save()
      g.beginPath()
      g.rect(b.x, b.y, b.w, b.h)
      g.clip()
      g.translate(-b.dx, -b.dy)
    }
    const [x0, y0] = [Math.max(b.x + b.dx, seen ? seen.x + b.dx : -Infinity), Math.max(b.y + b.dy, seen ? seen.y + b.dy : -Infinity)]
    const [x1, y1] = [Math.min(b.x + b.dx + b.w, seen ? seen.x + b.dx + seen.w : Infinity), Math.min(b.y + b.dy + b.h, seen ? seen.y + b.dy + seen.h : Infinity)]
    const [rows, cols] = [t.rows.filter((l) => l.pos < y1 && l.pos + l.size > y0), t.cols.filter((l) => l.pos < x1 && l.pos + l.size > x0)]
    g.fillStyle = tint
    g.globalAlpha = alpha * strong
    const inset = o.round ? 2 : 0
    for (const l of rows) if (l.bold) g.fillRect(inset, l.pos + (l.pos ? 0 : inset), t.w - inset * 2, l.size - (l.pos ? 0 : inset))
    for (const l of cols) if (l.bold) for (const r of rows) if (!r.bold) g.fillRect(l.pos + (l.pos ? 0 : inset), r.pos, l.size - (l.pos ? 0 : inset), r.size)
    g.globalAlpha = alpha * 0.55
    if (o.stroke !== 'none' && rules.length) drawParts(g, { ...o, fill: 'none', width: Math.max(0.8, o.width * 0.6) }, rules)
    g.globalAlpha = alpha
    if (o.type === 'list') for (const r of rows) drawBox(g, o, r)
    for (const r of rows) for (const c of cols) {
      const text = cellText(o, r.id, c.id)
      if (!text || editing === `x:${r.id}:${c.id}`) continue
      const at = inkBox(o, r, c, 0)
      const l = layout(text, o.font, o.size, at.w)
      const heavy = r.bold || c.bold
      const { y } = inkBox(o, r, c, l.h)
      if (r.done) {
        g.globalAlpha = alpha * 0.5
        g.strokeStyle = ink
        g.lineWidth = Math.max(1, o.size * 0.07)
        g.beginPath()
        l.lines.forEach((t, i) => {
          const [w, ly] = [layout(t, o.font, o.size).w, y + o.size * LEADING * (i + 0.53)]
          const x = o.align === 'left' ? at.x : o.align === 'right' ? at.x + at.w - w : at.x + (at.w - w) / 2
          g.moveTo(x - 2, ly); g.lineTo(x + w + 2, ly - o.size * 0.06)
        })
        g.stroke()
      }
      drawLines(g, o, l.lines, at.x, at.w, y, heavy && strong === 1 ? readable(tint) : ink, z, false, heavy)
      g.globalAlpha = alpha
    }
    if (m) g.restore()
  }
  if (o.stroke !== 'none' && (o.type === 'table' || o.framed)) drawParts(g, { ...o, fill: 'none' }, edge)
  if (!m) return
  // Thumbs that say how much more there is.
  const s = scrollOf(o)
  g.fillStyle = ink
  g.globalAlpha = alpha * 0.35
  g.beginPath()
  if (t.h > o.h + 1) g.roundRect(o.w - 8, 5 + (s.y / t.h) * (o.h - 10), 4, Math.max(14, (o.h / t.h) * (o.h - 10)), 2)
  if (t.w > o.w + 1) g.roundRect(5 + (s.x / t.w) * (o.w - 10), o.h - 8, Math.max(14, (o.w / t.w) * (o.w - 10)), 4, 2)
  g.fill()
  g.globalAlpha = alpha
}

function drawLink(g: Ctx, o: Obj, s: Scenery, r: ReturnType<typeof route>, z: number) {
  const parts = partsOf(o, s.find)
  if (!o.text || s.editing === o.id) return drawParts(g, o, parts)
  // Leave a gap in the line where its label sits.
  const l = layout(o.text, o.font, o.size, 260)
  const [mx, my] = [r.mid.x - r.a.x, r.mid.y - r.a.y]
  g.save()
  const all = new Path2D()
  all.rect(-1e5, -1e5, 2e5, 2e5)
  all.rect(mx - l.w / 2 - 6, my - l.h / 2 - 2, l.w + 12, l.h + 4)
  g.clip(all, 'evenodd')
  drawParts(g, o, parts)
  g.restore()
  drawLines(g, { ...o, align: 'center' }, l.lines, mx - l.w / 2, l.w, my - l.h / 2, paint(o.stroke === 'none' ? 'ink' : o.stroke), z)
}

/** The mark on a video that starts it, in the middle of it. */
const playSize = (o: Obj) => Math.min(36, Math.min(o.w, o.h) * 0.2)
export function onPlay(o: Obj, p: Pt): boolean {
  return !!o.film && Math.hypot(p.x - o.x - o.w / 2, p.y - o.y - o.h / 2) < playSize(o) * 1.15
}
export function drawPlay(g: Ctx, x: number, y: number, r: number) {
  g.fillStyle = 'rgb(20 20 24 / .62)'
  g.beginPath(); g.arc(x, y, r, 0, 7); g.fill()
  g.fillStyle = '#fff'
  g.lineJoin = 'round'
  g.beginPath(); g.moveTo(x - r * 0.3, y - r * 0.46); g.lineTo(x + r * 0.5, y); g.lineTo(x - r * 0.3, y + r * 0.46); g.closePath(); g.fill()
}

function drawImage(g: Ctx, o: Obj, s: Scenery) {
  const p = picture(o.asset!)
  const src = p.state === 'ready' && frameAt(p, s.now ?? 0)
  if (src) {
    if (p.frames) moving = true
    g.save()
    if (o.round) { g.beginPath(); g.roundRect(0, 0, o.w, o.h, Math.min(14, Math.min(o.w, o.h) * 0.1)); g.clip() }
    const [x, y, w, h] = o.crop ?? [0, 0, 1, 1]
    if (o.crop) g.drawImage(src, x * p.w, y * p.h, w * p.w, h * p.h, 0, 0, o.w, o.h)
    else g.drawImage(src, 0, 0, o.w, o.h)
    g.restore()
    if (o.film) drawPlay(g, o.w / 2, o.h / 2, playSize(o))
    return
  }
  g.strokeStyle = g.fillStyle = paint('gray')
  g.lineWidth = 1.5
  g.setLineDash([6, 6])
  g.strokeRect(0, 0, o.w, o.h)
  g.setLineDash([])
  if (p.state === 'missing') {
    g.font = fontOf('doodle', Math.min(20, o.w / 8))
    g.textAlign = 'center'
    g.textBaseline = 'middle'
    g.fillText('missing picture', o.w / 2, o.h / 2)
  }
}

// ── Modules ──────────────────────────────────────────────────────────────────

const TITLE = 34
/** The part of a module's card that is a window into it. */
export const windowOf = (o: Obj): Box => {
  const bar = Math.min(TITLE, o.h * 0.3)
  return { x: o.x + 10, y: o.y + bar, w: Math.max(1, o.w - 20), h: Math.max(1, o.h - bar - 10) }
}
/** How the inside of a module maps onto its window: inner = b + (outer - r) / k. */
export function fitWindow(o: Obj, p: Preview | undefined) {
  const r = windowOf(o)
  const b = p?.box ?? { x: -400, y: -260, w: 800, h: 520 }
  const k = Math.min(r.w / (b.w + 60), r.h / (b.h + 60), 1)
  return { k, r: mid(r), b: mid(b) }
}

function drawModule(g: Ctx, o: Obj, s: Scenery, cam: Cam, view: { w: number; h: number }, base: DOMMatrix, depth: number) {
  const m = mod(o.module)
  const p = depth < 6 ? preview(o.module!) : undefined
  const hue = m?.color ?? 'gray'
  const line = paint(hue)
  const t = theme()
  const alpha = g.globalAlpha
  const frame = { ...o, stroke: hue, fill: 'none', rough: 1, width: 2.4 }

  // One extra sheet behind the card for each level nested inside it.
  g.strokeStyle = line
  g.lineWidth = 1.6
  for (let i = m ? depthBelow(m.id) : 0; i > 0; i--) {
    g.globalAlpha = alpha * (0.62 - i * 0.12)
    g.fillStyle = mix(line, t.paper, 0.12)
    g.beginPath()
    g.roundRect(i * 7, -i * 7, o.w, o.h, 16)
    g.fill()
    g.stroke()
  }
  g.globalAlpha = alpha
  g.fillStyle = mix(line, t.paper, t.dark ? 0.3 : 0.2)
  g.beginPath()
  g.roundRect(0, 0, o.w, o.h, 16)
  g.fill()

  const w = windowOf({ ...o, x: 0, y: 0 })
  g.fillStyle = ground(p?.background ?? 'paper')
  g.beginPath()
  g.roundRect(w.x, w.y, w.w, w.h, 9)
  g.fill()

  if (p?.objects.length && w.w * cam.z > 24) {
    g.save()
    g.clip()
    const f = fitWindow(o, p)
    const m0 = g.getTransform()
    // The module's own space, expressed as a camera over this window.
    const inner = m0.translate(f.r.x - o.x, f.r.y - o.y).scale(f.k).translate(-f.b.x, -f.b.y)
    const z = Math.hypot(inner.a, inner.b)
    const by = previewIndex(p)
    if (!o.angle) {
      const dpr = base.a || 1
      const camIn = { z: z / dpr, x: -(inner.e - base.e) / z, y: -(inner.f - base.f) / z }
      drawScene(g, { objects: p.objects, find: by, now: s.now, alpha: (x) => alpha * (x.group && p.faded.has(x.group) ? 0.22 : 1) * portalShown(x) }, camIn, view, base, depth + 1)
    } else {
      drawScene(g, { objects: p.objects, find: by, now: s.now, alpha: (x) => alpha * portalShown(x) }, { x: 0, y: 0, z: 1 }, { w: 1e7, h: 1e7 }, inner, depth + 1)
    }
    g.restore()
    g.globalAlpha = alpha
  } else if (p && !p.objects.length && w.w * cam.z > 90) {
    g.fillStyle = paint('gray')
    g.font = fontOf('doodle', 17)
    g.textAlign = 'center'
    g.textBaseline = 'middle'
    g.fillText('empty, dive in', o.w / 2, w.y + w.h / 2)
  }

  drawParts(g, frame, partsOf(frameObj(o, frame), s.find))
  if (cam.z * 19 > 3) {
    const size = Math.min(19, w.y * 0.6)
    g.font = `${size}px ${FONTS.doodle}`
    g.textAlign = 'left'
    g.textBaseline = 'middle'
    g.fillStyle = paint('ink')
    const badge = m && (m.private || m.linked || m.snapshot) ? (m.private ? 'private' : m.snapshot ? 'snapshot' : 'public') : ''
    let room = o.w - 28
    if (badge) {
      g.font = `${size * 0.68}px ${FONTS.doodle}`
      const bw = g.measureText(badge).width + 14
      if (room - bw > 60) {
        g.fillStyle = line
        g.beginPath()
        g.roundRect(o.w - 12 - bw, w.y / 2 - size * 0.5, bw, size, size / 2)
        g.fill()
        g.fillStyle = readable(line)
        g.fillText(badge, o.w - 5 - bw, w.y / 2 + 0.5)
        room -= bw + 6
      }
      g.font = `${size}px ${FONTS.doodle}`
      g.fillStyle = paint('ink')
    }
    let title = m?.title ?? ''
    if (g.measureText(title).width > room) {
      while (title.length > 1 && g.measureText(`${title}…`).width > room) title = title.slice(0, -1)
      title += '…'
    }
    g.fillText(title, 14, w.y / 2 + 1)
  }
}
/** Frames are derived objects; keep one per card so its shapes stay cached. */
const frames = new WeakMap<Obj, Obj>()
const frameObj = (o: Obj, f: Obj) => { const k = frames.get(o); if (k) return k; frames.set(o, f); return f }
const portalShown = (o: Obj) => (o.type === 'module' && !mod(o.module) ? 0 : 1)
const indexes = new WeakMap<Preview, Find>()
function previewIndex(p: Preview): Find {
  let f = indexes.get(p)
  if (!f) {
    const m = new Map(p.objects.map((o) => [o.id, o]))
    indexes.set(p, (f = (id) => m.get(id)))
  }
  return f
}

/** Draw a list of objects to fit a small canvas, for thumbnails. */
export function thumbnail(canvas: HTMLCanvasElement, objects: Obj[], background: string, find?: Find) {
  const by = new Map(objects.map((o) => [o.id, o]))
  const look = (id: string) => by.get(id) ?? find?.(id)
  const dpr = Math.min(2, devicePixelRatio || 1)
  const [w, h] = [canvas.clientWidth, canvas.clientHeight]
  canvas.width = w * dpr
  canvas.height = h * dpr
  const g = canvas.getContext('2d')!
  g.fillStyle = ground(background)
  g.fillRect(0, 0, canvas.width, canvas.height)
  const b = boundsOf(objects, look)
  if (!b) return
  const z = Math.min(w / (b.w + 50), h / (b.h + 50), 1.2)
  const c = mid(b)
  drawScene(g, { objects, find: look }, { z, x: c.x - w / 2 / z, y: c.y - h / 2 / z }, { w, h }, new DOMMatrix([dpr, 0, 0, dpr, 0, 0]))
}

export { turn }
