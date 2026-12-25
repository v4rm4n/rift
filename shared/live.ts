import * as Y from 'yjs'
import { slim, type Obj } from './model.ts'
import type { Attrs, Block, Mark } from './body.ts'

/**
 * Objects as they are kept in a live document: every field on its own, and the text of a
 * Riftdoc as a Y.XmlFragment under `body`. The names in there are those of the editor
 * (y-prosemirror), so it can bind to the same text without either side translating.
 */

const isText = (n: Block) => n.type === 'text'
function toLive(n: Block): Y.XmlElement {
  const el = new Y.XmlElement(n.type)
  for (const [k, v] of Object.entries(n.attrs ?? {})) el.setAttribute(k, v as string)
  if (n.content?.length) el.insert(0, many(n.content))
  return el
}
/** Text that belongs together is one Y.XmlText, with marks as its formatting. */
function many(list: Block[]): (Y.XmlElement | Y.XmlText)[] {
  const out: (Y.XmlElement | Y.XmlText)[] = []
  for (let i = 0; i < list.length;) {
    if (!isText(list[i])) { out.push(toLive(list[i++])); continue }
    const delta = []
    for (; i < list.length && isText(list[i]); i++) delta.push({ insert: list[i].text, attributes: Object.fromEntries((list[i].marks ?? []).map((m) => [m.type, m.attrs ?? {}])) })
    const t = new Y.XmlText()
    t.applyDelta(delta)
    out.push(t)
  }
  return out
}
function fromLive(n: unknown): Block[] {
  if (n instanceof Y.XmlText) {
    return n.toDelta().flatMap((d: { insert: unknown; attributes?: Record<string, Attrs> }): Block[] => {
      if (typeof d.insert !== 'string' || !d.insert) return []
      const marks = Object.entries(d.attributes ?? {}).filter(([k]) => k !== 'ychange').map(([type, attrs]): Mark => (attrs && Object.keys(attrs).length ? { type, attrs } : { type }))
      return [{ type: 'text', text: d.insert, ...(marks.length && { marks }) }]
    })
  }
  if (!(n instanceof Y.XmlElement)) return []
  const attrs = n.getAttributes() as Attrs
  const content = n.toArray().flatMap(fromLive)
  return [{ type: n.nodeName, ...(Object.keys(attrs).length && { attrs }), ...(content.length && { content }) }]
}
export const bodyOf = (f: Y.XmlFragment): Block[] => f.toArray().flatMap(fromLive)
export function fragmentOf(body: Block[] | null | undefined): Y.XmlFragment {
  const f = new Y.XmlFragment()
  if (body?.length) f.insert(0, many(body))
  return f
}

/** An object as a live document keeps it. */
export const toY = (o: Obj) => new Y.Map<unknown>(Object.entries(slim(o)).map(([k, v]) => [k, k === 'body' ? fragmentOf(o.body) : v]))
/** The way back. What comes out still has to go through `clean`. */
export function fromY(m: Y.Map<unknown>, id: string): Record<string, unknown> {
  const out: Record<string, unknown> = {}
  for (const [k, v] of m) out[k] = v instanceof Y.XmlFragment ? bodyOf(v) : v instanceof Y.AbstractType ? v.toJSON() : v
  out.id = id
  return out
}
