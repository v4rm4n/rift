import { baseKeymap, chainCommands, createParagraphNear, exitCode, liftEmptyBlock, newlineInCode, setBlockType, splitBlock, toggleMark, wrapIn } from 'prosemirror-commands'
import { dropCursor } from 'prosemirror-dropcursor'
import { gapCursor } from 'prosemirror-gapcursor'
import { InputRule, inputRules, textblockTypeInputRule, wrappingInputRule } from 'prosemirror-inputrules'
import { keymap } from 'prosemirror-keymap'
import { Fragment, Slice, type MarkType, type Node, type ResolvedPos } from 'prosemirror-model'
import { liftListItem, sinkListItem, splitListItem, wrapInList } from 'prosemirror-schema-list'
import { EditorState, NodeSelection, Plugin, PluginKey, Selection, TextSelection, type Command, type Transaction } from 'prosemirror-state'
import { Decoration, DecorationSet, EditorView, type NodeViewConstructor } from 'prosemirror-view'
import { absolutePositionToRelativePosition, redoCommand, relativePositionToAbsolutePosition, undoCommand, ySyncPlugin, ySyncPluginKey, yUndoPlugin } from 'y-prosemirror'
import * as Y from 'yjs'
import { cleanHref, placeOf } from '../../../shared/model.ts'
import type { Block } from '../../../shared/body.ts'
import type { Scene } from '../engine/scene.ts'
import { readLink } from '../lib/links.ts'
import { naming, nodeOf, schema } from './schema.ts'
import { holdsElements, parse, write } from './markdown.ts'

/** The rich editor without its menus: what keys, typing, pasting and dragging do. */
const { nodes: N, marks: M } = schema

export type Hooks = {
  /** A key for whatever menu is open. True when the menu took it. */
  key: (e: KeyboardEvent) => boolean
  changed: (view: EditorView) => void
  /** Links to places that this person just put in. */
  led: (hrefs: string[]) => void
  upload: (files: File[], view: EditorView, pos: number) => void
  /** Tables and checklists in pasted Markdown become Rift ones. */
  adopt: (body: Block[]) => Block[]
  checklist: (view: EditorView) => void
  link: (view: EditorView) => void
  follow: (href: string) => void
}

// ── What typing does ─────────────────────────────────────────────────────────

/** Wrap what was just typed in a mark, leaving out the signs around it. */
const marking = (re: RegExp, type: MarkType) => new InputRule(re, (state, m, start, end) => {
  const text = m.at(-1)!
  const from = end - m[0].length + (m[0].length - m[0].trimStart().length) + (m.length > 2 ? m[1].length : 0)
  if (state.doc.resolve(start).parent.type.spec.code || state.doc.rangeHasMark(start, end, M.code)) return null
  const inner = state.schema.text(text, type.create().addToSet(state.doc.resolve(from + 1).marks()))
  return state.tr.replaceWith(Math.max(from, start), end, inner).removeStoredMark(type)
})
const rules = (h: Hooks, view: () => EditorView) => inputRules({ rules: [
  textblockTypeInputRule(/^(#{1,6})\s$/, N.heading, (m) => ({ level: m[1].length })),
  wrappingInputRule(/^\s*>\s$/, N.blockquote),
  wrappingInputRule(/^\s*([-+*])\s$/, N.bullet_list),
  wrappingInputRule(/^(\d+)[.)]\s$/, N.ordered_list, (m) => ({ order: +m[1] === 1 ? null : +m[1] }), (m, n) => n.childCount + (n.attrs.order ?? 1) === +m[1]),
  textblockTypeInputRule(/^```([\w+-]*)\s$/, N.code_block, (m) => ({ params: m[1] || null })),
  new InputRule(/^(?:---|\*\*\*|___)$/, (state, _m, start, end) => {
    const $at = state.doc.resolve(start)
    if ($at.parent.type !== N.paragraph) return null
    const tr = state.tr.delete(start, end).replaceRangeWith(start - 1, start + 1, N.horizontal_rule.create())
    const at = tr.mapping.map(end)
    if (!tr.doc.resolve(at).nodeAfter) tr.insert(at, N.paragraph.create())
    return tr.setSelection(Selection.near(tr.doc.resolve(at), 1))
  }),
  new InputRule(/^\[\s?\]\s$/, (state, _m, start, end) => { setTimeout(() => h.checklist(view())); return state.tr.delete(start, end) }),
  marking(/(^|[^*])\*\*([^*\s](?:[^*]*[^*\s])?)\*\*$/, M.strong),
  marking(/(^|[^*])\*([^*\s](?:[^*]*[^*\s])?)\*$/, M.em),
  marking(/(^|[^\w_])_([^_\s](?:[^_]*[^_\s])?)_$/, M.em),
  marking(/(^|[^~])~~([^~\s](?:[^~]*[^~\s])?)~~$/, M.strike),
  marking(/(^|[^`])`([^`]+)`$/, M.code),
  // An address becomes a link once it is finished with a space.
  new InputRule(/(?:^|\s)(https?:\/\/\S+[^\s.,;:!?)])\s$/, (state, m, start, end) => {
    const href = readLink(m[1], true)
    if (!href || state.doc.resolve(start).parent.type.spec.code) return null
    const from = end + 1 - m[0].length + m[0].indexOf(m[1])
    return state.doc.rangeHasMark(from, end, M.link) ? null : state.tr.addMark(from, end, M.link.create({ href })).insertText(' ', end)
  }),
] })

// ── Keys ─────────────────────────────────────────────────────────────────────

/** The block a position is in: right inside the doc, a column, a quote or a list. */
export function blockAt($p: ResolvedPos): { pos: number; node: Node; depth: number } | null {
  for (let d = $p.depth; d > 0; d--) {
    const [node, parent] = [$p.node(d), $p.node(d - 1)]
    if (parent.type === N.doc || parent.type === N.column || node.type === N.list_item) return { pos: $p.before(d), node, depth: d }
  }
  return null
}
/** Move a block past its neighbour. */
export const shift = (by: -1 | 1): Command => (state, dispatch) => {
  const { selection: s } = state
  const b = s instanceof NodeSelection && !s.node.isInline ? { pos: s.from, node: s.node } : blockAt(s.$from)
  if (!b) return false
  const $b = state.doc.resolve(b.pos)
  const i = $b.index()
  const other = $b.parent.maybeChild(i + by)
  if (!other) return false
  if (dispatch) {
    const to = by < 0 ? b.pos - other.nodeSize : b.pos + other.nodeSize
    const tr = state.tr.delete(b.pos, b.pos + b.node.nodeSize).insert(to, b.node)
    tr.setSelection(s instanceof NodeSelection ? NodeSelection.create(tr.doc, to) : TextSelection.create(tr.doc, to + s.anchor - b.pos, to + s.head - b.pos))
    dispatch(tr.scrollIntoView())
  }
  return true
}
const backToText: Command = (state, dispatch) => {
  const { $cursor } = state.selection as TextSelection
  if (!$cursor || $cursor.parentOffset || ![N.heading, N.code_block].includes($cursor.parent.type)) return false
  return setBlockType(N.paragraph)(state, dispatch)
}
const hardBreak: Command = chainCommands(newlineInCode, (state, dispatch) => { dispatch?.(state.tr.replaceSelectionWith(N.hard_break.create()).scrollIntoView()); return true })
/** Two spaces, or whatever the line starts with, in code. */
const codeTab: Command = (state, dispatch) => { if (!state.selection.$head.parent.type.spec.code) return false; dispatch?.(state.tr.insertText('  ')); return true }
/** Tab stays in the text; leaving it is what Escape is for. */
const stay: Command = () => true
export const turnInto = (type: 'text' | 'h1' | 'h2' | 'h3' | 'code' | 'quote' | 'bullets' | 'numbers'): Command => (state, dispatch) => {
  if (type === 'quote') return wrapIn(N.blockquote)(state, dispatch)
  if (type === 'bullets' || type === 'numbers') return wrapInList(type === 'bullets' ? N.bullet_list : N.ordered_list)(state, dispatch)
  if (type === 'code') return setBlockType(N.code_block)(state, dispatch)
  return type === 'text' ? setBlockType(N.paragraph)(state, dispatch) : setBlockType(N.heading, { level: +type[1] })(state, dispatch)
}
// Escape is the way out of the text, one step at a time.
const { Escape: _out, ...plainKeys } = baseKeymap
const keys = (h: Hooks) => keymap({
  'Mod-z': undoCommand, 'Mod-y': redoCommand, 'Shift-Mod-z': redoCommand,
  'Mod-b': toggleMark(M.strong), 'Mod-i': toggleMark(M.em), 'Mod-e': toggleMark(M.code), 'Shift-Mod-x': toggleMark(M.strike),
  'Mod-k': (state, _d, view) => { if (state.selection.empty || !view) return false; h.link(view); return true },
  'Mod-Alt-0': turnInto('text'), 'Mod-Alt-1': turnInto('h1'), 'Mod-Alt-2': turnInto('h2'), 'Mod-Alt-3': turnInto('h3'),
  'Shift-Mod-7': turnInto('numbers'), 'Shift-Mod-8': turnInto('bullets'),
  'Alt-Shift-ArrowUp': shift(-1), 'Alt-Shift-ArrowDown': shift(1),
  Enter: chainCommands(splitListItem(N.list_item), liftListItem(N.list_item)),
  Tab: chainCommands(sinkListItem(N.list_item), codeTab, stay), 'Shift-Tab': chainCommands(liftListItem(N.list_item), stay),
  Backspace: backToText,
  'Shift-Enter': hardBreak, 'Mod-Enter': chainCommands(exitCode, createParagraphNear, liftEmptyBlock, splitBlock),
})

// ── Carets of others ─────────────────────────────────────────────────────────

const carets = new PluginKey<DecorationSet>('carets')
function others(state: EditorState, s: Scene, doc: string): DecorationSet {
  const y = ySyncPluginKey.getState(state)
  const list = s.carets(doc).flatMap(({ client, user, anchor, head }) => {
    if (!y?.binding || !anchor || !head) return []
    const at = (p: unknown) => { try { return relativePositionToAbsolutePosition(y.doc, y.type, Y.createRelativePositionFromJSON(p as object), y.binding.mapping) } catch { return null } }
    const [a, h] = [at(anchor), at(head)]
    if (a === null || h === null) return []
    const most = Math.max(0, state.doc.content.size - 1)
    const [from, to, tip] = [Math.min(a, h, most), Math.min(Math.max(a, h), most), Math.min(h, most)]
    const name = () => {
      const el = Object.assign(document.createElement('span'), { className: 'caret' })
      el.style.setProperty('--who', user.color)
      el.append('\u2060', Object.assign(document.createElement('b'), { textContent: user.name }), '\u2060')
      return el
    }
    return [Decoration.widget(tip, name, { key: `${client}`, side: 10 }), ...(from < to ? [Decoration.inline(from, to, { style: `background: color-mix(in srgb, ${/^#[0-9a-f]{6}$/i.test(user.color) ? user.color : 'gray'} 26%, transparent)` })] : [])]
  })
  return DecorationSet.create(state.doc, list)
}
const company = (s: Scene, doc: string) => new Plugin<DecorationSet>({
  key: carets,
  state: {
    init: () => DecorationSet.empty,
    apply: (tr, was, _old, now) => (tr.getMeta(carets) || tr.getMeta(ySyncPluginKey) ? others(now, s, doc) : was.map(tr.mapping, tr.doc)),
  },
  props: { decorations: (state) => carets.getState(state) },
  view(view) {
    let last = ''
    const look = () => { const now = JSON.stringify(s.carets(doc)); if (now !== last && !view.isDestroyed) { last = now; view.dispatch(view.state.tr.setMeta(carets, true)) } }
    const off = s.on(look)
    const tell = () => {
      const y = ySyncPluginKey.getState(view.state)
      if (!y?.binding || !view.editable) return s.writing({ doc, anchor: null, head: null })
      const at = (p: number) => (view.hasFocus() ? Y.relativePositionToJSON(absolutePositionToRelativePosition(p, y.type, y.binding.mapping)) : null)
      s.writing({ doc, anchor: at(view.state.selection.anchor), head: at(view.state.selection.head) })
    }
    view.dom.addEventListener('focus', tell)
    view.dom.addEventListener('blur', tell)
    setTimeout(() => { if (!view.isDestroyed) { look(); tell() } })
    return { update: (_v, was) => { if (!was.selection.eq(view.state.selection) || was.doc !== view.state.doc) tell() }, destroy: () => { off(); s.writing(null) } }
  },
})

// ── Things to see while writing ──────────────────────────────────────────────

const hints = new Plugin({ props: { decorations(state) {
  const { $from, empty } = state.selection
  const [only] = [state.doc.childCount === 1 && state.doc.firstChild!.type === N.paragraph && !state.doc.firstChild!.content.size]
  if (only) return DecorationSet.create(state.doc, [Decoration.node(0, state.doc.firstChild!.nodeSize, { class: 'hinted', 'data-hint': 'Write, or type / for tables, columns, pictures and more' })])
  const bare: Decoration[] = []
  state.doc.forEach((n, at) => { if (n.type === N.columns) n.forEach((c, off) => { if (c.childCount === 1 && c.firstChild!.type === N.paragraph && !c.firstChild!.content.size) bare.push(Decoration.node(at + off + 2, at + off + 4, { class: 'hinted', 'data-hint': 'Column' })) }) })
  if (!empty || $from.parent.content.size || !$from.depth) return DecorationSet.create(state.doc, bare)
  const hint = $from.parent.type === N.heading ? `Heading ${$from.parent.attrs.level}` : $from.parent.type === N.paragraph && $from.depth === 1 ? 'Type / for more' : ''
  return DecorationSet.create(state.doc, hint ? [...bare, Decoration.node($from.before(), $from.after(), { class: 'hinted', 'data-hint': hint })] : bare)
} } })

// ── Columns by dropping beside ───────────────────────────────────────────────

/** Where a dropped block would start a column: at the edge of another one. */
export function edgeAt(view: EditorView, e: { clientX: number; clientY: number }): { pos: number; left: boolean; box: DOMRect } | null {
  const at = view.posAtCoords({ left: e.clientX, top: e.clientY })
  if (!at || view.dom.clientWidth < 380) return null
  const $p = view.state.doc.resolve(at.inside >= 0 ? at.inside : at.pos)
  const pos = $p.depth ? $p.before(1) : $p.nodeAfter ? $p.pos : -1
  const el = pos >= 0 ? view.nodeDOM(pos) : null
  if (!(el instanceof HTMLElement)) return null
  const box = el.getBoundingClientRect()
  if (e.clientY < box.top - 2 || e.clientY > box.bottom + 2) return null
  const near = Math.min(70, box.width * 0.13)
  // The margin on the left is where blocks are carried up and down, so that side begins at the text.
  const left = e.clientX > box.left + 3 && e.clientX < box.left + near * 0.35
  if (!left && e.clientX < box.right - near) return null
  const node = view.state.doc.nodeAt(pos)!
  return node.type === N.columns && node.childCount >= 4 ? null : { pos, left, box }
}
function beside(view: EditorView, e: DragEvent, slice: Slice, moved: boolean): boolean {
  const at = edgeAt(view, e)
  if (!at || !slice.content.size) return false
  const { state } = view
  const { from, to } = state.selection
  // On itself, or something that holds columns already: leave that to the ordinary way.
  if (moved && from <= at.pos && to >= at.pos + state.doc.nodeAt(at.pos)!.nodeSize) return false
  let inner: Fragment = slice.content
  if (inner.firstChild!.isInline) inner = Fragment.from(N.paragraph.create(null, inner))
  else if (inner.firstChild!.type === N.list_item) inner = Fragment.from(N.bullet_list.create(null, inner))
  if (inner.content.some((n) => n.type === N.columns || n.type === N.column || !N.column.contentMatch.matchType(n.type))) return false
  const tr = state.tr
  if (moved) tr.deleteSelection()
  const pos = tr.mapping.map(at.pos)
  const target = tr.doc.nodeAt(pos)
  if (!target) return false
  const cols = target.type === N.columns ? target.content.content : [N.column.create({ width: 50 }, target)]
  const width = Math.max(10, Math.round(100 / (cols.length + 1)))
  const all = cols.map((c) => c.type.create({ width: Math.max(10, Math.round((c.attrs.width * (100 - width)) / 100 * (cols.length === 1 ? 2 : 1))) }, c.content))
  const made = N.column.create({ width }, inner)
  const now = N.columns.create(null, at.left ? [made, ...all] : [...all, made])
  tr.replaceWith(pos, pos + target.nodeSize, now)
  view.dispatch(tr.setMeta('uiEvent', 'drop'))
  return true
}
/** Columns that were emptied go away, and one alone is just text again. */
function tidy(tr: Transaction): Transaction {
  const found: { pos: number; node: Node }[] = []
  tr.doc.forEach((node, pos) => { if (node.type === N.columns) found.push({ pos, node }) })
  for (const { pos, node } of found.reverse()) {
    const full = node.content.content.filter((c) => c.childCount > 1 || c.firstChild!.type !== N.paragraph || c.firstChild!.content.size)
    if (full.length === node.childCount) continue
    if (full.length > 1) tr.replaceWith(pos, pos + node.nodeSize, node.type.create(null, full))
    else if (full.length === 1) tr.replaceWith(pos, pos + node.nodeSize, full[0].content)
  }
  return tr
}
const tidied = new Plugin({ appendTransaction: (trs, _was, state) => { if (!trs.some((t) => t.getMeta('uiEvent') === 'drop' || t.getMeta('tidy'))) return null; const tr = tidy(state.tr); return tr.docChanged ? tr : null } })

// ── Carrying blocks by their handle ──────────────────────────────────────────

type Gap = { pos: number; y: number; left: number; width: number }
/** The gap between two blocks that is nearest to the mouse. Items of a list also go between those of others. */
function gapAt(view: EditorView, e: { clientX: number; clientY: number }, what: Node): Gap | null {
  let [parent, start]: [Node, number] = [view.state.doc, 0]
  for (;;) {
    let gap = null as Gap | null
    let into = null as [Node, number] | null
    let [far, pos] = [Infinity, start]
    parent.forEach((node, at) => {
      const el = view.nodeDOM(start + at)
      if (!(el instanceof HTMLElement)) return
      const box = el.getBoundingClientRect()
      const below = e.clientY > (box.top + box.bottom) / 2
      const away = Math.max(box.top - e.clientY, e.clientY - box.bottom, 0) + (parent.type === N.columns ? Math.max(box.left - e.clientX, e.clientX - box.right, 0) * 1000 : 0)
      if (away >= far) return
      far = away
      pos = start + at
      gap = { pos: below ? pos + node.nodeSize : pos, y: below ? box.bottom + 3 : box.top - 4, left: box.left, width: box.width }
      const lists = node.type === N.bullet_list || node.type === N.ordered_list
      const deeper = (node.type === N.columns && what.type !== N.columns) || parent.type === N.columns || (what.type === N.list_item && (lists || (node.type === N.list_item && node.childCount > 1 && e.clientY > ((el.children[1] as HTMLElement | undefined)?.getBoundingClientRect().top ?? Infinity))))
      into = deeper ? [node, pos + 1] : null
    })
    if (!into) return gap
    ;[parent, start] = into
    // An item with more in it than its first line: only what is nested counts.
    if (parent.type === N.list_item) { const first: Node = parent.firstChild!; start += first.nodeSize; parent = parent.copy(parent.content.cut(first.nodeSize)) }
  }
}
function carry(view: EditorView, gap: Gap, copy: boolean) {
  const { state } = view
  const { node, from } = state.selection as NodeSelection
  let [a, b] = [from, from + node.nodeSize]
  if (!copy && gap.pos >= a && gap.pos <= b) return
  // A list that loses its last item goes with it.
  for (let $a = state.doc.resolve(a); $a.depth && $a.parent.childCount === 1 && [N.bullet_list, N.ordered_list].includes($a.parent.type); $a = state.doc.resolve(a)) [a, b] = [$a.before(), $a.after()]
  const tr = state.tr
  const $to = state.doc.resolve(gap.pos)
  const inList = $to.parent.type === N.bullet_list || $to.parent.type === N.ordered_list
  const what = node.type === N.list_item && !inList ? (state.doc.resolve(from).parent.type as typeof N.bullet_list).create(null, node) : node
  if (!$to.parent.canReplaceWith($to.index(), $to.index(), what.type)) return
  if (!copy) tr.delete(a, b)
  let to = tr.mapping.map(gap.pos)
  // The only block of a column or of the doc leaves an empty line behind.
  if (!copy && !tr.doc.resolve(tr.mapping.map(a)).parent.childCount) { tr.insert(tr.mapping.map(a), N.paragraph.create()); to = tr.mapping.map(gap.pos) }
  tr.insert(to, what)
  tr.setSelection(NodeSelection.create(tr.doc, to + (what === node ? 0 : 1)))
  view.dispatch(tr.setMeta('uiEvent', 'drop'))
  view.focus()
}
/** Whether a whole block is being carried by its handle. */
const carrying = (view: EditorView) => !!(view.dragging as { block?: boolean } | null)?.block && view.state.selection instanceof NodeSelection

/** Shows where something dragged would go: beside a block as a new column, or between two. */
const sideline = new Plugin({
  view(view) {
    const line = Object.assign(document.createElement('i'), { className: 'sideline' })
    const pane = view.dom.closest('.doc-body')
    const draw = (left: number, top: number, width: number, height: number) => {
      const host = view.dom.offsetParent!
      const box = host.getBoundingClientRect()
      Object.assign(line.style, { left: `${left - box.left}px`, top: `${top - box.top + host.scrollTop}px`, width: `${width}px`, height: `${height}px` })
      if (!line.isConnected) view.dom.after(line)
    }
    // A block may be dropped anywhere on the page, also in the margin beside the text.
    const hold = (e: Event) => {
      if (!(e instanceof DragEvent) || !carrying(view)) return
      e.preventDefault()
      e.stopPropagation()
      const { node, from } = view.state.selection as NodeSelection
      const side = node.type === N.columns ? null : edgeAt(view, e)
      const edge = side && !(from <= side.pos && from + node.nodeSize >= side.pos) ? side : null
      const gap = edge ? null : gapAt(view, e, node)
      const copy = e.ctrlKey || e.altKey
      e.dataTransfer!.dropEffect = copy ? 'copy' : 'move'
      if (e.type === 'drop') {
        const { slice } = view.dragging!
        stop()
        view.dragging = null
        if (edge && beside(view, e, slice, !copy)) return
        const to = gap ?? gapAt(view, e, node)
        if (to) carry(view, to, copy)
      } else if (edge) draw(edge.left ? edge.box.left - 8 : edge.box.right + 6, edge.box.top, 3, edge.box.height)
      else if (gap) draw(gap.left, gap.y, gap.width, 3)
    }
    const away = (e: Event) => { if (carrying(view) && !pane!.contains((e as DragEvent).relatedTarget as globalThis.Node | null)) line.remove() }
    for (const t of ['dragover', 'drop']) pane?.addEventListener(t, hold, true)
    pane?.addEventListener('dragleave', away)
    const over = (e: DragEvent) => {
      const at = view.dragging && view.editable ? edgeAt(view, e) : null
      view.dom.classList.toggle('to-side', !!at)
      if (!at) return line.remove()
      draw(at.left ? at.box.left - 8 : at.box.right + 6, at.box.top, 3, at.box.height)
    }
    const stop = () => { view.dom.classList.remove('to-side'); line.remove() }
    view.dom.addEventListener('dragover', over)
    for (const t of ['drop', 'dragend'] as const) view.dom.addEventListener(t, stop)
    view.dom.addEventListener('dragleave', () => { if (!carrying(view)) stop() })
    addEventListener('dragend', stop)
    return { destroy: () => { stop(); removeEventListener('dragend', stop); for (const t of ['dragover', 'drop']) pane?.removeEventListener(t, hold, true); pane?.removeEventListener('dragleave', away) } }
  },
})

// ── Pasting ──────────────────────────────────────────────────────────────────

/** What stands in a line without being text, in words. */
const said = (n: Node) => (n.type === N.place ? naming.of(n.attrs.href) : n.type === N.person ? `@${n.attrs.name}` : '\n')
const looksMarked = (t: string) => /^(#{1,6} |[-*+] |\d+[.)] |> |```|\|.*\||---$)/m.test(t) || /\*\*[^*\s][^*]*\*\*|\[[^\]]+\]\([^)\s]+\)|`[^`]+`/.test(t)

const leads = (n: Node) => n.type === N.place || n.type === N.embed
/** Places that weren't in the doc before a change. Moving a link around doesn't count. */
function placesIn(tr: Transaction): string[] {
  const found = new Set<string>()
  for (const s of tr.steps) (s as { slice?: Slice }).slice?.content.descendants((n) => { if (leads(n)) found.add(n.attrs.href) })
  if (found.size) tr.before.descendants((n) => { if (leads(n)) found.delete(n.attrs.href) })
  return [...found]
}
export function openEditor(el: HTMLElement, text: Y.XmlFragment, s: Scene, doc: string, edit: boolean, h: Hooks, nodeViews: Record<string, NodeViewConstructor>): EditorView {
  let view: EditorView
  const state = EditorState.create({ schema, plugins: [
    ySyncPlugin(text), yUndoPlugin(), company(s, doc),
    new Plugin({ props: { handleKeyDown: (_v, e) => h.key(e) } }),
    ...(edit ? [rules(h, () => view), keys(h), keymap(plainKeys), dropCursor({ color: 'var(--blue)', width: 2.5, class: 'dropline' }), gapCursor(), sideline, tidied, hints] : []),
  ] })
  view = new EditorView({ mount: el }, {
    state, nodeViews, editable: () => edit,
    dispatchTransaction(this: EditorView, tr) {
      this.updateState(this.state.apply(tr))
      // The live text can already speak up while the view is being made.
      if (view) h.changed(view)
      if (edit && tr.docChanged && !tr.getMeta(ySyncPluginKey)?.isChangeOrigin) { const fresh = placesIn(tr); if (fresh.length) h.led(fresh) }
    },
    // Text copied out of a doc is Markdown, and Markdown pasted in is read as that.
    clipboardTextSerializer: (slice) => {
      const inner = slice.content
      if (inner.childCount === 1 && inner.firstChild!.isTextblock) return inner.firstChild!.textBetween(0, inner.firstChild!.content.size, '\n', said)
      try { return write(schema.topNodeType.createAndFill(null, inner)?.toJSON().content ?? []).trimEnd() } catch { return inner.textBetween(0, inner.size, '\n\n', said) }
    },
    clipboardTextParser: (raw, $at, plain) => {
      if (plain || $at.parent.type.spec.code || !looksMarked(raw)) return null as unknown as Slice
      let body = parse(raw, true)
      if (holdsElements(body)) body = h.adopt(body)
      const n = nodeOf(body)
      return n.childCount === 1 && n.firstChild!.type === N.paragraph ? new Slice(n.content, 1, 1) : new Slice(n.content, 0, 0)
    },
    handlePaste(v, e) {
      const files = [...(e.clipboardData?.files ?? [])]
      if (files.length && !e.clipboardData!.types.includes('text/html')) { h.upload(files, v, v.state.selection.from); return true }
      const href = readLink(e.clipboardData?.getData('text/plain') ?? '', true)
      if (!href || v.state.selection.$from.parent.type.spec.code) return false
      const { empty, from, to } = v.state.selection
      const raw = e.clipboardData!.getData('text/plain').trim()
      if (empty && placeOf(href)) v.dispatch(v.state.tr.replaceSelectionWith(N.place.create({ href })).insertText(' ').scrollIntoView())
      else if (empty) v.dispatch(v.state.tr.replaceSelectionWith(schema.text(raw, [M.link.create({ href })]), false).scrollIntoView())
      else v.dispatch(v.state.tr.addMark(from, to, M.link.create({ href })))
      return true
    },
    handleDrop(v, e, slice, moved) {
      const files = [...(e.dataTransfer?.files ?? [])]
      if (files.length) { e.preventDefault(); h.upload(files, v, v.posAtCoords({ left: e.clientX, top: e.clientY })?.pos ?? v.state.doc.content.size); return true }
      return beside(v, e, slice, moved)
    },
    handleDOMEvents: {
      click(_v, e) {
        const a = (e.target as Element).closest?.('a[href]')
        if (!a) return false
        e.preventDefault()
        const href = cleanHref(a.getAttribute('href'))
        // With the mouse a link leads somewhere; with Shift it is only text to put the caret in.
        if (href && !e.shiftKey && getSelection()?.isCollapsed !== false) h.follow(href)
        return true
      },
    },
    attributes: { class: 'prose', 'aria-label': 'Text of the doc', role: 'textbox', 'aria-multiline': 'true', spellcheck: 'true' },
  })
  return view
}

// ── Putting things in ────────────────────────────────────────────────────────

/** Put a block where the caret is: in place of an empty line, else after this one. The caret goes on below. */
export function insertBlock(view: EditorView, node: Node, inside = false) {
  const { state } = view
  const { $from } = state.selection
  const tr = state.tr
  let at: number
  if ($from.parent.type === N.paragraph && !$from.parent.content.size && $from.node(-1).canReplaceWith($from.index(-1), $from.indexAfter(-1), node.type)) { at = $from.before(); tr.replaceWith(at, $from.after(), node) }
  else { let d = $from.depth; while (d > 1 && !$from.node(d - 1).canReplaceWith($from.indexAfter(d - 1), $from.indexAfter(d - 1), node.type)) d--; at = d ? $from.after(d) : $from.pos; tr.insert(at, node) }
  const end = at + node.nodeSize
  const $end = tr.doc.resolve(end)
  if (!$end.nodeAfter?.isTextblock) tr.insert(end, N.paragraph.create())
  tr.setSelection(inside ? Selection.near(tr.doc.resolve(at + 1), 1) : TextSelection.near(tr.doc.resolve(end + 1)))
  view.dispatch(tr.scrollIntoView())
  view.focus()
}
/** Links to things, where they were dropped: in the text, or in a line of their own. */
export function dropLinks(view: EditorView, list: { href: string }[], at: { x: number; y: number } | null, show: boolean) {
  const { state } = view
  const box = view.dom.getBoundingClientRect()
  const hit = at && view.posAtCoords({ left: Math.min(box.right - 4, Math.max(box.left + 4, at.x)), top: at.y })
  const pos = at ? hit?.pos ?? state.doc.content.size : state.selection.from
  const tr = state.tr
  if (show) {
    const nodes = list.map((l) => N.embed.create({ href: l.href }))
    const b = blockAt(state.doc.resolve(pos))
    const empty = b?.node.type === N.paragraph && !b.node.content.size
    const to = b ? (empty ? b.pos : b.pos + b.node.nodeSize) : pos
    if (empty) tr.replaceWith(b.pos, b.pos + b.node.nodeSize, nodes)
    else tr.insert(b?.node.type === N.list_item ? state.doc.resolve(b.pos).after(1) : to, nodes)
  } else {
    const links = list.flatMap((l, i) => [...(i ? [schema.text(' ')] : []), N.place.create({ href: l.href })])
    const $p = state.doc.resolve(pos)
    if ($p.parent.inlineContent && !$p.parent.type.spec.code) {
      const [before, after] = [$p.parent.textBetween(0, $p.parentOffset, '', ' '), $p.parent.textBetween($p.parentOffset, $p.parent.content.size, '', ' ')]
      tr.insert(pos, [...(before && !/\s$/.test(before) ? [schema.text(' ')] : []), ...links, ...(/^[\s.,;:!?)]/.test(after) ? [] : [schema.text(' ')])])
    } else tr.insert($p.depth ? $p.after(1) : pos, N.paragraph.create(null, links))
  }
  view.dispatch(tr)
}
