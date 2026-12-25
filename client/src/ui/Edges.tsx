import { useEffect, useRef, useState } from 'react'
import type { Board } from '../engine/board.ts'
import { mid, toWorld, turn } from '../engine/geom.ts'
import { drop, gridOf, insert, lowest, NARROW, nudge, placed, retrack, type Kind } from '../engine/table.ts'
import { TASK } from '../../../shared/model.ts'
import { useStore } from '../lib/store.ts'
import { makeTasks } from '../lib/tasks.ts'
import { world } from '../lib/world.ts'
import { Icon } from './icons.tsx'
import { Menu, type MenuItem } from './kit.tsx'

/**
 * Everything around a table or checklist: bars that add rows and columns, grips with
 * their menus, and lines to drag for resizing. It is one page element laid over the
 * drawing; `--z` carries the zoom, so moving around never re-renders it.
 */
export default function Edges({ board }: { board: Board }) {
  const guest = useStore(world, (v) => !!v.me?.guest)
  const { sel, near, tool, editing } = useStore(board.ui, (v) => v)
  useStore(board.ui, (v) => v.tick)
  const ref = useRef<HTMLDivElement>(null)
  const [menu, setMenu] = useState<{ at: { x: number; y: number }; items: MenuItem[] } | null>(null)
  const picked = sel.length === 1 ? board.scene.get(sel[0]) : undefined
  const full = !!picked && (picked.type === 'table' || picked.type === 'list')
  const o = full ? picked : near ? board.scene.get(near) : undefined
  const show = !!o && board.canEdit && tool === 'select' && board.scene.usable(o) && (!editing || editing === o.id)
  const id = show ? o.id : null

  useEffect(() => {
    const el = ref.current
    if (!id || !el) return
    let raf = 0
    const follow = () => {
      const now = board.scene.drawn(id)
      const { cam } = board
      if (now) {
        el.style.setProperty('--z', String(cam.z))
        el.style.width = `${now.w * cam.z}px`
        el.style.height = `${now.h * cam.z}px`
        el.style.transform = `translate(${(now.x - cam.x) * cam.z}px, ${(now.y - cam.y) * cam.z}px) rotate(${now.angle}rad)`
      }
      el.style.visibility = now && !board.diving && !board.dragging ? 'visible' : 'hidden'
      raf = requestAnimationFrame(follow)
    }
    follow()
    const wheel = (e: WheelEvent) => board.wheel(e)
    el.addEventListener('wheel', wheel, { passive: false })
    return () => { cancelAnimationFrame(raf); el.removeEventListener('wheel', wheel) }
  }, [id, board])
  if (!show) return null

  const g = gridOf(o)
  const list = o.type === 'list'
  const now = () => board.scene.saved(o.id) ?? o
  const add = (kind: Kind, at: number) => board.reshape(now(), insert(now(), kind, at))
  const remove = (kind: Kind, line: string) => ((kind === 'r' ? g.rows : g.cols).length > 1 ? board.reshape(now(), drop(now(), kind, line)) : board.scene.remove([o.id]))
  /** Drag a line. Double-click fits a row to its text again. */
  const pull = (kind: Kind, line: string, size: number) => (e: React.PointerEvent) => {
    if (e.button) return
    e.preventDefault()
    e.stopPropagation()
    board.finishText()
    const el = e.currentTarget
    el.setPointerCapture(e.pointerId)
    const from = now()
    const local = (x: React.PointerEvent | PointerEvent) => { const p = turn(toWorld({ x: x.clientX, y: x.clientY }, board.cam), mid(from), -from.angle); return kind === 'c' ? p.x : p.y }
    const start = local(e)
    let to = size
    const move = (x: Event) => { to = Math.max(kind === 'c' ? NARROW : lowest(from), size + local(x as PointerEvent) - start); board.reshape(from, retrack(from, kind, line, { size: to }), true) }
    const up = () => {
      el.removeEventListener('pointermove', move)
      el.removeEventListener('pointerup', up)
      el.removeEventListener('pointercancel', up)
      board.reshape(from, to === size ? {} : retrack(from, kind, line, { size: to }))
    }
    el.addEventListener('pointermove', move)
    el.addEventListener('pointerup', up)
    el.addEventListener('pointercancel', up)
  }
  const open = (kind: Kind, i: number) => (e: React.MouseEvent) => {
    const line = (kind === 'c' ? g.cols : g.rows)[i]
    const last = (kind === 'c' ? g.cols : g.rows).length - 1
    const set = (p: { size?: number; bold?: boolean }) => () => board.reshape(now(), retrack(now(), kind, line.id, p))
    const [before, after] = kind === 'c' ? ['left', 'right'] : ['above', 'below']
    const r = e.currentTarget.getBoundingClientRect()
    setMenu({
      at: { x: r.left, y: r.bottom + 6 },
      items: [
        !list && { label: line.bold ? 'Not bold' : 'Bold', icon: 'text', run: set({ bold: !line.bold }) },
        list && { label: line.done ? 'Not done yet' : 'Done', icon: 'check', run: set({ bold: !line.done }) },
        list && !guest && { label: `Make it a ${TASK}`, icon: 'task', run: () => void makeTasks([now()], line.id) },
        { label: `Add one ${before}`, icon: 'plus', run: () => add(kind, i) },
        { label: `Add one ${after}`, icon: 'plus', run: () => add(kind, i + 1) },
        i > 0 && { label: kind === 'c' ? 'Move left' : 'Move up', icon: kind === 'c' ? 'left' : 'up', run: () => board.reshape(now(), nudge(now(), kind, line.id, -1)) },
        i < last && { label: kind === 'c' ? 'Move right' : 'Move down', icon: kind === 'c' ? 'right' : 'down', run: () => board.reshape(now(), nudge(now(), kind, line.id, 1)) },
        kind === 'r' && !!o[`r:${line.id}`]?.[1] && { label: 'Fit to its text', icon: 'fit', run: set({ size: 0 }) },
        'line',
        { label: last ? `Delete ${list ? 'item' : kind === 'c' ? 'column' : 'row'}` : `Delete ${list ? 'checklist' : 'table'}`, icon: 'trash', danger: true, run: () => remove(kind, line.id) },
      ],
    })
  }
  const px = (n: number) => `calc(var(--z) * ${n}px)`
  const lines = (kind: Kind) => (kind === 'c' ? g.cols : g.rows).map((l, i) => ({ l, i, ...placed(o, kind, i) }))
  const seen = (x: { pos: number; size: number }, room: number) => x.pos + x.size > 1 && x.pos < room - 1
  return (
    <>
      <div ref={ref} className="edges" style={{ visibility: 'hidden' }} onPointerLeave={(e) => { if (!(e.relatedTarget as HTMLElement | null)?.closest?.('.board, .edges')) board.ui.set({ near: null }) }}>
        {full && !list && lines('c').filter((x) => seen(x, o.w)).map((x) => <button type="button" key={x.l.id} className="grip c" aria-label={`Column ${x.i + 1}`} style={{ left: px(Math.max(0, x.pos)), width: px(Math.min(o.w, x.pos + x.size) - Math.max(0, x.pos)) }} onClick={open('c', x.i)}><i /></button>)}
        {full && lines('r').filter((x) => seen(x, o.h)).map((x) => <button type="button" key={x.l.id} className="grip r" aria-label={list ? `Item ${x.i + 1}` : `Row ${x.i + 1}`} style={{ top: px(Math.max(0, x.pos)), height: px(Math.min(o.h, x.pos + x.size) - Math.max(0, x.pos)) }} onClick={open('r', x.i)}><i /></button>)}
        {full && lines('c').filter((x) => x.whole && !(o.framed && x.pos + x.size > o.w - 1)).map((x) => <div key={x.l.id} className="pull c" style={{ left: px(x.pos + x.size) }} onPointerDown={pull('c', x.l.id, x.size)} />)}
        {full && !list && lines('r').filter((x) => x.whole && !(o.framed && x.pos + x.size > o.h - 1)).map((x) => <div key={x.l.id} className="pull r" style={{ top: px(x.pos + x.size) }} onPointerDown={pull('r', x.l.id, x.size)} onDoubleClick={() => board.reshape(now(), retrack(now(), 'r', x.l.id, { size: 0 }))} />)}
        {!list && <button type="button" className="more c" aria-label="Add a column" data-tip="Add a column" onClick={() => add('c', g.cols.length)}><Icon name="plus" size={13} /></button>}
        <button type="button" className="more r" aria-label={list ? 'Add an item' : 'Add a row'} data-tip={list ? 'Add an item' : 'Add a row'} onClick={() => { add('r', g.rows.length); if (list) { const n = board.scene.get(o.id)!; const l = gridOf(n); board.writeCell(n, { r: l.rows.at(-1)!.id, c: l.cols[0].id }) } }}><Icon name="plus" size={13} /></button>
      </div>
      {menu && <Menu at={menu.at} items={menu.items} close={() => setMenu(null)} />}
    </>
  )
}
