import { AnimatePresence, m } from 'motion/react'
import { NodeSelection, TextSelection } from 'prosemirror-state'
import { setBlockType, toggleMark } from 'prosemirror-commands'
import type { MarkType, Node } from 'prosemirror-model'
import type { EditorView } from 'prosemirror-view'
import { createPortal } from 'react-dom'
import { useEffect, useMemo, useReducer, useRef, useState } from 'react'
import type * as Y from 'yjs'
import { newId, placeOf, type Obj } from '../../../shared/model.ts'
import { assetSrc, walk } from '../../../shared/body.ts'
import { freshName } from '../../../shared/names.ts'
import type { Pt } from '../engine/geom.ts'
import type { Scene } from '../engine/scene.ts'
import { bodyOf } from '../../../shared/live.ts'
import { makeCells, sample } from '../engine/table.ts'
import { api } from '../lib/api.ts'
import { docName, docs, door, hrefOf, openDoc, putBeside, spotAt, type Taken } from '../lib/docs.ts'
import { followLink, leadsTo } from '../lib/links.ts'
import { MEDIA, upload } from '../lib/media.ts'
import { oops } from '../lib/notes.ts'
import { warn } from '../lib/reach.ts'
import { homeId } from '../lib/session.ts'
import { useStore } from '../lib/store.ts'
import { called, loadTasks, plan } from '../lib/tasks.ts'
import { world } from '../lib/world.ts'
import { Finder } from '../ui/Finder.tsx'
import { Icon, type IconName } from '../ui/icons.tsx'
import { Avatar, IconButton, Menu, spring, type MenuItem } from '../ui/kit.tsx'
import { targets } from '../ui/LinkDialog.tsx'
import { LeftOut } from '../ui/Shut.tsx'
import { blockAt, dropLinks, insertBlock, openEditor, shift, turnInto, type Hooks } from './editor.ts'
import { makeFound } from './files.ts'
import { adopt } from './markdown.ts'
import { asLink, nodeViews, placed } from './nodes.tsx'
import { naming, schema } from './schema.ts'

/** The rich editor with everything around it: the "/" menu, the bar over a selection, and the grip beside each block. */
const { nodes: N, marks: M } = schema

type Way = { key: string; icon?: IconName; color?: string; label: string; words: string; keys?: string; run: (v: EditorView) => void }
type Slash = { sign: string; from: number; q: string; at: Pt; up: boolean }
type Reader = { id: string; name: string; color: string }
type Grip = { pos: number; x: number; y: number; /** From its left side to the block. */ w: number }

/** Puts the caret in the text, or at its very end. */
export type Focus = React.RefObject<((end?: boolean) => void) | null>

/** Files as what stands for them in a doc. */
export const uploadTo = async (module: string, files: File[]) => (await upload(module, files)).map((u) => ({
  src: assetSrc(u.film ?? u.picture), alt: u.name, ...(u.film && { kind: 'video', poster: assetSrc(u.picture) }),
}))

export function Rich({ s, doc, text, edit, focus }: { s: Scene; doc: string; text: Y.XmlFragment; edit: boolean; focus: Focus }) {
  const host = useRef<HTMLDivElement>(null)
  const view = useRef<EditorView | null>(null)
  const [, tick] = useReducer((n: number) => n + 1, 0)
  const [slash, setSlash] = useState<Slash | null>(null)
  const [pick, setPick] = useState(0)
  const [grip, setGrip] = useState<Grip | null>(null)
  const [menu, setMenu] = useState<{ at: Pt; pos: number } | null>(null)
  /** The link the mouse rests on. */
  const [near, setNear] = useState<number | null>(null)
  const rest = useRef<ReturnType<typeof setTimeout>>(undefined)
  const [finding, setFinding] = useState<'link' | 'show' | null>(null)
  const [mark, setMark] = useState<{ x: number; y: number; w: number; flat: boolean } | null>(null)
  const held = useRef(false)
  const file = useRef<HTMLInputElement>(null)
  const hushed = useRef(-1)

  // ── What can be put in ─────────────────────────────────────────────────────
  const ways = useMemo((): Way[] => {
    const rift = (o: Partial<Obj> & Pick<Obj, 'type'>) => N.embed.create({ href: hrefOf(s.id, putBeside(s, doc, o).id), })
    const cols = (n: number) => (v: EditorView) => insertBlock(v, N.columns.create(null, Array.from({ length: n }, () => N.column.create({ width: Math.round(100 / n) }, N.paragraph.create()))), true)
    const turn = (t: Parameters<typeof turnInto>[0]) => (v: EditorView) => { turnInto(t)(v.state, v.dispatch); v.focus() }
    return [
      { key: 'text', icon: 'text', label: 'Text', words: 'plain paragraph', run: turn('text') },
      ...([1, 2, 3] as const).map((n): Way => ({ key: `h${n}`, icon: 'heading', label: ['Big heading', 'Heading', 'Small heading'][n - 1], words: `h${n} title`, keys: '#'.repeat(n), run: turn(`h${n}`) })),
      { key: 'bullets', icon: 'bullets', label: 'Bullet list', words: 'points ul', keys: '-', run: turn('bullets') },
      { key: 'numbers', icon: 'numbers', label: 'Numbered list', words: 'ol ordered', keys: '1.', run: turn('numbers') },
      { key: 'list', icon: 'checklist', label: 'Checklist', words: 'todo tick boxes', keys: '[]', run: (v) => insertBlock(v, rift({ type: 'list', size: 18, ...makeCells(1, 1, [], false) })) },
      { key: 'table', icon: 'table', label: 'Table', words: 'grid rows', run: (v) => insertBlock(v, rift({ type: 'table', size: 16, ...makeCells(3, 3) })) },
      { key: 'chart', icon: 'chart', label: 'Chart', words: 'graph bars numbers', run: (v) => insertBlock(v, rift({ type: 'chart', chart: 'bar', w: 460, h: 300, size: 15, stroke: 'ink', fillStyle: 'hachure', ...makeCells(5, 3, sample('bar')) })) },
      ...(world.get().me?.guest ? [] : [{ key: 'task', icon: 'task', label: 'Task', words: 'to do plan sprint', run: (v: EditorView) => void newTask(v) } as Way]),
      { key: 'image', icon: 'image', label: 'Picture, GIF or video', words: 'image photo upload film movie clip', run: () => file.current?.click() },
      { key: 'cols2', icon: 'columns', label: 'Two columns', words: 'side by side split layout', run: cols(2) },
      { key: 'cols3', icon: 'columns3', label: 'Three columns', words: 'side by side split layout', run: cols(3) },
      { key: 'quote', icon: 'quote', label: 'Quote', words: 'blockquote', keys: '>', run: turn('quote') },
      { key: 'code', icon: 'code', label: 'Code', words: 'block snippet', keys: '```', run: turn('code') },
      { key: 'rule', icon: 'divider', label: 'Divider', words: 'line rule hr', keys: '---', run: (v) => insertBlock(v, N.horizontal_rule.create()) },
      { key: 'rift', icon: 'module', label: 'Something from Rift', words: 'module object embed show link find', run: () => setFinding('show') },
      { key: 'doc', icon: 'doc', label: 'New Riftdoc', words: 'page sub nested', run: (v) => { const o = putBeside(s, doc, { type: 'doc', text: docName(s), w: 360, h: 460, font: 'plain', size: 15, body: [] }); insertBlock(v, N.embed.create({ href: hrefOf(s.id, o.id) })); openDoc({ module: s.id, object: o.id }, { naming: true }) } },
    ]
  }, [s, doc])
  /** The words on this line become a task on the canvas, shown here. */
  const newTask = async (v: EditorView) => {
    const { $from } = v.state.selection
    const title = $from.parent.textContent.trim() || freshName(plan.get().tasks.filter((t) => t.module === s.id).map((t) => called(t)))
    if ($from.parent.content.size) v.dispatch(v.state.tr.delete($from.start(), $from.end()))
    const o = putBeside(s, doc, { type: 'text', text: title.slice(0, 200), size: 22, stroke: 'ink' })
    insertBlock(v, N.embed.create({ href: hrefOf(s.id, o.id) }))
    // The server has to have heard of it first.
    for (let i = 0; ; i++) {
      try { await new Promise((r) => setTimeout(r, 200 + i * 400)); await api.post('/tasks', { module: s.id, object: o.id }); return void loadTasks(s.id) }
      catch (e) { if (i > 4) return oops(e) }
    }
  }
  const bring = async (files: File[], v: EditorView, pos: number) => {
    // Others go on writing meanwhile, so the place is kept by a mark in the text's own history.
    const size = v.state.doc.content.size
    try {
      const done = await uploadTo(s.id, files)
      if (v.isDestroyed || !done.length) return
      const at = Math.max(0, Math.min(v.state.doc.content.size, pos + (v.state.selection.from >= pos ? v.state.doc.content.size - size : 0)))
      const nodes = done.map((d) => N.media.create(d))
      const $p = v.state.doc.resolve(at)
      v.dispatch($p.parent.inlineContent && !$p.parent.type.spec.code ? v.state.tr.insert(at, nodes) : v.state.tr.insert($p.depth ? $p.after(1) : at, N.paragraph.create(null, nodes)))
    } catch (e) { oops(e) }
  }

  // ── The "/" menu ───────────────────────────────────────────────────────────
  // "@" lists the people who can open this module, and nobody else.
  const [people, setPeople] = useState<Reader[] | null>(null)
  const asked = slash?.sign === '@'
  useEffect(() => { if (asked) void (s.id === homeId() ? Promise.resolve([]) : api.get<Reader[]>(`/modules/${s.id}/readers`)).then(setPeople, () => setPeople([])) }, [asked, s.id])
  const mention = (p: Reader) => (v: EditorView) => {
    const at = newId().slice(0, 10)
    v.dispatch(v.state.tr.replaceSelectionWith(N.person.create({ id: p.id, name: p.name, at }), false).insertText(' ').scrollIntoView())
    v.focus()
    // A moment to think better of it.
    setTimeout(() => { if ([...walk(bodyOf(text))].some((n) => n.attrs?.at === at)) api.post(`/modules/${s.id}/mention`, { object: doc, person: p.id, at }).catch(oops) }, 2500)
  }
  const named = (p: Reader): Way => ({ key: p.id, color: p.color, label: p.name, words: '', run: mention(p) })
  const hits = asked ? (people ?? []).map(named).filter((w) => ` ${w.label}`.toLowerCase().includes(` ${slash!.q.toLowerCase()}`)) : slash ? ways.filter((w) => { const q = slash.q.toLowerCase(); return `${w.label} ${w.words}`.toLowerCase().split(' ').some((x) => x.startsWith(q)) || w.label.toLowerCase().includes(q) }) : []
  const at = Math.min(pick, Math.max(0, hits.length - 1))
  const choose = (w: Way) => {
    const v = view.current!
    const now = slash!
    setSlash(null)
    v.dispatch(v.state.tr.delete(now.from, now.from + 1 + now.q.length))
    w.run(v)
  }
  const openSlash = (v: EditorView, typed: boolean) => {
    const { $from, empty } = v.state.selection
    const before = empty && !$from.parent.type.spec.code && $from.parent.inlineContent ? $from.parent.textBetween(0, $from.parentOffset, '', '\ufffc') : ''
    const hit = /(?:^|[\s\ufffc(])([/@])([\p{L}\d .'’-]{0,30})$/u.exec(before)
    const from = hit ? $from.pos - hit[2].length - 1 : -1
    if (!hit || !v.hasFocus() || from === hushed.current) return setSlash(null)
    setSlash((was) => {
      if (was?.from !== from) { if (!typed || hit[2]) return null; setPick(0) }
      const c = v.coordsAtPos(from)
      const up = c.bottom + 330 > innerHeight && c.top > 340
      return { sign: hit[1], from, q: hit[2], at: { x: c.left, y: up ? innerHeight - c.top + 6 : c.bottom + 6 }, up }
    })
  }

  /** Lead somewhere else, wherever in the doc a link to one place is. */
  const swap = (from: string, to: string) => {
    const v = view.current
    if (!v) return
    const tr = v.state.tr
    v.state.doc.descendants((n, pos) => { if ((n.type === N.place || n.type === N.embed) && n.attrs.href === from) tr.setNodeMarkup(pos, null, { ...n.attrs, href: to }) })
    v.dispatch(tr)
  }

  // ── The editor itself ──────────────────────────────────────────────────────
  const now = useRef<Hooks & { hover: (e: PointerEvent | null) => void }>(null!)
  now.current = {
    key: (e) => {
      if (!slash || !hits.length) { if (e.key === 'Escape' && slash) { hushed.current = slash.from; setSlash(null); e.stopPropagation(); return true } return false }
      if (e.key === 'ArrowDown') setPick((at + 1) % hits.length)
      else if (e.key === 'ArrowUp') setPick((at - 1 + hits.length) % hits.length)
      else if (e.key === 'Enter' || e.key === 'Tab') choose(hits[at])
      else if (e.key === 'Escape') { hushed.current = slash.from; setSlash(null); e.stopPropagation() }
      else return false
      e.preventDefault()
      return true
    },
    changed: tick,
    upload: (files, v, pos) => void bring(files, v, pos),
    adopt: (body) => adopt(body, (f) => makeFound(s, doc, f)),
    checklist: (v) => ways.find((w) => w.key === 'list')!.run(v),
    link: () => setFinding('link'),
    follow: followLink,
    led: (hrefs) => void warn(s.id, hrefs, doc, swap),
    hover: (e) => { if (e) return hover(e); clearTimeout(rest.current); rest.current = setTimeout(() => setNear(null), 350); if (!menu) setGrip(null) },
  }
  useEffect(() => {
    let last: Node | null = null
    const v = openEditor(host.current!, text, s, doc, edit, {
      key: (e) => now.current.key(e),
      changed: (v) => { now.current.changed(v); if (edit) { openSlash(v, last !== v.state.doc); last = v.state.doc; if (hushed.current >= 0 && v.state.selection.from <= hushed.current) hushed.current = -1 } },
      upload: (...a) => now.current.upload(...a), adopt: (b) => now.current.adopt(b), checklist: (x) => now.current.checklist(x), link: (x) => now.current.link(x), follow: (h) => now.current.follow(h), led: (h) => now.current.led(h),
    }, nodeViews(edit))
    view.current = v
    focus.current = (end) => {
      if (end) {
        // Below the last thing there is always a line to write on.
        const { doc: d } = v.state
        const tr = v.state.tr
        if (d.lastChild!.type !== N.paragraph) tr.insert(d.content.size, N.paragraph.create())
        v.dispatch(tr.setSelection(TextSelection.atEnd(tr.doc)).scrollIntoView())
      }
      v.focus()
    }
    const still = () => { held.current = false; tick() }
    const down = () => { held.current = true }
    const pane = v.dom.closest('.doc-body')!
    const roll = () => { setGrip(null); if (edit) openSlash(v, false); tick() }
    pane.addEventListener('scroll', roll, { passive: true })
    v.dom.addEventListener('pointerdown', down)
    addEventListener('pointerup', still)
    // A lone "/" was only there to open the menu. It doesn't stay behind when one goes elsewhere.
    const leave = () => {
      const { $from } = v.state.selection
      if (edit && document.hasFocus() && $from.parent.type === N.paragraph && /^[/@]$/.test($from.parent.textContent) && $from.parent.childCount === 1) { setSlash(null); v.dispatch(v.state.tr.delete($from.start(), $from.end())) }
      tick()
    }
    v.dom.addEventListener('blur', leave)
    // The grip sits outside the text, so the whole pane is watched. On the way there one crosses the gap between them.
    const over = (e: PointerEvent) => now.current.hover(e)
    const out = (e: PointerEvent) => { if (!(e.relatedTarget as Element | null)?.closest?.('.block-grip')) now.current.hover(null) }
    pane.addEventListener('pointermove', over as EventListener)
    pane.addEventListener('pointerleave', out as EventListener)
    v.dom.addEventListener('focus', tick)
    return () => { removeEventListener('pointerup', still); pane.removeEventListener('scroll', roll); pane.removeEventListener('pointermove', over as EventListener); pane.removeEventListener('pointerleave', out as EventListener); view.current = null; focus.current = null; v.destroy() }
  }, [text, s, doc, edit])

  // A notice about a mention leads right to it.
  const seek = useStore(docs, (v) => v.seek)
  useEffect(() => {
    if (!seek) return
    let n = 0
    const t = setInterval(() => {
      const el = host.current?.querySelector(`[data-at="${CSS.escape(seek)}"]`)
      if (!el && n++ < 40) return
      clearInterval(t)
      docs.set({ seek: null })
      el?.scrollIntoView({ block: 'center' })
      el?.animate([{ outline: '3px solid var(--blue)', outlineOffset: '3px' }, { outline: '3px solid transparent', outlineOffset: '9px' }], { duration: 1600, easing: 'ease-in' })
    }, 100)
    return () => clearInterval(t)
  }, [seek])

  // Things from the canvas, dropped in here.
  useEffect(() => {
    if (!edit) return
    const line = (at: Pt) => {
      const v = view.current!
      const box = v.dom.getBoundingClientRect()
      const hit = v.posAtCoords({ left: Math.min(box.right - 4, Math.max(box.left + 4, at.x)), top: at.y })
      const c = v.coordsAtPos(hit?.pos ?? v.state.doc.content.size)
      return { x: c.left, y: c.top, w: c.bottom - c.top, flat: false }
    }
    door.over = (at) => setMark(at && view.current ? line(at) : null)
    door.take = (list: Taken[], at, show) => { setMark(null); if (view.current) dropLinks(view.current, list, at, show) }
    return () => { door.over = door.take = undefined }
  }, [edit, text])

  // ── The grip beside a block ────────────────────────────────────────────────
  function hover(e: PointerEvent) {
    const v = view.current
    if (!edit || !v || e.pointerType === 'touch' || e.buttons || menu) return
    const link = (e.target as Element).closest('a[data-place]')
    const pos = link ? placed.get(link)?.() ?? null : null
    if (pos !== near) { clearTimeout(rest.current); rest.current = setTimeout(() => setNear(pos), pos === null ? 350 : 250) }
    else clearTimeout(rest.current)
    block(e, v)
  }
  function block(e: PointerEvent, v: EditorView) {
    // On the way from a block to its grip, or on it.
    if (grip && e.clientX > grip.x - 6 && e.clientX < grip.x + grip.w && e.clientY > grip.y - 10 && e.clientY < grip.y + 34) return
    const box = v.dom.getBoundingClientRect()
    if (e.clientY < box.top || e.clientY > box.bottom) return setGrip(null)
    const hit = v.posAtCoords({ left: Math.max(box.left + 2, Math.min(box.right - 2, e.clientX)), top: e.clientY })
    if (!hit) return
    const $p = v.state.doc.resolve(hit.inside >= 0 && !v.state.doc.resolve(hit.pos).depth ? hit.inside : hit.pos)
    const b = blockAt($p) ?? ($p.nodeAfter ? { pos: $p.pos, node: $p.nodeAfter, depth: 1 } : null)
    const pos = b && b.node.type !== N.columns ? b.pos : null
    const el = pos === null ? null : v.nodeDOM(pos)
    if (pos === null || !(el instanceof HTMLElement)) return setGrip(null)
    const r = el.getBoundingClientRect()
    const line = parseFloat(getComputedStyle(el).lineHeight) || 24
    const tag = el.tagName
    const next: Grip = { pos, w: tag === 'LI' ? 62 : 46, x: r.left - (tag === 'LI' ? 62 : 46), y: r.top + (/^(P|H\d|LI)$/.test(tag) ? Math.max(0, line / 2 - 12) : 2) }
    setGrip((was) => (was?.pos === pos && was.x === next.x && was.y === next.y ? was : next))
  }
  const drag = (e: React.DragEvent) => {
    const v = view.current!
    const sel = NodeSelection.create(v.state.doc, grip!.pos)
    v.dispatch(v.state.tr.setSelection(sel))
    const slice = sel.content()
    const { dom, text: words } = v.serializeForClipboard(slice)
    e.dataTransfer.clearData()
    e.dataTransfer.setData('text/html', dom.innerHTML)
    e.dataTransfer.setData('text/plain', words)
    e.dataTransfer.effectAllowed = 'copyMove'
    const el = v.nodeDOM(grip!.pos)
    if (el instanceof HTMLElement) e.dataTransfer.setDragImage(el, 0, 0)
    ;(v as { dragging: unknown }).dragging = { slice, move: true, block: true }
    v.focus()
  }
  const plus = () => {
    const v = view.current!
    const node = v.state.doc.nodeAt(grip!.pos)!
    const empty = node.type === N.paragraph && !node.content.size
    const li = node.type === N.list_item
    const end = grip!.pos + node.nodeSize
    const tr = v.state.tr
    if (!empty) tr.insert(end, li ? N.list_item.create(null, N.paragraph.create()) : N.paragraph.create())
    const from = empty ? grip!.pos + 1 : end + (li ? 2 : 1)
    tr.setSelection(TextSelection.create(tr.doc, from)).insertText('/')
    v.focus()
    v.dispatch(tr)
  }
  const blockMenu = (pos: number): MenuItem[] => {
    const v = view.current!
    const node = v.state.doc.nodeAt(pos)
    if (!node) return []
    const on = (run: () => void) => () => { v.dispatch(v.state.tr.setSelection(NodeSelection.create(v.state.doc, pos))); run(); v.focus() }
    const into = (t: Parameters<typeof turnInto>[0]) => () => { v.dispatch(v.state.tr.setSelection(TextSelection.near(v.state.doc.resolve(pos + 1)))); turnInto(t)(v.state, v.dispatch); v.focus() }
    const words = node.isTextblock
    const spot = node.type === N.embed ? node.attrs.href as string : null
    return [
      words && node.type !== N.paragraph && { label: 'Text', icon: 'text', run: into('text') },
      words && { label: 'Big heading', icon: 'heading', run: into('h1') },
      words && { label: 'Heading', icon: 'heading', run: into('h2') },
      words && { label: 'Bullet list', icon: 'bullets', run: into('bullets') },
      words && { label: 'Numbered list', icon: 'numbers', run: into('numbers') },
      words && { label: 'Quote', icon: 'quote', run: into('quote') },
      words && { label: 'Code', icon: 'code', run: into('code') },
      words && 'line',
      spot && { label: 'Show on the canvas', icon: 'out', run: () => followLink(spot) },
      spot && { label: 'Show as link', icon: 'chain', run: () => asLink(v, pos) },
      spot && 'line',
      { label: 'Duplicate', icon: 'copy', run: () => v.dispatch(v.state.tr.insert(pos + node.nodeSize, node)) },
      { label: 'Move up', icon: 'up', keys: 'Alt Shift ↑', run: on(() => shift(-1)(v.state, v.dispatch)) },
      { label: 'Move down', icon: 'down', keys: 'Alt Shift ↓', run: on(() => shift(1)(v.state, v.dispatch)) },
      'line',
      { label: 'Delete', icon: 'trash', danger: true, run: () => { v.dispatch(v.state.tr.delete(pos, pos + node.nodeSize).setMeta('tidy', true)); v.focus() } },
    ]
  }

  // ── The bar over a selection, or on a link ─────────────────────────────────
  const v = view.current
  const sel = v?.state.selection
  const chosen = v && sel instanceof NodeSelection && sel.node.type === N.place ? sel.from : near
  const place = chosen !== null && v?.state.doc.nodeAt(chosen)?.type === N.place ? { href: v.state.doc.nodeAt(chosen)!.attrs.href as string, from: chosen, to: chosen + 1 } : null
  const bar = !edit || !v || held.current || slash ? null : place ? above(v, place.from, place.to, place) : sel instanceof TextSelection && (v.hasFocus() || finding) ? barAt(v, sel) : null
  const has = (t: MarkType) => !!v && (v.state.doc.rangeHasMark(sel!.from, sel!.to, t) || (sel!.empty && !!t.isInSet(v.state.storedMarks ?? sel!.$from.marks())))
  const flip = (t: MarkType) => () => { toggleMark(t)(v!.state, v!.dispatch); v!.focus() }
  const setHref = (href: string | null) => {
    const w = view.current!
    const r = bar?.link ?? w.state.selection
    if (place) {
      w.dispatch(!href ? w.state.tr.delete(place.from, place.to) : w.state.tr.replaceWith(place.from, place.to, placeOf(href) ? N.place.create({ href }) : schema.text(leadsTo(href), [M.link.create({ href })])))
      setNear(null)
      return w.focus()
    }
    const tr = w.state.tr.removeMark(r.from, r.to, M.link)
    if (href) tr.addMark(r.from, r.to, M.link.create({ href }))
    w.dispatch(tr)
    w.focus()
  }
  const found = (href: string) => () => {
    const w = view.current!
    if (finding === 'link') return setHref(href)
    if (spotAt(href) || href.startsWith('/m/')) insertBlock(w, N.embed.create({ href }))
    else { w.dispatch(w.state.tr.replaceSelectionWith(schema.text(leadsTo(href), [M.link.create({ href })]), false)); w.focus() }
  }
  const kind = sel?.$from.parent.type === N.heading ? `h${sel.$from.parent.attrs.level}` : 'text'

  return (
    <div className="rich">
      <div ref={host} />
      {edit && <input ref={file} type="file" hidden multiple accept={MEDIA} onChange={(e) => { const l = [...e.target.files!]; e.target.value = ''; if (l.length && v) void bring(l, v, v.state.selection.from) }} />}
      {createPortal(<>
      {grip && edit && !slash && (
        <span className="block-grip" style={{ left: grip.x, top: grip.y }} onPointerLeave={(e) => { if (!menu && !e.buttons && !(e.relatedTarget as Element | null)?.closest?.('.doc-body')) setGrip(null) }} onMouseDown={(e) => { if ((e.target as HTMLElement).closest('.add')) e.preventDefault() }}>
          <button type="button" className="add" aria-label="Add something below" data-tip="Add something below" onClick={plus}><Icon name="plus" size={15} /></button>
          {/* Older versions of Firefox don’t drag real buttons. */}
          <span role="button" tabIndex={0} aria-label="Move or change this" data-tip="Drag to move, click for more" draggable onDragStart={drag} onDragEnd={() => { setGrip(null); const v = view.current; if (v) v.dragging = null }} onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); e.currentTarget.click() } }} onClick={(e) => { const r = e.currentTarget.getBoundingClientRect(); setMenu({ at: { x: r.left, y: r.bottom + 4 }, pos: grip.pos }) }}><Icon name="grip" size={15} /></span>
        </span>
      )}
      {menu && <Menu at={menu.at} items={blockMenu(menu.pos)} close={() => setMenu(null)} />}
      {mark && <span className="dropmark" style={{ left: mark.x, top: mark.y, height: mark.w }}><b>Link. Shift shows it here</b></span>}
      <AnimatePresence>
        {slash && (hits.length > 0 || (asked && people && !slash.q)) && (
          <m.div key="slash" className="panel menu slash" role="listbox" aria-label={asked ? 'Mention someone' : 'Add something'} style={{ left: Math.min(slash.at.x, innerWidth - 262), [slash.up ? 'bottom' : 'top']: slash.at.y }} initial={{ opacity: 0, y: slash.up ? 6 : -6 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, transition: { duration: 0.08 } }} transition={spring} onMouseDown={(e) => e.preventDefault()}>
            {!hits.length && <p className="hint">Nobody else can open this module yet.</p>}
            {hits.map((w, i) => (
              <button type="button" role="option" aria-selected={i === at} key={w.key} className={i === at ? 'on' : ''} ref={(el) => { if (i === at) el?.scrollIntoView({ block: 'nearest' }) }} onPointerMove={() => setPick(i)} onClick={() => choose(w)}>
                {w.icon ? <span className="mi"><Icon name={w.icon} size={18} /></span> : <Avatar name={w.label} color={w.color!} size={22} />}{w.label}{w.keys && <kbd>{w.keys}</kbd>}
              </button>
            ))}
          </m.div>
        )}
      </AnimatePresence>
      {bar && (
        <div className="panel textbar" onPointerEnter={() => clearTimeout(rest.current)} onPointerLeave={() => { if (near !== null && !finding) rest.current = setTimeout(() => setNear(null), 350) }} role="toolbar" aria-label="Selected text" style={{ left: bar.x, top: bar.y }} onMouseDown={(e) => { if (!(e.target as HTMLElement).closest('select')) e.preventDefault() }}>
          {bar.link ? (
            <>
              <button type="button" className="lead" onClick={() => followLink(bar.link!.href)}><Icon name="out" size={15} /><span>{place ? naming.of(bar.link.href) : leadsTo(bar.link.href)}</span></button>
              <IconButton icon="write" label="Change link" size={16} onClick={() => setFinding('link')} />
              {bar.link.href[0] === '/' && <IconButton icon="eye" label="Show it here" size={16} onClick={() => { const { href, from, to } = bar.link!; v!.dispatch(v!.state.tr.delete(from, to)); setNear(null); insertBlock(v!, N.embed.create({ href })) }} />}
              <IconButton icon="close" label="Remove link" size={16} onClick={() => setHref(null)} />
              {place && <LeftOut at={s.id} href={place.href} near={doc} swap={swap} />}
            </>
          ) : (
            <>
              <select aria-label="Kind of text" value={['h1', 'h2', 'h3', 'text'].includes(kind) ? kind : 'text'} onChange={(e) => { const k = e.target.value; (k === 'text' ? setBlockType(N.paragraph) : setBlockType(N.heading, { level: +k[1] }))(v!.state, v!.dispatch); v!.focus() }}>
                <option value="text">Text</option><option value="h1">Big heading</option><option value="h2">Heading</option><option value="h3">Small heading</option>
              </select>
              <IconButton icon="bold" label="Bold" keys="Ctrl B" size={16} on={has(M.strong)} onClick={flip(M.strong)} />
              <IconButton icon="italic" label="Italic" keys="Ctrl I" size={16} on={has(M.em)} onClick={flip(M.em)} />
              <IconButton icon="strike" label="Strike through" keys="Ctrl Shift X" size={16} on={has(M.strike)} onClick={flip(M.strike)} />
              <IconButton icon="code" label="Code" keys="Ctrl E" size={16} on={has(M.code)} onClick={flip(M.code)} />
              <IconButton icon="chain" label="Link" keys="Ctrl K" size={16} on={has(M.link)} onClick={() => setFinding('link')} />
            </>
          )}
        </div>
      )}
      <AnimatePresence>
        {finding && <Finder key="find" title={finding === 'link' ? 'Link to' : 'Show in this doc'} placeholder={finding === 'link' ? 'Paste an address, or find a module, doc or object' : 'Find a module, doc or object'} icon={finding === 'link' ? 'chain' : 'search'}
          value={finding === 'link' && bar?.link && bar.link.href[0] !== '/' ? bar.link.href : ''} hits={targets(s, found, [doc])} empty="No address, module, doc or object like that." close={() => { setFinding(null); setTimeout(() => view.current?.focus()) }} />}
      </AnimatePresence>
      </>, host.current?.closest('.doc') ?? document.body)}
    </div>
  )
}


/** Where the bar goes, and the link the caret is in. */
type Run = { href: string; from: number; to: number }
function barAt(v: EditorView, sel: TextSelection): { x: number; y: number; link: Run | null } | null {
  let [from, to] = [sel.from, sel.to]
  let link: Run | null = null
  if (sel.empty) {
    const { parent, parentOffset } = sel.$from
    const start = sel.$from.start()
    const runs: Run[] = []
    parent.forEach((n, at) => {
      const href = M.link.isInSet(n.marks)?.attrs.href as string | undefined
      if (!href) return
      const last = runs.at(-1)
      if (last?.href === href && last.to === start + at) last.to += n.nodeSize
      else runs.push({ href, from: start + at, to: start + at + n.nodeSize })
    })
    link = runs.find((r) => parentOffset > r.from - start && parentOffset < r.to - start) ?? null
    if (!link) return null
    ;({ from, to } = link)
  } else if (sel.$from.parent.type.spec.code || !v.state.doc.textBetween(from, to).trim()) return null
  return above(v, from, to, link)
}
function above(v: EditorView, from: number, to: number, link: Run | null) {
  const [a, b] = [v.coordsAtPos(from, 1), v.coordsAtPos(to, -1)]
  const pane = v.dom.closest('.doc-body')!.getBoundingClientRect()
  if (b.bottom < pane.top || a.top > pane.bottom) return null
  const w = 292
  const x = Math.max(pane.left + 6, Math.min(pane.right - w, (a.left + (a.top === b.top ? b.right : pane.right)) / 2 - w / 2))
  const y = a.top - 52
  return { x, y: y > pane.top ? y : Math.min(b.bottom + 8, innerHeight - 60), link }
}
