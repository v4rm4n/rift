import type { FontName, Obj } from '../../../shared/model.ts'

export const FONTS: Record<FontName, string> = {
  doodle: 'Excalifont, "Onest Variable", system-ui, sans-serif',
  plain: '"Onest Variable", system-ui, sans-serif',
  code: 'ui-monospace, "SF Mono", "Cascadia Mono", Menlo, Consolas, monospace',
}
export const LEADING = 1.28
export const fontOf = (font: FontName, size: number) => `${size}px ${FONTS[font]}`

const ctx = document.createElement('canvas').getContext('2d')!
export type Layout = { lines: string[]; w: number; h: number }
let cache = new Map<string, Layout>()

/** Break text into lines no wider than `max`. */
export function layout(text: string, font: FontName, size: number, max = Infinity): Layout {
  const key = `${font}|${size}|${max === Infinity ? '' : Math.round(max * 4)}|${text}`
  const known = cache.get(key)
  if (known) return known
  ctx.font = fontOf(font, size)
  const wide = (s: string) => ctx.measureText(s).width
  const lines: string[] = []
  for (const para of text.split('\n')) {
    if (max === Infinity || wide(para) <= max) { lines.push(para); continue }
    let line = ''
    for (const word of para.split(/(?<=\s)/)) {
      if (wide((line + word).trimEnd()) <= max) { line += word; continue }
      if (line) lines.push(line.trimEnd())
      line = word
      while (wide(line.trimEnd()) > max && line.length > 1) {
        let n = line.length - 1
        while (n > 1 && wide(line.slice(0, n)) > max) n--
        lines.push(line.slice(0, n))
        line = line.slice(n)
      }
    }
    lines.push(line.trimEnd())
  }
  const out = { lines, w: Math.max(4, ...lines.map(wide)), h: lines.length * size * LEADING }
  if (cache.size > 4000) cache = new Map()
  cache.set(key, out)
  return out
}
const forgetful: (() => void)[] = []
/** Called when the real fonts arrive and everything has to be measured again. */
export const onForget = (fn: () => void) => { forgetful.push(fn) }
export const forgetText = () => { cache = new Map(); for (const f of forgetful) f() }

/** The width a label may use inside its shape, and the breathing room around it. */
export function labelWidth(o: Obj): number {
  const k = o.type === 'ellipse' ? 0.74 : o.type === 'diamond' ? 0.56 : 1
  return Math.max(o.size, o.w * k - (o.type === 'note' ? 28 : 18))
}

/** Size changes needed so the text fits, applied when an edit is finished. */
export function fitText(o: Obj): Partial<Obj> {
  if (o.type === 'text') {
    const l = layout(o.text, o.font, o.size, o.wrap ? o.w : Infinity)
    const w = o.wrap ? o.w : l.w
    const x = o.align === 'center' ? o.x + (o.w - w) / 2 : o.align === 'right' ? o.x + o.w - w : o.x
    return { w, h: l.h, x: o.wrap ? o.x : x }
  }
  if (o.type === 'link' || o.type === 'module' || o.type === 'table' || o.type === 'chart' || o.type === 'list' || o.type === 'doc' || !o.text) return {}
  const l = layout(o.text, o.font, o.size, labelWidth(o))
  const k = o.type === 'ellipse' ? 0.74 : o.type === 'diamond' ? 0.56 : 1
  const need = l.h / k + (o.type === 'note' ? 28 : 18)
  return need > o.h ? { h: need } : {}
}
