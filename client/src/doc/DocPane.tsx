import { m } from 'motion/react'
import { useEffect, useRef, useState } from 'react'
import type { Obj } from '../../../shared/model.ts'
import { FONTS } from '../engine/text.ts'
import { paint } from '../engine/theme.ts'
import type { Scene } from '../engine/scene.ts'
import { copy } from '../lib/copy.ts'
import { bookOf, chaseDoc, closeDoc, docs, door, hrefOf, mayWrite, openDoc, saveDoc, setWide, type Mode, type Spot } from '../lib/docs.ts'
import { say } from '../lib/notes.ts'
import { space } from '../lib/session.ts'
import { SITE } from '../lib/site.ts'
import { useStore } from '../lib/store.ts'
import { pathTo, world } from '../lib/world.ts'
import { Icon } from '../ui/icons.tsx'
import { Avatar, Button, IconButton, Segments } from '../ui/kit.tsx'
import { useScene } from './Element.tsx'
import { Rich, type Focus } from './Rich.tsx'
import { Source } from './Source.tsx'

const MODES: { value: Mode; label: string; icon: 'write' | 'markdown' | 'eye' }[] = [
  { value: 'rich', label: 'Write', icon: 'write' }, { value: 'edit', label: 'Markdown', icon: 'markdown' }, { value: 'view', label: 'Read', icon: 'eye' },
]

/** The open doc, beside the canvas or over all of it. */
export default function DocPane({ at, small }: { at: Spot; small: boolean }) {
  const { book, mode, full: wants, wide, naming, pages } = useStore(docs, (v) => v)
  useStore(space, (v) => v.at)
  const full = wants || small
  const s = useScene(at.module)
  const o = s?.get(at.object)
  const doc = o?.type === 'doc' ? o : undefined
  const open = useStore(world, (v) => v.treeLoaded)
  const gone = !!s?.synced && !doc
  useEffect(() => { if (gone || (open && !s && !pathOf(at.module))) { const t = setTimeout(() => void chaseDoc(at), 300); return () => clearTimeout(t) } }, [gone, open, !s, at.module, at.object])
  const can = mayWrite(at.module)
  const now: Mode = can ? mode : 'view'
  const text = doc ? s!.textOf(at.object) : null
  const focus: Focus = useRef(null)
  const pane = useRef<HTMLElement>(null)
  const body = useRef<HTMLDivElement>(null)
  useEffect(() => {
    body.current?.scrollTo(0, 0)
    // The arrow keys go on turning pages, also after a button that was only on the last one.
    const el = document.activeElement
    if (book && !pane.current?.contains(el) && (full || !el || el === document.body)) pane.current?.focus({ preventScroll: true })
  }, [at.object, book, full])

  // The canvas got narrower: keep the doc's own sheet in sight.
  useEffect(() => {
    if (full || !doc) return
    const t = setTimeout(() => { const b = space.get().board; if (b?.scene.id === at.module && !b.diving && !b.dragging) b.reveal(at.object) }, 60)
    return () => clearTimeout(t)
  }, [full, !doc, at.object])

  // A module as a book: one doc after another, through everything nested in it.
  const list = book ? bookOf(book).flatMap((c) => c.pages.map((p) => ({ ...p, chapter: c.title }))) : []
  const here = list.findIndex((p) => p.object === at.object && p.module === at.module)
  const [before, after] = [list[here - 1], here >= 0 ? list[here + 1] : undefined]
  const turn = (p: Spot | undefined) => p && openDoc({ module: p.module, object: p.object })

  const others = s ? [...new Map(s.carets(at.object).map((c) => [c.user.id, c.user])).values()].filter((u) => u.id !== world.get().me?.id) : []
  void pages

  const key = (e: React.KeyboardEvent) => {
    const el = e.target as HTMLElement
    const writing = !!el.closest('input, textarea, select, [contenteditable=true]')
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k' && !e.defaultPrevented) return
    if (e.altKey && !e.shiftKey && (e.key === 'ArrowLeft' || e.key === 'ArrowRight') && !writing) return
    // On its way out it still has the focus for a moment. Keys are for the canvas again by then.
    if (!docs.get().open) return
    e.stopPropagation()
    // The editor claims Escape without doing anything with it.
    if (e.defaultPrevented && e.key !== 'Escape') return
    if (e.key === 'Escape') {
      // One step out at a time: the text, the full view, the doc.
      if (writing) { el.blur(); pane.current?.focus() }
      else if (wants && !small) docs.set({ full: false })
      else closeDoc()
    } else if (!writing && !e.ctrlKey && !e.metaKey && !e.altKey && book && (e.key === 'ArrowLeft' || e.key === 'ArrowRight')) turn(e.key === 'ArrowLeft' ? before : after)
  }
  const quiet = (e: React.SyntheticEvent) => e.stopPropagation()
  const size = (e: React.PointerEvent<HTMLElement>) => {
    if (e.button) return
    const el = e.currentTarget
    el.setPointerCapture(e.pointerId)
    document.documentElement.dataset.sizing = ''
    const move = (p: PointerEvent) => setWide((innerWidth - p.clientX) / innerWidth)
    el.addEventListener('pointermove', move)
    el.addEventListener('lostpointercapture', () => { el.removeEventListener('pointermove', move); delete document.documentElement.dataset.sizing }, { once: true })
  }
  // Something dragged here while it can't be put in has to say why.
  useEffect(() => {
    if (now !== 'view') return
    door.over = () => {}
    door.take = () => { say(can ? 'This doc is open to read. Switch to Write to add links.' : 'You can only read this doc.', { bad: true }) }
    return () => { door.over = door.take = undefined }
  }, [now, can])

  return (
    <m.aside ref={pane} tabIndex={-1} data-doc className={`doc ${full ? 'full' : ''}`} aria-label={doc?.text.trim() || 'Riftdoc'} style={{ width: full ? '100%' : `${wide * 100}%` }}
      initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0, transition: { duration: 0.1 } }} transition={{ duration: 0.16 }}
      onKeyDown={key} onKeyUp={quiet} onCopy={quiet} onCut={quiet} onPaste={quiet}>
      {!full && <i className="doc-edge" role="separator" aria-orientation="vertical" aria-label="Width of the doc" data-tip="Drag to resize" onPointerDown={size} onDoubleClick={() => setWide(0.5)} />}
      <header>
        {book && (
          <span className="turn">
            <IconButton icon="book" label="All docs in here" size={18} on={space.get().panel === 'docs' && !full} onClick={() => { docs.set({ full: false }); space.set({ panel: 'docs' }) }} />
            <IconButton icon="left" label="Previous doc" keys="←" size={16} disabled={!before} onClick={() => turn(before)} />
            <small>{here + 1} of {list.length}</small>
            <IconButton icon="right" label="Next doc" keys="→" size={16} disabled={!after} onClick={() => turn(after)} />
          </span>
        )}
        <span className="where">{pathTo(at.module).map((p) => p.title).join(' / ') || 'Home'}</span>
        <span className="gap" />
        {others.slice(0, 4).map((u) => <Avatar key={u.id} name={u.name} color={u.color} guest={u.guest} size={25} />)}
        {can && <Segments label="How to open it" value={now} options={MODES} onChange={(mode) => docs.set({ mode })} />}
        <IconButton icon="link" className="rare" label="Copy link" size={18} onClick={() => void copy(SITE + hrefOf(at.module, at.object), 'Link copied. It works for people who can open this module.')} />
        <IconButton icon="download" className="rare" label="Download as Markdown" size={18} onClick={() => void saveDoc(at)} />
        {!small && <IconButton icon={full ? 'split' : 'fit'} label={full ? 'Beside the canvas' : 'Cover the canvas'} size={18} onClick={() => docs.set({ full: !wants })} />}
        <IconButton icon="close" label="Close" keys="Esc" size={18} onClick={closeDoc} />
      </header>
      <div ref={body} className="doc-body" style={doc && { background: doc.fill === 'none' ? undefined : paint(doc.fill) }}>
        {doc && text ? (
          <article className="page" style={{ fontFamily: FONTS[doc.font], fontSize: Math.max(12, Math.min(28, doc.size + 1)) }}>
            <Title key={at.object} s={s!} o={doc} edit={can && now !== 'view'} naming={naming === at.object} next={() => focus.current?.()} />
            {now === 'edit' ? <Source key={`${at.object}-md`} s={s!} doc={at.object} text={text} focus={focus} /> : <Rich key={at.object + now} s={s!} doc={at.object} text={text} edit={now === 'rich'} focus={focus} />}
            {now === 'rich' && <button type="button" className="tail" tabIndex={-1} aria-label="Write at the end" onClick={() => focus.current?.(true)} />}
            {book && after && <Button className="onward" onClick={() => turn(after)}><span><small>{after.module === at.module ? 'Next' : after.chapter}</small>{after.title || 'Untitled'}</span><Icon name="right" size={16} /></Button>}
          </article>
        ) : <p className="hint loading">{gone ? 'Looking for this doc…' : 'Opening…'}</p>}
      </div>
    </m.aside>
  )
}
const pathOf = (module: string) => mayWrite(module) || world.get().byId.has(module)

function Title({ s, o, edit, naming, next }: { s: Scene; o: Obj; edit: boolean; naming: boolean; next: () => void }) {
  const [now, setNow] = useState<string | null>(null)
  const el = useRef<HTMLInputElement>(null)
  const last = useRef(now)
  last.current = now
  const keep = () => { if (last.current !== null && s.get(o.id) && last.current !== s.get(o.id)!.text) s.patch({ [o.id]: { text: last.current } }) }
  useEffect(() => { if (now === null) return; const t = setTimeout(keep, 400); return () => clearTimeout(t) }, [now])
  useEffect(() => () => keep(), [])
  useEffect(() => { if (naming) { el.current?.focus(); el.current?.select(); docs.set({ naming: null }) } }, [naming])
  return edit
    ? <input ref={el} className="doc-title" aria-label="Title" placeholder="Untitled" maxLength={200} value={now ?? o.text} onFocus={() => setNow(o.text)} onChange={(e) => setNow(e.target.value)} onBlur={() => { keep(); setNow(null) }}
        onKeyDown={(e) => { if (e.key === 'Enter' || e.key === 'ArrowDown') { e.preventDefault(); next() } }} />
    : <h1 className="doc-title">{o.text.trim() || 'Untitled'}</h1>
}
