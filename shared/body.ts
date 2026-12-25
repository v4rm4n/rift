import { cleanHref, hrefTo, placeOf, relink } from './model.ts'

/**
 * What is written in a Riftdoc, as plain data. While a doc is live its text sits in a
 * Y.XmlFragment (see `live.ts`), so several people can write at once; everywhere else (saved
 * versions, copies, files, the miniature on the canvas) it is this tree.
 *
 * Blocks: paragraph, heading, blockquote, bullet_list, ordered_list, list_item, code_block,
 * horizontal_rule, columns, column and embed. In a line: text, hard_break, media, place (a link
 * that goes by the name of what it leads to) and person (somebody mentioned).
 *
 * What an embed or a place leads to is never named in here: a doc may be read by people who
 * can't open it. The app looks the name up for whoever is reading.
 */
export type Mark = { type: string; attrs?: Attrs }
export type Attrs = Record<string, string | number | boolean>
export type Block = { type: string; attrs?: Attrs; content?: Block[]; text?: string; marks?: Mark[] }

const MOST = { nodes: 30_000, chars: 1_000_000, deep: 14 }
/** How wide pictures, columns and Rift elements may be, in percent. */
export const WIDTHS = [10, 100] as const
const pct = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? Math.round(Math.min(WIDTHS[1], Math.max(WIDTHS[0], v))) : 0)
const KEY = /^[\w-]{1,64}$/
const words = (v: unknown, most: number) => (typeof v === 'string' ? v.slice(0, most) : '')

const ASSET = /^\/api\/assets\/([\w-]{1,64})$/
/** The upload an address stands for, if it is one. */
export const assetAt = (src: unknown): string | null => (typeof src === 'string' ? ASSET.exec(src)?.[1] ?? null : null)
/** What shows of a picture: [x, y, w, h] in parts of the whole. Null for all of it. In a doc it is written as text, with commas. */
export type Crop = [number, number, number, number]
export function cleanCrop(v: unknown): Crop | null {
  if (typeof v === 'string' && v.length < 80) v = v.split(',').map(Number)
  if (!Array.isArray(v) || v.length !== 4 || !v.every((n) => typeof n === 'number' && Number.isFinite(n))) return null
  const [w, h] = [Math.min(1, Math.max(0.005, v[2])), Math.min(1, Math.max(0.005, v[3]))]
  const c = [Math.min(1 - w, Math.max(0, v[0])), Math.min(1 - h, Math.max(0, v[1])), w, h].map((n) => Math.round(n * 1e5) / 1e5) as Crop
  return c[2] > 0.999 && c[3] > 0.999 ? null : c
}
export const assetSrc = (id: string) => `/api/assets/${id}`
/** Where a picture may come from: an upload, or the web. */
export function cleanSrc(v: unknown): string | null {
  if (assetAt(v)) return v as string
  const u = typeof v === 'string' && v.length <= 2000 ? URL.parse(v) : null
  return u && /^https?:$/.test(u.protocol) ? u.href : null
}

const MARKS: Record<string, (a: any) => Mark | null> = {
  strong: () => ({ type: 'strong' }), em: () => ({ type: 'em' }), code: () => ({ type: 'code' }), strike: () => ({ type: 'strike' }),
  link: (a) => { const href = cleanHref(a?.href); return href ? { type: 'link', attrs: { href, ...(a.title ? { title: words(a.title, 300) } : {}) } } : null },
}

/** Untrusted data as a doc that every part of Rift can count on: known pieces, each where it may be. */
export function cleanBody(raw: unknown): Block[] {
  const left = { nodes: MOST.nodes, chars: MOST.chars }
  const list = (v: any): any[] => (Array.isArray(v?.content) ? v.content : [])
  const line = (raw: any[], plain = false): Block[] => raw.flatMap((n): Block[] => {
    if (!n || typeof n !== 'object' || left.nodes-- <= 0) return []
    if (n.type === 'text') {
      const text = words(n.text, left.chars)
      left.chars -= text.length
      if (!text) return []
      const marks = plain || !Array.isArray(n.marks) ? [] : n.marks.slice(0, 8).flatMap((m: any) => MARKS[m?.type]?.(m.attrs) ?? [])
      return [marks.length ? { type: 'text', text, marks } : { type: 'text', text }]
    }
    if (plain) return []
    if (n.type === 'hard_break') return [{ type: 'hard_break' }]
    if (n.type === 'place') return typeof n.attrs?.href === 'string' && placeOf(n.attrs.href) ? [{ type: 'place', attrs: { href: n.attrs.href } }] : []
    if (n.type === 'person') {
      const [id, name, at] = [words(n.attrs?.id, 65), words(n.attrs?.name, 80).replace(/\s+/g, ' ').trim(), words(n.attrs?.at, 17)]
      return KEY.test(id) && name ? [{ type: 'person', attrs: { id, name, ...(KEY.test(at) && at.length < 17 && { at }) } }] : []
    }
    const src = n.type === 'media' && cleanSrc(n.attrs?.src)
    if (!src) return []
    const crop = cleanCrop(n.attrs.crop)
    const [alt, title, width] = [words(n.attrs.alt, 500), words(n.attrs.title, 500), pct(n.attrs.width)]
    return [{ type: 'media', attrs: { src, ...(n.attrs.kind === 'video' ? { kind: 'video', ...(assetAt(n.attrs.poster) && { poster: n.attrs.poster }) } : {}), ...(crop && n.attrs.kind !== 'video' && { crop: crop.join() }), ...(alt && { alt }), ...(title && { title }), ...(width && { width }) } }]
  })
  const with_ = (type: string, content: Block[], attrs?: Attrs): Block => ({ type, ...(attrs && { attrs }), ...(content.length && { content }) })
  const blocks = (raw: any[], deep: number, inColumn = false): Block[] => raw.flatMap((n): Block[] => {
    if (!n || typeof n !== 'object' || left.nodes-- <= 0 || deep > MOST.deep) return []
    const inside = () => { const b = blocks(list(n), deep + 1, inColumn); return b.length ? b : [{ type: 'paragraph' }] }
    switch (n.type) {
      case 'paragraph': return [with_('paragraph', line(list(n)))]
      case 'heading': return [with_('heading', line(list(n)), { level: [1, 2, 3, 4, 5, 6].includes(n.attrs?.level) ? n.attrs.level : 1 })]
      case 'code_block': return [with_('code_block', line(list(n), true), n.attrs?.params ? { params: words(n.attrs.params, 80) } : undefined)]
      case 'horizontal_rule': return [{ type: 'horizontal_rule' }]
      case 'blockquote': return [with_('blockquote', inside())]
      case 'bullet_list':
      case 'ordered_list': {
        const items = list(n).filter((i) => i?.type === 'list_item').map((i) => {
          const b = blocks(list(i), deep + 2, inColumn)
          return with_('list_item', b[0]?.type === 'paragraph' ? b : [{ type: 'paragraph' }, ...b])
        })
        const order = Number.isSafeInteger(n.attrs?.order) && n.attrs.order >= 0 && n.attrs.order < 1e9 ? n.attrs.order : 1
        return items.length ? [with_(n.type, items, n.type === 'ordered_list' && order !== 1 ? { order } : undefined)] : []
      }
      case 'columns': {
        const cols = list(n).filter((c) => c?.type === 'column').slice(0, 4)
        if (inColumn || cols.length < 2) return cols.flatMap((c) => blocks(list(c), deep + 1, inColumn))
        return [with_('columns', cols.map((c) => { const b = blocks(list(c), deep + 1, true); return with_('column', b.length ? b : [{ type: 'paragraph' }], { width: pct(c.attrs?.width) || Math.round(100 / cols.length) }) }))]
      }
      case 'embed': {
        const href = cleanHref(n.attrs?.href)
        if (!href) return []
        const width = pct(n.attrs.width)
        return [{ type: 'embed', attrs: { href, ...(width && width < 100 && { width }) } }]
      }
      default: return []
    }
  })
  return blocks(Array.isArray(raw) ? raw : [], 0)
}

/** Every piece of a doc, outside in. */
export function* walk(body: Block[] | null | undefined): Generator<Block> {
  for (const n of body ?? []) { yield n; if (n.content) yield* walk(n.content) }
}
/** The same doc with every piece run through `fn`; returning null leaves a piece out. */
export const mapBody = (body: Block[], fn: (n: Block) => Block | null): Block[] => body.flatMap((n) => {
  const m = fn(n)
  return m ? [m.content ? { ...m, content: mapBody(m.content, fn) } : m] : []
})
/** Uploads shown in a doc. */
export const assetsIn = (body: Block[] | null | undefined): string[] => [...walk(body)].flatMap((n) => (n.type === 'media' ? [n.attrs?.src, n.attrs?.poster].flatMap((a) => assetAt(a) ?? []) : []))
/** The same doc with every address in it, of links and of Rift elements, run through `fn`. */
export const rehref = (body: Block[], fn: (href: string) => string): Block[] => mapBody(body, (n) => {
  if (n.type === 'embed' || n.type === 'place') return { ...n, attrs: { ...n.attrs, href: fn(n.attrs!.href as string) } }
  return n.marks?.some((m) => m.type === 'link') ? { ...n, marks: n.marks.map((m) => (m.type === 'link' ? { ...m, attrs: { ...m.attrs, href: fn(m.attrs!.href as string) } } : m)) } : n
})
/** Rift addresses in a doc that point at modules which got new ids, as in a copy. */
export const relinkBody = (body: Block[], names: Map<string, string>) => (names.size ? rehref(body, (h) => relink(h, names)!) : body)
/** Rift addresses that point at objects which were copied or moved together with the doc. */
export const followObjects = (body: Block[], from: string | null, to: string | null, ids: Map<string, string>) => rehref(body, (h) => {
  const p = placeOf(h)
  return p?.object && p.module === from && ids.has(p.object) ? hrefTo({ module: to, object: ids.get(p.object)! }) : h
})
/**
 * Docs from beta 16 had the names of things written into them. Links that say no more than the
 * name of what they lead to become places; words somebody chose for a link are theirs, and stay.
 */
export const unnamed = (body: Block[], called: (href: string) => string[]): Block[] => mapBody(body, (n) => {
  if (n.type === 'embed') { const { title: _, ...attrs } = n.attrs!; return { ...n, attrs } }
  const href = n.type === 'text' ? n.marks?.find((m) => m.type === 'link')?.attrs?.href : undefined
  return typeof href === 'string' && placeOf(href) && called(href).some((c) => c.trim() === n.text!.trim()) ? { type: 'place', attrs: { href } } : n
})
/** The words alone, for finding and for a line of preview. `called` names places, where someone is there to read them. */
export function wordsOf(body: Block[] | null | undefined, most = 400, called: (href: string) => string = () => ''): string {
  let out = ''
  const go = (list: Block[]) => {
    for (const n of list) {
      if (out.length > most) return
      if (n.text) out += n.text
      else if (n.type === 'hard_break') out += ' '
      else if (n.type === 'person') out += `@${n.attrs!.name}`
      else if (n.type === 'place') out += called(n.attrs!.href as string)
      else if (n.content) { go(n.content); if (!out.endsWith(' ')) out += ' ' }
    }
  }
  go(body ?? [])
  return out.replace(/\s+/g, ' ').trim().slice(0, most)
}
