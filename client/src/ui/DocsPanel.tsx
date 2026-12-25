import { Fragment, useEffect, useState } from 'react'
import type { DocPage } from '../../../shared/model.ts'
import { addDoc, bookOf, docs, hrefOf, loadPages, mayWrite, movePage, nameAt, openDoc } from '../lib/docs.ts'
import { copy } from '../lib/copy.ts'
import { oops } from '../lib/notes.ts'
import { homeId, jump, space } from '../lib/session.ts'
import { SITE } from '../lib/site.ts'
import { useStore } from '../lib/store.ts'
import { visit } from '../lib/trail.ts'
import { world } from '../lib/world.ts'
import { Icon } from './icons.tsx'
import { Button, IconButton, Menu, Panel } from './kit.tsx'
import type { Board } from '../engine/board.ts'

/** Every doc of the module you are in, then of the modules nested in it as chapters. Read one after another, it is a book. */
export function DocsPanel({ board, close }: { board: Board; close: () => void }) {
  const at = useStore(space, (v) => v.at)
  const { open } = useStore(docs, (v) => v)
  useStore(world, (v) => v.tree)
  useStore(board.ui, (v) => v.tick)
  const [find, setFind] = useState('')
  const [menu, setMenu] = useState<{ at: { x: number; y: number }; p: DocPage } | null>(null)
  const [drop, setDrop] = useState<{ module: string; to: number } | null>(null)
  useEffect(() => { void loadPages() }, [])
  const all = bookOf(at)
  const total = all.reduce((n, c) => n + c.pages.length, 0)
  const q = find.trim().toLowerCase()
  const book = all.map((c) => ({ ...c, shown: q ? c.pages.filter((p) => `${p.title} ${p.words}`.toLowerCase().includes(q)) : c.pages })).filter((c) => !q || c.shown.length)
  const first = all.find((c) => c.pages.length)?.pages[0]
  const read = (p: DocPage) => openDoc({ module: p.module, object: p.object }, { book: at, ...(docs.get().open ? {} : { mode: 'rich' }) })

  /** Drag a doc up or down within its module. */
  const drag = (e: React.PointerEvent<HTMLElement>, p: DocPage) => {
    if (e.button || e.pointerType === 'touch' || q || !mayWrite(p.module)) return
    const row = e.currentTarget.closest('li')!
    const list = [...row.parentElement!.children] as HTMLElement[]
    const y = e.clientY
    let to = -1
    const ac = new AbortController()
    const move = (m: PointerEvent) => {
      if (to < 0 && Math.abs(m.clientY - y) < 6) return
      row.classList.add('moving')
      to = list.filter((l) => { const r = l.getBoundingClientRect(); return m.clientY > r.top + r.height / 2 }).length
      setDrop({ module: p.module, to })
    }
    const done = (m: Event) => {
      ac.abort()
      row.classList.remove('moving')
      setDrop(null)
      if (to < 0) return
      addEventListener('click', (c) => { c.stopPropagation(); c.preventDefault() }, { capture: true, once: true, signal: AbortSignal.timeout(60) })
      if (m.type === 'pointerup') void movePage(p.module, p.object, to).catch(oops)
    }
    addEventListener('pointermove', move, { signal: ac.signal })
    addEventListener('pointerup', done, { signal: ac.signal })
    addEventListener('pointercancel', done, { signal: ac.signal })
  }

  return (
    <Panel className="side docs" label="Docs">
      <header><h2>Docs</h2><small>{total || ''}</small>{board.canEdit && <IconButton icon="plus" label="New Riftdoc here" keys="W" size={17} onClick={() => void addDoc()} />}<IconButton icon="close" label="Close" size={16} onClick={close} /></header>
      {total > 3 && <label className="search"><Icon name="search" size={16} /><input placeholder="Find in docs" aria-label="Find in docs" value={find} onChange={(e) => setFind(e.target.value)} onKeyDown={(e) => { if (e.key === 'Escape' && find) { e.stopPropagation(); setFind('') } }} /></label>}
      {total > 0 && first && <Button kind="main" icon="book" onClick={() => openDoc({ module: first.module, object: first.object }, { book: at, mode: 'view', full: true })}>Read as a book</Button>}
      <div className="rows contents">
        {book.map((c) => (
          <Fragment key={c.module}>
            {c.depth > 0 && <h3 style={{ paddingLeft: (c.depth - 1) * 12 }}><button type="button" data-tip="Go to this module" onClick={() => void jump(c.module)}><Icon name="module" size={14} />{c.title}</button></h3>}
            {c.shown.length > 0 && (
              <ol style={{ paddingLeft: Math.max(0, c.depth - 1) * 12 }}>
                {c.shown.map((p, i) => (
                  <li key={p.object} className={`${open?.object === p.object && open.module === p.module ? 'on' : ''} ${drop?.module === c.module && drop.to === i ? 'before' : drop?.module === c.module && drop.to === c.shown.length && i === c.shown.length - 1 ? 'after' : ''}`}>
                    <button type="button" className="grow" onPointerDown={(e) => drag(e, p)} onClick={() => read(p)} onContextMenu={(e) => { e.preventDefault(); setMenu({ at: { x: e.clientX, y: e.clientY }, p }) }}>
                      <b>{p.title || 'Untitled'}</b>
                      {p.words && <small>{p.words}</small>}
                    </button>
                    <IconButton icon="dots" label="More" size={16} onClick={(e) => { const r = e.currentTarget.getBoundingClientRect(); setMenu({ at: { x: r.left, y: r.bottom + 4 }, p }) }} />
                  </li>
                ))}
              </ol>
            )}
          </Fragment>
        ))}
        {q && !book.length && <p className="hint">Nothing in these docs matches that.</p>}
        {!total && <p className="hint">{board.canEdit ? 'No docs in here yet. Press W for the first one. Docs in nested modules show up here as chapters.' : 'No docs in here yet.'}</p>}
      </div>
      {total > 1 && !q && board.canEdit && <footer><p className="hint">Drag docs into the order they should be read in.</p></footer>}
      {menu && <Menu at={menu.at} close={() => setMenu(null)} items={[
        { label: 'Open', icon: 'doc', run: () => read(menu.p) },
        { label: 'Show on the canvas', icon: 'spot', run: () => { docs.set({ full: false }); void visit({ module: menu.p.module === homeId() ? null : menu.p.module, object: menu.p.object }) } },
        { label: 'Copy link', icon: 'copy', run: () => void copy(SITE + hrefOf(menu.p.module, menu.p.object), `Link to “${nameAt(menu.p.module, menu.p.object)}” copied.`) },
      ]} />}
    </Panel>
  )
}
