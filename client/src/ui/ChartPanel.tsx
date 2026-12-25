import type { Obj } from '../../../shared/model.ts'
import type { Board } from '../engine/board.ts'
import { choices, sheetOf } from '../engine/chart.ts'
import { cellKey, cellsOf, cellText, drop, fillCells, gridOf, insert, noCells, readCells } from '../engine/table.ts'
import { space } from '../lib/session.ts'
import { useStore } from '../lib/store.ts'
import { KINDS } from './AdvancedMenu.tsx'
import { Button, Dialog, IconButton, Segments, Switch } from './kit.tsx'
import { Picker } from './Picker.tsx'

/** What tables are called where people choose one: by the first words in them. */
export const tableName = (t: Obj) => {
  const g = gridOf(t)
  const words = g.rows.slice(0, 2).flatMap((r) => g.cols.map((c) => cellText(t, r.id, c.id).trim())).filter(Boolean).slice(0, 3).join(', ')
  return words ? words.slice(0, 40) : `Empty table, ${g.cols.length} × ${g.rows.length}`
}

/** Where a chart gets its numbers and which of them it shows. Sits on top of the style panel. */
export default function ChartPanel({ board, o }: { board: Board; o: Obj }) {
  const s = board.scene
  const set = (p: Partial<Obj>) => s.patch({ [o.id]: p })
  const t = sheetOf(o, s.get)
  const own = t === o
  const tables = s.all().filter((x) => x.type === 'table' && s.presence(x) > 0)
  const all = choices(o, t)
  const lines = all.filter((l) => l.numbers && !l.naming)
  const from = (id: string) => {
    // Going back to its own numbers keeps what is there now.
    if (id) set({ ...noCells(o), source: id, labels: null, skip: null })
    else set({ ...cellsOf(t), source: null })
  }
  return (
    <>
      <section>
        <h3>Chart</h3>
        <Segments label="Kind of chart" value={o.chart} onChange={(chart) => set({ chart })} options={KINDS.map(([value, icon, label]) => ({ value, icon, label }))} />
        <input key={o.id + o.text} aria-label="Chart title" placeholder="Title" defaultValue={o.text} maxLength={120} onBlur={(e) => { if (e.target.value.trim() !== o.text) set({ text: e.target.value.trim() }) }} onKeyDown={(e) => { if (e.key === 'Enter') e.currentTarget.blur() }} />
      </section>
      <section>
        <h3>Numbers from</h3>
        <Picker label="Numbers from" value={own ? '' : t.id} fixed={[{ id: '', label: 'Its own numbers' }]} items={tables.map((x) => ({ id: x.id, label: tableName(x), icon: 'table' }))} empty="No table like that here." onPick={from} />
        <Button kind="quiet" icon="table" onClick={() => (own ? space.set({ sheet: o.id }) : (board.select([t.id]), board.reveal(t.id)))}>{own ? 'Edit numbers' : 'Go to table'}</Button>
      </section>
      {all.length > 0 && (
        <section>
          <h3>Shows</h3>
          <div className="named">{o.chart === 'scatter' ? 'Across' : 'Names'}
            <Picker label={o.chart === 'scatter' ? 'Across' : 'Names'} value={o.labels === '-' ? '-' : all.find((l) => l.naming)?.id ?? '-'} fixed={[{ id: '-', label: o.flip ? 'Just count columns' : 'Just count rows' }]} items={all.map((l) => ({ id: l.id, label: l.name }))} empty="Nothing by that name." onPick={(labels) => set({ labels })} />
          </div>
          {lines.map((l) => {
            const off = !!o.skip?.includes(l.id)
            return <label key={l.id} className="named"><span>{l.name}</span><Switch label={`Show ${l.name}`} on={!off} onChange={(on) => { const skip = on ? (o.skip ?? []).filter((x) => x !== l.id) : [...(o.skip ?? []), l.id]; set({ skip: skip.length ? skip : null }) }} /></label>
          })}
          <label className="named"><span>Swap rows and columns</span><Switch label="Swap rows and columns" on={o.flip} onChange={(flip) => set({ flip, labels: null, skip: null })} /></label>
          {(o.chart === 'bar' || o.chart === 'area') && lines.length > 1 && <label className="named"><span>Stacked</span><Switch label="Stacked" on={o.stack} onChange={(stack) => set({ stack })} /></label>}
        </section>
      )}
    </>
  )
}

/** The numbers of a chart as a small spreadsheet. Those of a linked table can only be read here. */
export function Sheet({ board, id, close }: { board: Board; id: string; close: () => void }) {
  useStore(board.ui, (v) => v.tick)
  const o = board.scene.get(id)
  if (!o) return null
  const t = sheetOf(o, board.scene.get)
  const locked = t !== o || !board.canEdit
  const g = gridOf(t)
  const now = () => board.scene.saved(id)!
  const set = (p: Partial<Obj>) => { if (Object.keys(p).length) board.scene.patch({ [id]: p }) }
  const step = (e: React.KeyboardEvent<HTMLInputElement>, r: number, c: number) => {
    const by = e.key === 'Enter' || e.key === 'ArrowDown' ? 1 : e.key === 'ArrowUp' ? -1 : 0
    if (!by) return
    e.preventDefault()
    e.currentTarget.closest('table')!.querySelector<HTMLInputElement>(`[data-at="${r + by}-${c}"]`)?.focus()
  }
  return (
    <Dialog title={o.text || 'Numbers in this chart'} close={close} className="sheet">
      <p>{t !== o ? 'These come from a table on the canvas. Change them there and the chart follows.' : locked ? 'You can look at these, not change them.' : 'The first row and column hold names. You can paste cells from a spreadsheet.'}</p>
      <div className="cells">
        <table>
          <tbody>
            {g.rows.map((r, i) => (
              <tr key={r.id}>
                {g.cols.map((c, j) => {
                  const text = cellText(t, r.id, c.id)
                  return (
                    <td key={c.id} className={i === 0 || j === 0 ? 'head' : ''}>
                      {locked ? text : (
                        <input key={text} data-at={`${i}-${j}`} data-first={i === 1 && j === 1 ? true : undefined} aria-label={`Row ${i + 1}, column ${j + 1}`} defaultValue={text} maxLength={4000}
                          onKeyDown={(e) => step(e, i, j)}
                          onBlur={(e) => { const v = e.target.value.trim(); if (v !== text) set({ [cellKey({ r: r.id, c: c.id })]: v || undefined } as Partial<Obj>) }}
                          onPaste={(e) => { const block = readCells(e.clipboardData.getData('text/plain')); if (block) { e.preventDefault(); set(fillCells(now(), { r: r.id, c: c.id }, block)) } }} />
                      )}
                    </td>
                  )
                })}
                {!locked && <td className="end"><IconButton icon="close" size={14} label={`Remove row ${i + 1}`} disabled={g.rows.length < 2} onClick={() => set(drop(now(), 'r', r.id))} /></td>}
              </tr>
            ))}
            {!locked && <tr>{g.cols.map((c, j) => <td key={c.id} className="end"><IconButton icon="close" size={14} label={`Remove column ${j + 1}`} disabled={g.cols.length < 2} onClick={() => set(drop(now(), 'c', c.id))} /></td>)}<td /></tr>}
          </tbody>
        </table>
      </div>
      <div className="row end">
        {!locked && <Button kind="quiet" icon="plus" onClick={() => set(insert(now(), 'r', g.rows.length))}>Row</Button>}
        {!locked && <Button kind="quiet" icon="plus" onClick={() => set(insert(now(), 'c', g.cols.length))}>Column</Button>}
        <Button kind="main" onClick={close}>Done</Button>
      </div>
    </Dialog>
  )
}
