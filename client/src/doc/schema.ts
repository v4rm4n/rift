import { Schema, type DOMOutputSpec, type Node } from 'prosemirror-model'
import { cleanHref, placeOf } from '../../../shared/model.ts'
import { SITE } from '../lib/site.ts'
import { assetAt, cleanCrop, cleanSrc, type Block } from '../../../shared/body.ts'

/**
 * What the editor knows. The names and shapes are those of `shared/body.ts`, which decides
 * what may be kept; optional attributes are null, so untouched text stays untouched.
 */
/** How a place is called for whoever is here. Set by the app; a doc never says it itself. */
export const naming: { of: (href: string) => string } = { of: () => 'Something in Rift' }
const pct = (el: HTMLElement) => { const n = parseInt(el.dataset.width ?? '', 10); return n >= 10 && n <= 100 ? n : null }
export const schema = new Schema({
  nodes: {
    doc: { content: 'block+' },
    paragraph: { content: 'inline*', group: 'block', parseDOM: [{ tag: 'p' }], toDOM: () => ['p', 0] },
    heading: {
      attrs: { level: { default: 1 } }, content: 'inline*', group: 'block', defining: true,
      parseDOM: [1, 2, 3, 4, 5, 6].map((level) => ({ tag: `h${level}`, attrs: { level } })),
      toDOM: (n) => [`h${n.attrs.level}`, 0],
    },
    blockquote: { content: 'block+', group: 'block', defining: true, parseDOM: [{ tag: 'blockquote' }], toDOM: () => ['blockquote', 0] },
    bullet_list: { content: 'list_item+', group: 'block', parseDOM: [{ tag: 'ul' }], toDOM: () => ['ul', 0] },
    ordered_list: {
      attrs: { order: { default: null } }, content: 'list_item+', group: 'block',
      parseDOM: [{ tag: 'ol', getAttrs: (el) => { const n = parseInt(el.getAttribute('start') ?? '', 10); return { order: n >= 0 && n !== 1 ? n : null } } }],
      toDOM: (n) => (n.attrs.order === null ? ['ol', 0] : ['ol', { start: n.attrs.order, style: `--from:${n.attrs.order - 1}` }, 0]),
    },
    list_item: { content: 'paragraph block*', defining: true, parseDOM: [{ tag: 'li' }], toDOM: () => ['li', 0] },
    code_block: {
      attrs: { params: { default: null } }, content: 'text*', marks: '', group: 'block', code: true, defining: true,
      parseDOM: [{ tag: 'pre', preserveWhitespace: 'full', getAttrs: (el) => ({ params: el.dataset.params || null }) }],
      toDOM: (n) => ['pre', n.attrs.params ? { 'data-params': n.attrs.params } : {}, ['code', { spellcheck: 'false' }, 0]],
    },
    horizontal_rule: { group: 'block', parseDOM: [{ tag: 'hr' }], toDOM: () => ['hr'] },
    columns: { content: 'column{2,4}', group: 'block', isolating: true, defining: true, parseDOM: [{ tag: 'div[data-columns]' }], toDOM: () => ['div', { 'data-columns': '' }, 0] },
    column: {
      attrs: { width: { default: 50 } }, content: 'block+', isolating: true,
      parseDOM: [{ tag: 'div[data-column]', getAttrs: (el) => ({ width: pct(el) ?? 50 }) }],
      toDOM: (n) => ['div', { 'data-column': '', 'data-width': n.attrs.width, style: `flex-grow:${n.attrs.width}` }, 0],
    },
    embed: {
      attrs: { href: {}, width: { default: null } }, group: 'block', atom: true,
      parseDOM: [{ tag: 'div[data-embed]', getAttrs: (el) => { const href = cleanHref(el.dataset.embed); return href ? { href, width: pct(el) } : false } }],
      toDOM: (n) => ['div', { 'data-embed': n.attrs.href, ...(n.attrs.width && { 'data-width': n.attrs.width }) }, naming.of(n.attrs.href)],
    },
    text: { group: 'inline' },
    hard_break: { inline: true, group: 'inline', selectable: false, linebreakReplacement: true, parseDOM: [{ tag: 'br' }], toDOM: () => ['br'] },
    // A link that goes by the name of what it leads to, as far as whoever is reading may know it.
    place: {
      inline: true, group: 'inline', atom: true, attrs: { href: {} },
      parseDOM: [{ tag: 'a[data-place]', priority: 60, getAttrs: (el) => (placeOf(el.dataset.place!) ? { href: el.dataset.place } : false) }],
      toDOM: (n) => ['a', { class: 'rift', 'data-place': n.attrs.href, href: n.attrs.href }, naming.of(n.attrs.href)],
    },
    // Somebody mentioned. `at` tells one mention from another, for the notice that leads to it.
    person: {
      inline: true, group: 'inline', atom: true, attrs: { id: {}, name: {}, at: { default: null } },
      parseDOM: [{ tag: 'span[data-person]', getAttrs: (el) => ({ id: el.dataset.person, name: el.textContent!.replace(/^@/, ''), at: el.dataset.at || null }) }],
      toDOM: (n) => ['span', { class: 'mention', 'data-person': n.attrs.id, ...(n.attrs.at && { 'data-at': n.attrs.at }) }, `@${n.attrs.name}`],
    },
    media: {
      inline: true, group: 'inline', draggable: true,
      attrs: { src: {}, kind: { default: null }, alt: { default: null }, title: { default: null }, width: { default: null }, poster: { default: null }, crop: { default: null } },
      parseDOM: ['img', 'video'].map((kind) => ({ tag: `${kind}[src]`, getAttrs: (el: HTMLElement) => {
        const raw = el.getAttribute('src')!
        const src = cleanSrc(raw.startsWith(SITE) ? raw.slice(SITE.length) : raw)
        return src ? { src, kind: kind === 'video' ? 'video' : null, alt: el.getAttribute('alt'), title: el.getAttribute('title'), width: pct(el), poster: assetAt(el.getAttribute('poster')) ? el.getAttribute('poster') : null, crop: cleanCrop(el.dataset.crop)?.join() ?? null } : false
      } })),
      toDOM: ({ attrs: { src, kind, alt, title, width, poster, crop } }) => [kind === 'video' ? 'video' : 'img', { src, alt, title, ...(poster && { poster }), ...(crop && { 'data-crop': crop }), ...(width && { 'data-width': width }) }],
    },
  },
  marks: {
    link: {
      attrs: { href: {}, title: { default: null } }, inclusive: false,
      parseDOM: [{ tag: 'a[href]', getAttrs: (el) => {
        const raw = el.getAttribute('href')!
        const href = cleanHref(raw.startsWith(SITE) ? raw.slice(SITE.length) : raw)
        return href ? { href, title: el.getAttribute('title') } : false
      } }],
      toDOM: ({ attrs }): DOMOutputSpec => ['a', { href: attrs.href, title: attrs.title, class: attrs.href[0] === '/' ? 'rift' : null, rel: 'noopener noreferrer' }, 0],
    },
    em: { parseDOM: [{ tag: 'i' }, { tag: 'em' }, { style: 'font-style=italic' }], toDOM: () => ['em', 0] },
    strong: {
      parseDOM: [{ tag: 'strong' }, { tag: 'b', getAttrs: (el) => el.style.fontWeight !== 'normal' && null }, { style: 'font-weight', getAttrs: (v) => /^(bold(er)?|[5-9]\d{2,})$/.test(v) && null }],
      toDOM: () => ['strong', 0],
    },
    strike: { parseDOM: [{ tag: 's' }, { tag: 'del' }, { tag: 'strike' }, { style: 'text-decoration=line-through' }], toDOM: () => ['s', 0] },
    code: { code: true, parseDOM: [{ tag: 'code' }], toDOM: () => ['code', { spellcheck: 'false' }, 0] },
  },
})
export const nodeOf = (body: Block[]): Node => schema.nodeFromJSON({ type: 'doc', content: body.length ? body : [{ type: 'paragraph' }] })
