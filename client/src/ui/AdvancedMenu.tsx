import { m } from 'motion/react'
import { useEffect, useRef, useState } from 'react'
import type { ChartKind } from '../../../shared/model.ts'
import type { Board } from '../engine/board.ts'
import { addTemplate, TEMPLATES } from '../learn/templates.ts'
import { addDoc } from '../lib/docs.ts'
import { oops } from '../lib/notes.ts'
import { Icon, type IconName } from './icons.tsx'
import { spring } from './kit.tsx'

export const KINDS: [ChartKind, IconName, string][] = [
  ['bar', 'chart', 'Bars'], ['line', 'chartLine', 'Line'], ['area', 'chartArea', 'Area'], ['pie', 'chartPie', 'Pie'], ['scatter', 'chartDots', 'Scatter'],
]
const SIDE = 5

/** Everything beyond the basic tools. Fetched the first time it is opened. */
export default function AdvancedMenu({ board, close }: { board: Board; close: () => void }) {
  const ref = useRef<HTMLDivElement>(null)
  const [size, setSize] = useState({ r: 3, c: 3 })
  const table = board.chosen().find((o) => o.type === 'table')
  useEffect(() => {
    ref.current!.querySelector<HTMLElement>('[data-first]')?.focus()
    const away = (e: Event) => { if (!(e.target as HTMLElement).closest('.advanced, .tool-advanced')) close() }
    addEventListener('pointerdown', away, true)
    return () => removeEventListener('pointerdown', away, true)
  }, [close])
  const pick = (fn: () => void) => () => { close(); fn() }
  const move = (e: React.KeyboardEvent) => {
    if (e.key === 'Escape') { e.stopPropagation(); return close() }
    const by = { ArrowRight: [0, 1], ArrowLeft: [0, -1], ArrowDown: [1, 0], ArrowUp: [-1, 0] }[e.key]
    if (!by || !(e.target as HTMLElement).closest('.pick')) return
    e.preventDefault()
    const to = { r: Math.min(SIDE, Math.max(1, size.r + by[0])), c: Math.min(SIDE, Math.max(1, size.c + by[1])) }
    setSize(to)
    ref.current!.querySelector<HTMLElement>(`[data-at="${to.r}-${to.c}"]`)?.focus()
  }
  return (
    <m.div ref={ref} className="panel advanced" role="dialog" aria-label="Advanced" initial={{ opacity: 0, y: 10, scale: 0.96 }} animate={{ opacity: 1, y: 0, scale: 1 }} exit={{ opacity: 0, y: 8, scale: 0.97 }} transition={spring} onKeyDown={move}>
      <section>
        <h3>Table <span>{size.c} × {size.r}</span></h3>
        <div className="pick" role="group" aria-label="Columns and rows">
          {Array.from({ length: SIDE * SIDE }, (_, i) => {
            const [r, c] = [Math.floor(i / SIDE) + 1, (i % SIDE) + 1]
            return (
              <button type="button" key={i} data-at={`${r}-${c}`} data-first={r === size.r && c === size.c ? true : undefined} tabIndex={r === size.r && c === size.c ? 0 : -1} aria-label={`${c} columns, ${r} rows`}
                className={r <= size.r && c <= size.c ? 'on' : ''} onPointerEnter={() => setSize({ r, c })} onClick={pick(() => board.addTable(r, c))} />
            )
          })}
        </div>
        <small>Add more rows and columns any time.</small>
      </section>
      <section>
        <h3>Chart</h3>
        <div className="kinds">{KINDS.map(([kind, icon, name]) => <button type="button" key={kind} onClick={pick(() => board.addChart(kind))}><Icon name={icon} size={24} />{name}</button>)}</div>
        <small>{table ? 'Follows the selected table.' : 'Select a table first to chart it, or start with numbers of its own.'}</small>
        <button type="button" className="wide" onClick={pick(() => board.addList())}><Icon name="checklist" size={22} />Checklist</button>
        <button type="button" className="wide" data-tip="A page to write on, with everything from Rift in it" onClick={pick(() => void addDoc())}><Icon name="doc" size={22} />Riftdoc<kbd>W</kbd></button>
      </section>
      <section className="ready">
        <h3>Templates</h3>
        {TEMPLATES.map((t) => <button type="button" key={t.id} className="wide" data-tip={t.about} onClick={pick(() => void addTemplate(t).catch(oops))}><Icon name={t.icon} size={20} />{t.title}</button>)}
      </section>
    </m.div>
  )
}
