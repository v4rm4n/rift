import MarkdownIt from 'markdown-it'
import { MarkdownSerializer, defaultMarkdownSerializer as std, type MarkdownSerializerState } from 'prosemirror-markdown'
import { assetAt, assetSrc, cleanBody, cleanSrc, type Block, type Mark } from '../../../shared/body.ts'
import { cellsAt, cleanHref, placeOf, type Obj } from '../../../shared/model.ts'
import { naming, nodeOf } from './schema.ts'

/**
 * Markdown to a doc and back. It is CommonMark, plus ~~struck out~~ text. What Markdown has no
 * words for is written so that other programs still show something sensible:
 *
 *     ![A picture](/api/assets/…){width=60%}
 *     [Budget](/m/…/o/… "rift"){width=50%}     a Rift element shown in place, on a line of its own
 *     [Budget](/m/… "rift link")                a link that goes by the name of what it leads to
 *     [@Asha](rift:person/<id>/<at>)            somebody mentioned
 *     <!-- columns 60 40 -->  …  <!-- column -->  …  <!-- /columns -->
 *
 * The names in the first two are only for reading: they say what the thing is called for whoever
 * looks at the Markdown, and are not kept. HTML is kept as the text it is, and never becomes part of the page.
 */
const md = new MarkdownIt('commonmark', { html: false }).enable('strikethrough')
md.block.ruler.before('fence', 'columns', (s, line, _end, silent) => {
  if (s.sCount[line] - s.blkIndent > 3) return false
  const m = /^<!-- (columns(?: \d+){0,4}|column|\/columns) -->\s*$/.exec(s.src.slice(s.bMarks[line] + s.tShift[line], s.eMarks[line]))
  if (!m) return false
  if (silent) return true
  s.push('columns', '', 0).content = m[1]
  s.line = line + 1
  return true
}, { alt: ['paragraph', 'blockquote', 'list'] })

const MORE = /^\{((?:\.video|width=\d{1,3}%|poster=[\w-]{1,64}|crop=[\d.,]{7,60}| )+)\}/
const more = (text: string) => { const m = MORE.exec(text); return m && { size: m[0].length, video: m[1].includes('.video'), width: +(/width=(\d+)/.exec(m[1])?.[1] ?? 0), poster: /poster=([\w-]+)/.exec(m[1])?.[1], crop: /crop=([\d.,]+)/.exec(m[1])?.[1] } }
const isFilm = (src: string) => /\.(mp4|webm|mov|m4v|ogv)([?#].*)?$/i.test(src)

function inline(tokens: ReturnType<typeof md.parse>): Block[] {
  const out: Block[] = []
  let marks: Mark[] = []
  const say = (text: string, extra?: Mark) => { if (text) out.push({ type: 'text', text, marks: extra ? [...marks, extra] : marks }) }
  let skip = false
  for (const [i, t] of tokens.entries()) {
    if (skip) { skip = t.type !== 'link_close'; continue }
    const name = { em: 'em', strong: 'strong', s: 'strike' }[t.type.replace(/_(open|close)$/, '')]
    if (name) marks = t.nesting > 0 ? [...marks, { type: name }] : marks.filter((m) => m.type !== name)
    else if (t.type === 'link_open' && special(tokens, i)) { out.push({ ...special(tokens, i)!, marks }); skip = true }
    else if (t.type === 'link_open') marks = [...marks, { type: 'link', attrs: { href: decode(String(t.attrGet('href'))), title: String(t.attrGet('title') ?? '') } }]
    else if (t.type === 'link_close') marks = marks.filter((m) => m.type !== 'link')
    else if (t.type === 'code_inline') say(t.content, { type: 'code' })
    else if (t.type === 'softbreak') say('\n')
    else if (t.type === 'hardbreak') out.push({ type: 'hard_break' })
    else if (t.type === 'image') {
      const src = decode(String(t.attrGet('src')))
      const x = tokens[i + 1]?.type === 'text' ? more(tokens[i + 1].content) : null
      if (cleanSrc(src)) out.push({ type: 'media', attrs: { src, alt: t.content, title: String(t.attrGet('title') ?? ''), width: x?.width ?? 0, ...(x?.video || isFilm(src) ? { kind: 'video' } : {}), ...(x?.poster && { poster: assetSrc(x.poster) }), ...(x?.crop && { crop: x.crop }) } })
      // What can't be shown is still worth a link, or at least its words.
      else { const href = cleanHref(src); say(t.content || src, href ? { type: 'link', attrs: { href } } : undefined) }
    } else if (t.content) say(tokens[i - 1]?.type === 'image' ? t.content.slice(more(t.content)?.size ?? 0) : t.content)
  }
  return out
}
const decode = (s: string) => { try { return decodeURI(s) } catch { return s } }

/** Links that are more than an address and some words. */
function special(t: ReturnType<typeof md.parse>, i: number): Block | null {
  const href = decode(String(t[i].attrGet('href')))
  if (t[i].attrGet('title') === 'rift link' && placeOf(href)) return { type: 'place', attrs: { href } }
  const who = /^rift:person\/([\w-]+)(?:\/([\w-]+))?$/.exec(href)
  const name = who && t[i + 1]?.type === 'text' && t[i + 2]?.type === 'link_close' ? t[i + 1].content.replace(/^@/, '') : ''
  return name ? { type: 'person', attrs: { id: who![1], name, ...(who![2] && { at: who![2] }) } } : null
}

/** A line that is nothing but a link titled "rift" shows what it leads to. */
function embedded(t: ReturnType<typeof md.parse>): Block | null {
  const [open, close] = [t[0], t.findIndex((x) => x.type === 'link_close')]
  if (open?.type !== 'link_open' || open.attrGet('title') !== 'rift' || close < t.length - 2) return null
  const href = decode(String(open.attrGet('href')))
  const x = t[close + 1] ? more(t[close + 1].content) : null
  if (!placeOf(href) || (t[close + 1] && x?.size !== t[close + 1].content.length)) return null
  return { type: 'embed', attrs: { href, width: x?.width ?? 0 } }
}

/** `tables`: on the way to `adopt`, which needs to know a \\| inside a cell from the edge of one. */
export function parse(text: string, tables = false): Block[] {
  const root: Block = { type: 'doc', content: [] }
  const stack = [root]
  const top = () => stack.at(-1)!
  const add = (b: Block) => { top().content!.push(b); return b }
  const open = (type: string, attrs?: Block['attrs']) => stack.push(add({ type, attrs, content: [] }))
  for (const t of md.parse(tables ? text.replace(/^\s*\|.*$/gm, (l) => l.replace(/\\\|/g, '\\\\\\|')) : text, {})) {
    switch (t.type) {
      case 'inline': {
        const e = top().type === 'paragraph' ? embedded(t.children!) : null
        if (e) Object.assign(top(), e, { content: undefined })
        else top().content!.push(...inline(t.children!))
        break
      }
      case 'fence': case 'code_block': add({ type: 'code_block', attrs: { params: t.info.trim() }, content: [{ type: 'text', text: t.content.replace(/\n$/, '') }] }); break
      case 'hr': add({ type: 'horizontal_rule' }); break
      case 'heading_open': open('heading', { level: +t.tag[1] }); break
      case 'ordered_list_open': open('ordered_list', { order: Number(t.attrGet('start') ?? 1) }); break
      case 'columns': {
        const [what, ...sizes] = t.content.split(' ')
        const inside = top().type === 'column'
        if (what === 'columns' && !inside) { open('columns', { sizes: sizes.join(' ') }); open('column') }
        else if (what !== 'columns' && inside) { stack.pop(); if (what === 'column') open('column'); else stack.pop() }
        break
      }
      default:
        if (t.nesting > 0) open(t.type.slice(0, -5))
        // Columns that were never closed end with whatever they are in.
        else if (t.nesting < 0) { while (['column', 'columns'].includes(top().type)) stack.pop(); if (stack.length > 1) stack.pop() }
    }
  }
  const sized = (list: Block[]): Block[] => list.map((n) => {
    if (n.type !== 'columns') return n.content ? { ...n, content: sized(n.content) } : n
    const w = String(n.attrs?.sizes ?? '').split(' ').map(Number)
    return { ...n, attrs: undefined, content: sized(n.content!).map((c, i) => ({ ...c, attrs: { width: w[i] || Math.round(100 / n.content!.length) } })) }
  })
  return cleanBody(sized(root.content!))
}

const extra = (a: { width?: unknown; kind?: unknown; src?: unknown; poster?: unknown; crop?: unknown }) => {
  const x = [a.kind === 'video' && !isFilm(String(a.src)) && '.video', assetAt(a.poster) && `poster=${assetAt(a.poster)}`, a.crop && `crop=${a.crop}`, a.width && `width=${a.width}%`].filter(Boolean).join(' ')
  return x && `{${x}}`
}
const quoted = (s: string) => ` "${s.replace(/["\\]/g, '\\$&')}"`
const plain = (s: string) => s.replace(/[[\]\\`*_]/g, '\\$&').replace(/\s+/g, ' ')
/** For a file: what a Rift element holds is written out, and addresses lead back here. */
type Outside = { origin: string; look: (href: string) => Obj | undefined }
let outside: Outside | null = null
const full = (href: string) => (outside && href[0] === '/' ? outside.origin + href : href)

/** Whether a link can be written as just its address. */
const bare = (text: string | undefined, href: string) => !!text && /^(https?:|mailto:)/.test(href) && (text === href || cleanHref(text) === href)
/** The library keeps these to itself in its types. */
type State = MarkdownSerializerState & { inAutolink?: boolean; out: string; delim: string }

const writer = new MarkdownSerializer({
  ...std.nodes,
  text(st, n) { const s = st as State; s.text(n.text!.replace(/<(?=[a-z][\w+.-]*:|[^\s<>]+@|!-- \/?column)/gi, '\u0001'), !s.inAutolink); s.out = s.out.replaceAll('\u0001', '\\<') },
  bullet_list(s, n) { s.renderList(n, '  ', () => '- ') },
  ordered_list(s, n) {
    const from = n.attrs.order ?? 1
    const pad = ' '.repeat(String(from + n.childCount - 1).length + 2)
    s.renderList(n, pad, (i) => { const x = `${from + i}. `; return x + ' '.repeat(pad.length - x.length) })
  },
  media(s, { attrs: a }) { s.write(`![${plain(a.alt ?? '')}](${full(a.src).replace(/[()]/g, '\\$&')}${a.title ? quoted(a.title) : ''})${extra(a)}`) },
  embed(st, n) {
    const s = st as State
    const { href } = n.attrs
    const o = outside?.look(href)
    if (o?.type === 'table') s.write(pipes(o).split('\n').join(`\n${s.delim}`))
    else if (o?.type === 'list') s.write(boxes(o).split('\n').join(`\n${s.delim}`))
    else s.write(`[${plain(naming.of(href))}](${full(href)}${outside ? '' : ' "rift"'})${outside ? '' : extra(n.attrs)}`)
    s.closeBlock(n)
  },
  place(s, { attrs: { href } }) { s.write(`[${plain(naming.of(href))}](${full(href)}${outside ? '' : ' "rift link"'})`) },
  person(s, { attrs: a }) { s.write(outside ? `@${plain(a.name)}` : `[@${plain(a.name)}](rift:person/${a.id}${a.at ? `/${a.at}` : ''})`) },
  columns(s, n) {
    const w: number[] = []
    n.forEach((c) => { w.push(c.attrs.width) })
    s.write(`<!-- columns ${w.join(' ')} -->`)
    s.closeBlock(n)
    n.forEach((c, _at, i) => {
      if (i) { s.write('<!-- column -->'); s.closeBlock(n) }
      s.renderContent(c)
    })
    s.write('<!-- /columns -->')
    s.closeBlock(n)
  },
}, {
  ...std.marks,
  strike: { open: '~~', close: '~~', mixable: true, expelEnclosingWhitespace: true },
  link: {
    open: (st, m, parent, i) => { const s = st as State; s.inAutolink = !m.attrs.title && bare(parent.child(i).text, m.attrs.href) && (i === parent.childCount - 1 || !m.isInSet(parent.child(i + 1).marks)); return s.inAutolink ? '<' : '[' },
    close: (st, m) => { const s = st as State; const { inAutolink } = s; s.inAutolink = undefined; return inAutolink ? '>' : `](${full(m.attrs.href).replace(/[()"]/g, '\\$&')}${m.attrs.title ? quoted(m.attrs.title) : ''})` },
    mixable: true,
  },
}, { hardBreakNodeName: 'hard_break', strict: false })

export function write(body: Block[], to: Outside | null = null): string {
  outside = to
  try { return writer.serialize(nodeOf(body), { tightLists: true }).replace(/\n*$/, '\n') } finally { outside = null }
}

// ── Tables and checklists ────────────────────────────────────────────────────

const lines = (o: Obj, kind: 'r' | 'c') => Object.keys(o).filter((k) => k.startsWith(`${kind}:`)).map((k) => ({ id: k.slice(2), at: (o as any)[k][0] as string })).sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : a.id < b.id ? -1 : 1))
function pipes(o: Obj): string {
  const cols = lines(o, 'c')
  const rows = lines(o, 'r').map((r) => `| ${cols.map((c) => (o[`x:${r.id}:${c.id}`] ?? '').replace(/\|/g, '\\|').replace(/\s*\n\s*/g, ' ')).join(' | ')} |`)
  return [rows[0], `|${cols.map(() => ' --- |').join('')}`, ...rows.slice(1)].join('\n')
}
const boxes = (o: Obj) => lines(o, 'r').map((r) => { const c = cellsAt(o, r.id)!; return `- [${c.done ? 'x' : ' '}] ${c.text.replace(/\s*\n\s*/g, ' ')}` }).join('\n')

/** A table or a checklist written in Markdown, on its way to becoming a Rift one. */
export type Found = { type: 'table'; cells: string[][] } | { type: 'list'; items: { text: string; done: boolean }[] }
const words = (n: Block): string => (n.text ?? (n.type === 'hard_break' ? '\n' : (n.content ?? []).map(words).join('')))
const cut = (line: string) => line.trim().replace(/^\||(?<!\\)\|$/g, '').split(/(?<!\\)\|/).map((c) => c.trim().replace(/\\\|/g, '|'))
function found(n: Block): Found | null {
  if (n.type === 'paragraph') {
    const l = words(n).split('\n')
    if (l.length < 2 || !l[0].includes('|') || !/^\s*\|?(\s*:?-+:?\s*\|)+\s*(:?-+:?\s*)?$/.test(l[1])) return null
    const head = cut(l[0])
    return cut(l[1]).length === head.length ? { type: 'table', cells: [head, ...l.slice(2).map((r) => { const c = cut(r); return head.map((_, i) => c[i] ?? '') })] } : null
  }
  if (n.type !== 'bullet_list') return null
  const items = n.content!.map((i) => (i.content!.length === 1 ? /^\[([ xX])\]\s+(.*)$/s.exec(words(i.content![0])) : null))
  return items.every((m) => !!m) ? { type: 'list', items: items.map((m) => ({ done: m![1] !== ' ', text: m![2] })) } : null
}
export const holdsElements = (body: Block[]): boolean => body.some((n) => !!found(n) || (!!n.content && n.type !== 'paragraph' && holdsElements(n.content)))
/** Turn tables and checklists in a doc into Rift elements. `make` puts one on the canvas and gives its address. */
export const adopt = (body: Block[], make: (f: Found) => string): Block[] => body.map((n) => {
  const f = found(n)
  if (f) return { type: 'embed', attrs: { href: make(f) } }
  return n.content && n.type !== 'paragraph' ? { ...n, content: adopt(n.content, make) } : n
})
