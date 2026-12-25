import type { Block, Mark } from '../../../shared/body.ts'
import { assetAt, cleanCrop, walk } from '../../../shared/body.ts'
import { placeOf, titleOf, type FontName, type Obj } from '../../../shared/model.ts'
import { callPlace } from '../lib/links.ts'
import { mod, preview } from '../lib/world.ts'
import { homeId } from '../lib/session.ts'
import { bounds, type Box } from './geom.ts'
import { frameAt, onImage, picture } from './images.ts'
import { drawPlay, drawScene, type Find, type Pen } from './paint.ts'
import { FONTS, onForget } from './text.ts'
import { mix, paint, readable, theme } from './theme.ts'

/**
 * A Riftdoc on the canvas: the paper, its title, and what is written on it, laid out again for
 * the size it has. Fetched when the first doc comes into view.
 */
type Piece = { x: number; y: number; h: number; draw: (g: Pen, c: Look) => void }
type Look = { ink: string; muted: string; blue: string; rule: string; tint: string; find: Find; now: number }
/** `shows`: there is something drawn in it, which may change without the text changing. */
type Laid = { key: string; pieces: Piece[]; h: number; shows: boolean; at: number }
type Run = { text: string; marks?: Mark[]; /** Who is mentioned, or a place, which looks like a link. */ blue?: boolean }

const ctx = document.createElement('canvas').getContext('2d')!
let laid = new WeakMap<Block[], Laid>()
onForget(() => { laid = new WeakMap() })
// Pictures take their place once their size is known.
onImage(() => { laid = new WeakMap() })

const face = (r: Run, size: number, font: FontName, bold: boolean) => {
  const has = (t: string) => r.marks?.some((m) => m.type === t)
  // The hand-drawn font has one weight; bold is the same pen pressed harder, see `write`.
  return `${has('em') ? 'italic ' : ''}${font !== 'doodle' && (bold || has('strong')) ? '700 ' : ''}${has('code') ? size * 0.9 : size}px ${FONTS[has('code') ? 'code' : font]}`
}
/** Words in several styles, broken into lines. Returns where the next thing goes. */
function write(out: Piece[], runs: Run[], x: number, y: number, w: number, size: number, font: FontName, opt: { bold?: boolean; quiet?: boolean } = {}): number {
  const step = size * 1.5
  let line: { text: string; x: number; w: number; run: Run; font: string }[] = []
  let at = 0
  const flush = () => {
    const words = line
    const top = y
    if (words.length) out.push({ x, y: top, h: step, draw: (g, c) => {
      g.textAlign = 'left'
      g.textBaseline = 'middle'
      for (const p of words) {
        const has = (t: string) => p.run.marks?.some((m) => m.type === t)
        const link = p.run.blue || has('link')
        if (has('code')) { g.fillStyle = c.tint; g.fillRect(p.x - 1, top + step * 0.14, p.w + 2, step * 0.72) }
        g.font = p.font
        g.fillStyle = link ? c.blue : opt.quiet ? c.muted : c.ink
        g.fillText(p.text, p.x, top + step / 2)
        if (font === 'doodle' && (opt.bold || has('strong')) && !has('code')) { g.strokeStyle = g.fillStyle; g.lineWidth = size * 0.045; g.strokeText(p.text, p.x, top + step / 2) }
        if ((link && p.run.text[0] !== '@') || has('strike')) { g.fillRect(p.x, top + step * (has('strike') ? 0.52 : 0.82), p.w, Math.max(0.8, size * 0.06)) }
      }
    } })
    line = []
    at = 0
    y += step
  }
  for (const run of runs) {
    const f = face(run, size, font, !!opt.bold)
    ctx.font = f
    for (const [i, part] of run.text.split('\n').entries()) {
      if (i) flush()
      for (const word of part.split(/(?<=\s)/)) {
        let rest = word
        while (rest) {
          let n = rest.length
          const wide = (k: number) => ctx.measureText(rest.slice(0, k).trimEnd()).width
          if (at + wide(n) > w && at) { flush(); continue }
          while (n > 1 && wide(n) > w) n--
          const bit = rest.slice(0, n)
          const full = ctx.measureText(bit).width
          line.push({ text: bit, x: x + at, w: full, run, font: f })
          at += full
          rest = rest.slice(n)
        }
      }
    }
  }
  flush()
  return y
}

const HEADS = [1.75, 1.42, 1.2, 1.08, 1, 1]
const cap = (n: number) => n * 0.62
function blocks(out: Piece[], list: Block[], x: number, y: number, w: number, s: number, font: FontName, find: Find, deep: number): number {
  for (const [i, n] of list.entries()) {
    if (i) y += cap(s)
    // Nobody can read further down than this on a canvas.
    if (y > 6000 || out.length > 3000) return y
    y = block(out, n, x, y, w, s, font, find, deep)
  }
  return y
}
function block(out: Piece[], n: Block, x: number, y: number, w: number, s: number, font: FontName, find: Find, deep: number): number {
  switch (n.type) {
    case 'paragraph': return lines(out, n, x, y, w, s, font)
    case 'heading': return write(out, runs(n), x, y + s * 0.3, w, s * HEADS[(n.attrs!.level as number) - 1], 'doodle', { bold: true })
    case 'code_block': {
      const top = y
      const at = out.push({ x, y, h: 0, draw: () => {} }) - 1
      y = write(out, [{ text: n.content?.[0]?.text ?? '', marks: [] }], x + s * 0.7, y + s * 0.4, w - s * 1.4, s * 0.88, 'code') + s * 0.4
      out[at] = { x, y: top, h: y - top, draw: (g, c) => { g.fillStyle = c.tint; g.beginPath(); g.roundRect(x, top, w, y - top, s * 0.4); g.fill() } }
      return y
    }
    case 'horizontal_rule': out.push({ x, y, h: s, draw: (g, c) => { g.fillStyle = c.rule; g.fillRect(x, y + s / 2, w, Math.max(1, s * 0.08)) } }); return y + s
    case 'blockquote': {
      const end = blocks(out, n.content ?? [], x + s, y, w - s, s, font, find, deep)
      out.push({ x, y, h: end - y, draw: (g, c) => { g.fillStyle = c.rule; g.beginPath(); g.roundRect(x, y, s * 0.2, end - y, s * 0.1); g.fill() } })
      return end
    }
    case 'bullet_list': case 'ordered_list': {
      const from = Number(n.attrs?.order ?? 1)
      for (const [i, item] of (n.content ?? []).entries()) {
        if (i) y += s * 0.25
        const top = y
        const mark = n.type === 'bullet_list' ? '•' : `${from + i}.`
        out.push({ x, y, h: s * 1.5, draw: (g, c) => { g.font = `${s}px ${FONTS[font]}`; g.textAlign = 'right'; g.textBaseline = 'middle'; g.fillStyle = c.muted; g.fillText(mark, x + s * 1.15, top + s * 0.75) } })
        y = blocks(out, item.content ?? [], x + s * 1.6, y, w - s * 1.6, s, font, find, deep)
      }
      return y
    }
    case 'columns': {
      const cols = n.content ?? []
      const gap = s * 1.4
      const room = w - gap * (cols.length - 1)
      const all = cols.reduce((t, c) => t + (c.attrs!.width as number), 0)
      let [cx, end] = [x, y]
      for (const c of cols) {
        const cw = (room * (c.attrs!.width as number)) / all
        end = Math.max(end, blocks(out, c.content ?? [], cx, y, cw, s, font, find, deep))
        cx += cw + gap
      }
      return end
    }
    case 'embed': return element(out, n, x, y, w, s, find, deep)
    default: return y
  }
}
const runs = (n: Block): Run[] => (n.content ?? []).flatMap((c): Run[] => (c.type === 'text' ? [{ text: c.text!, marks: c.marks }] : c.type === 'hard_break' ? [{ text: '\n' }]
  : c.type === 'person' ? [{ text: `@${c.attrs!.name}`, blue: true }] : c.type === 'place' ? [{ text: callPlace(c.attrs!.href as string).name, blue: true }] : []))
/** A line of words, with pictures on lines of their own. */
function lines(out: Piece[], n: Block, x: number, y: number, w: number, s: number, font: FontName): number {
  let some: Block[] = []
  const top = y
  const flush = () => { if (some.length) y = write(out, runs({ type: 'paragraph', content: some }), x, y, w, s, font); some = [] }
  for (const c of n.content ?? []) {
    if (c.type !== 'media') { some.push(c); continue }
    flush()
    y = shot(out, c, x, y, w, s)
  }
  flush()
  return y === top ? y + s * 1.5 : y
}
function shot(out: Piece[], n: Block, x: number, y: number, w: number, s: number): number {
  const film = n.attrs!.kind === 'video'
  const id = assetAt(film ? n.attrs!.poster : n.attrs!.src)
  const p = id ? picture(id) : null
  const [cx, cy, cw, ch] = cleanCrop(n.attrs!.crop) ?? [0, 0, 1, 1]
  const box = Number(n.attrs!.width || 0) / 100
  const iw = p?.state === 'ready' ? Math.min(w, box ? w * box : Math.min(w, p.w * cw)) : w * (box || 0.6)
  const h = p?.state === 'ready' ? (iw * p.h * ch) / (p.w * cw) : iw * 0.56
  out.push({ x, y, h, draw: (g, c) => {
    const src = p?.state === 'ready' ? frameAt(p, c.now) : null
    g.save()
    g.beginPath()
    g.roundRect(x, y, iw, h, s * 0.4)
    if (src) { g.clip(); g.drawImage(src, cx * p!.w, cy * p!.h, cw * p!.w, ch * p!.h, x, y, iw, h) } else { g.fillStyle = c.tint; g.fill() }
    if (film) drawPlay(g, x + iw / 2, y + h / 2, Math.min(iw, h) * 0.17)
    else if (!src) { g.fillStyle = c.muted; g.font = `${s * 0.85}px ${FONTS.plain}`; g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillText(String(n.attrs!.alt || 'Picture').slice(0, 40), x + iw / 2, y + h / 2, iw - s) }
    g.restore()
  } })
  return y + h
}

/** What an address in a doc leads to, as far as it is known here. */
export function lookUp(href: string, find: Find, here: string | null): { o: Obj | undefined; find: Find; name: string } {
  const p = placeOf(href)
  const id = p ? p.module ?? homeId() : ''
  if (p && !p.object) return { o: undefined, find, name: mod(id)?.title ?? 'A place you can’t open' }
  const near = p && (here === id || !here) ? find(p.object!) : undefined
  if (near) return { o: near, find, name: titleOf(near, 80) }
  const v = p && id !== homeId() && mod(id) ? preview(id) : undefined
  const by: Find = (x) => v?.objects.find((o) => o.id === x)
  const o = p?.object ? by(p.object) : undefined
  return { o, find: by, name: o ? titleOf(o, 80) : '' }
}
function element(out: Piece[], n: Block, x: number, y: number, w: number, s: number, find: Find, deep: number): number {
  const { o, find: by, name } = lookUp(n.attrs!.href as string, find, null)
  const width = (w * Number(n.attrs!.width || 100)) / 100
  const chip = !o || o.type === 'module' || o.type === 'doc' || deep > 0
  if (chip) {
    const h = s * 2.4
    out.push({ x, y, h, draw: (g, c) => {
      g.strokeStyle = c.rule
      g.lineWidth = Math.max(1, s * 0.09)
      g.beginPath(); g.roundRect(x, y, width, h, s * 0.4); g.stroke()
      g.font = `${s}px ${FONTS.doodle}`
      g.textAlign = 'left'
      g.textBaseline = 'middle'
      g.fillStyle = c.blue
      g.fillText(name || callPlace(n.attrs!.href as string).name, x + s * 0.8, y + h / 2, width - s * 1.6)
    } })
    return y + h
  }
  const b: Box = bounds(o, by)
  const k = Math.min(width / b.w, 1.25)
  const h = b.h * k
  out.push({ x, y, h, draw: (g, c) => {
    const m = g.getTransform().translate(x, y)
    const a = g.globalAlpha
    g.save()
    drawScene(g, { objects: [o], find: by, now: c.now, alpha: () => a }, { x: b.x, y: b.y, z: k }, { w: 1e6, h: 1e6 }, m, deep + 7)
    g.restore()
    g.globalAlpha = a
  } })
  return y + h
}

const PAD = 1.5
/** Blocks in place for this width. Drawn things in it are looked up again whenever anything around them changed. */
function lay(o: Obj, find: Find): Laid {
  const body = o.body ?? []
  const key = `${o.w.toFixed(1)}|${o.size}|${o.font}|${o.text}`
  const known = laid.get(body)
  if (known?.key === key && (!known.shows || performance.now() - known.at < 400)) return known
  const pieces: Piece[] = []
  const pad = o.size * PAD
  const w = Math.max(o.size * 3, o.w - pad * 2)
  let y = write(pieces, [{ text: o.text.trim() || 'Untitled' }], pad, pad, w, o.size * 1.9, 'doodle', { bold: true, quiet: !o.text.trim() }) + o.size * 0.5
  y = blocks(pieces, body, pad, y, w, o.size, o.font, find, 0)
  const shows = known?.shows ?? [...walk(body)].some((n) => ['embed', 'media', 'place'].includes(n.type))
  const out = { key, pieces, h: y + pad, shows, at: performance.now() }
  laid.set(body, out)
  return out
}

/** The colour of the paper a doc is written on. */
export const paperOf = (o: Obj) => (o.fill === 'none' ? (theme().dark ? mix(paint('ink'), theme().paper, 0.08) : '#ffffff') : paint(o.fill))

export function drawPage(g: Pen, o: Obj, find: Find, z: number, now: number) {
  const paper = paperOf(o)
  const ink = o.fill === 'none' ? paint('ink') : readable(paper)
  const c: Look = { ink, muted: mix(ink, paper, 0.6), blue: o.fill === 'none' ? paint('blue') : ink, rule: mix(ink, paper, 0.22), tint: mix(ink, paper, 0.08), find, now }
  const fold = Math.min(22, o.w * 0.12, o.h * 0.12)
  const alpha = g.globalAlpha
  const sheet = (d: number) => { g.beginPath(); g.moveTo(d + 4, d); g.lineTo(o.w - fold + d, d); g.lineTo(o.w + d, fold + d); g.lineTo(o.w + d, o.h - 4 + d); g.quadraticCurveTo(o.w + d, o.h + d, o.w - 4 + d, o.h + d); g.lineTo(d + 4, o.h + d); g.quadraticCurveTo(d, o.h + d, d, o.h - 4 + d); g.lineTo(d, d + 4); g.quadraticCurveTo(d, d, d + 4, d); g.closePath() }
  g.fillStyle = theme().dark ? 'rgba(0,0,0,.35)' : 'rgba(20,20,40,.1)'
  sheet(3); g.fill()
  g.fillStyle = paper
  sheet(0); g.fill()
  const l = lay(o, find)
  const tiny = o.size * z < 3
  g.save()
  sheet(0); g.clip()
  // Where the text goes on, the last line fades out rather than being cut through.
  const end = l.h > o.h ? o.h - o.size * 0.6 : o.h
  for (const p of l.pieces) {
    if (p.y > end) continue
    if (tiny && p.h < o.size * 2) { g.fillStyle = c.muted; g.globalAlpha = alpha * 0.35; g.fillRect(p.x, p.y + p.h * 0.35, Math.max(0, Math.min(o.w - o.size * PAD - p.x, o.w * (0.5 + ((p.y * 7) % 40) / 100))), p.h * 0.3); g.globalAlpha = alpha; continue }
    p.draw(g, c)
    g.globalAlpha = alpha
  }
  if (l.h > o.h) {
    const f = g.createLinearGradient(0, o.h - o.size * 4, 0, o.h)
    f.addColorStop(0, `${paper}00`)
    f.addColorStop(1, paper)
    g.fillStyle = f
    g.fillRect(0, o.h - o.size * 4, o.w, o.size * 4)
  }
  g.restore()
  g.globalAlpha = alpha
  g.strokeStyle = o.stroke === 'none' ? c.rule : paint(o.stroke)
  g.lineWidth = o.stroke === 'none' ? 1 : o.width
  g.lineJoin = 'round'
  sheet(0); g.stroke()
  g.beginPath(); g.moveTo(o.w - fold, 0); g.lineTo(o.w - fold, fold); g.lineTo(o.w, fold); g.closePath()
  g.fillStyle = mix(ink, paper, 0.1); g.fill(); g.stroke()
}
