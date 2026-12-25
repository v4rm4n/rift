import { lazy, Suspense, useState } from 'react'
import { HUES, type Obj } from '../../../shared/model.ts'
import type { Board, Style } from '../engine/board.ts'
import { ground, paint } from '../engine/theme.ts'
import { useStore } from '../lib/store.ts'
import { mod } from '../lib/world.ts'
import { IconButton, Panel, Segments } from './kit.tsx'

const ChartPanel = lazy(() => import('./ChartPanel.tsx'))
const show = (c: string) => (c === 'none' ? 'transparent' : paint(c))
const nameOf = (c: string) => (c === 'none' ? 'None' : c[0] === '#' ? c : c.replace('.soft', ', light').replace(/^./, (x) => x.toUpperCase()))

/** Primaries up front; the rest of the spectrum is one click away. */
export function Colours({ value, onChange, none, label, soft }: { value: string | null; onChange: (c: string) => void; none?: boolean; label: string; soft?: boolean }) {
  const [more, setMore] = useState(false)
  const quick = [...(none ? ['none'] : []), ...(soft ? ['red', 'blue', 'yellow', 'green'] : ['ink', 'red', 'blue', 'yellow'])]
  if (value && !quick.includes(value)) quick[quick.length - 1] = value
  const swatch = (c: string) => (
    <button type="button" key={c} className={`sw ${value === c ? 'on' : ''} ${c === 'none' ? 'none' : ''}`} style={{ background: show(c) }} aria-label={nameOf(c)} aria-pressed={value === c} data-tip={nameOf(c)} onClick={() => onChange(c)} />
  )
  return (
    <div className="colours" role="group" aria-label={label}>
      <div className="sws">
        {quick.map(swatch)}
        <button type="button" className={`sw more ${more ? 'on' : ''}`} aria-label="All colours" aria-expanded={more} data-tip="All colours" onClick={() => setMore(!more)} />
      </div>
      {more && (
        <div className="grid">
          {HUES.map(swatch)}
          {HUES.map((h) => swatch(`${h}.soft`))}
          <label className="custom">
            <input type="color" value={value?.[0] === '#' ? value : value && value !== 'none' ? paint(value) : '#1f5eea'} onChange={(e) => onChange(e.target.value)} />
            Any colour
          </label>
        </div>
      )}
    </div>
  )
}

const Patterns = ({ value, onChange }: { value: Style['fillStyle'] | null; onChange: (v: Style['fillStyle']) => void }) => (
  <Segments label="Fill pattern" value={value} onChange={onChange} options={[
    { value: 'hachure', label: 'Hatched', show: <i className="pat hachure" /> }, { value: 'cross', label: 'Cross-hatched', show: <i className="pat cross" /> },
    { value: 'dots', label: 'Dotted', show: <i className="pat dots" /> }, { value: 'solid', label: 'Solid', show: <i className="pat solid" /> },
  ]} />
)
const Doodle = ({ value, onChange }: { value: number | null; onChange: (v: number) => void }) =>
  <Segments label="Doodle amount" value={value} onChange={onChange} options={[{ value: 0, label: 'Neat' }, { value: 1, label: 'Sketchy' }, { value: 2, label: 'Wild' }]} />

export function StylePanel({ board }: { board: Board }) {
  const { sel, tool, style } = useStore(board.ui, (v) => v)
  const picked = sel.map((id) => board.scene.get(id)).filter((o): o is Obj => !!o && o.type !== 'module')
  const drawing = !['select', 'hand', 'eraser', 'module', 'image', 'laser'].includes(tool)
  if (!board.canEdit || (!drawing && !picked.length)) return null

  const types = new Set<string>(drawing ? [{ pencil: 'draw', line: 'link' }[tool as string] ?? tool] : picked.map((o) => (o.type === 'draw' && o.closed ? 'area' : o.type)))
  const has = (...t: string[]) => t.some((x) => types.has(x))
  const now = <K extends keyof Style>(k: K): Style[K] | null => {
    if (drawing) return style[k]
    const first = (picked[0] as any)[k]
    return picked.every((o) => (o as any)[k] === first) ? first : null
  }
  const set = (p: Partial<Style>) => board.restyle(p)
  const chart = !drawing && picked.length === 1 && picked[0].type === 'chart' ? picked[0] : null
  const text = has('text', 'note', 'table', 'list', 'chart', 'doc') || (!drawing && picked.some((o) => o.text && o.type !== 'image')) || (!drawing && has('rect', 'ellipse', 'diamond'))
  const line = has('rect', 'ellipse', 'diamond', 'draw', 'area', 'link', 'table')

  return (
    <Panel className="style" from="right" label="Style">
      {chart && <Suspense><ChartPanel board={board} o={chart} /></Suspense>}
      {!(types.size === 1 && has('image', 'note', 'chart', 'doc')) && <section><h3>{types.size === 1 && has('text', 'list') ? 'Colour' : 'Line'}</h3><Colours label="Line colour" value={now('stroke')} onChange={(stroke) => set({ stroke })} none={has('rect', 'ellipse', 'diamond', 'area')} /></section>}
      {chart && (
        <section>
          <h3>Drawn</h3>
          {chart.chart !== 'line' && chart.chart !== 'scatter' && <Patterns value={now('fillStyle')} onChange={(fillStyle) => set({ fillStyle })} />}
          <Doodle value={now('rough')} onChange={(rough) => set({ rough })} />
        </section>
      )}
      {has('rect', 'ellipse', 'diamond', 'area', 'draw', 'note', 'table', 'list', 'doc') && (
        <section>
          <h3>{types.size === 1 && has('table') ? 'Bold rows' : types.size === 1 && has('list') ? 'Ticks' : types.size === 1 && has('doc') ? 'Paper' : 'Fill'}</h3>
          <Colours label="Fill colour" value={now('fill')} onChange={(fill) => set({ fill })} none={!has('note')} soft />
          {!has('note', 'table', 'list', 'doc') && now('fill') !== 'none' && <Patterns value={now('fillStyle')} onChange={(fillStyle) => set({ fillStyle })} />}
        </section>
      )}
      {line && (
        <section>
          <h3>Stroke</h3>
          <Segments label="Thickness" value={now('width')} onChange={(width) => set({ width })} options={[1, 2, 4, 8].map((w, i) => ({ value: w, label: ['Thin', 'Medium', 'Bold', 'Marker'][i], show: <i className="thick" style={{ height: w + 0.5 }} /> }))} />
          {!(types.size === 1 && has('draw')) && (
            <Segments label="Line pattern" value={now('dash')} onChange={(dash) => set({ dash })} options={(['solid', 'dashed', 'dotted'] as const).map((d) => ({ value: d, label: { solid: 'Solid line', dashed: 'Dashed', dotted: 'Dotted' }[d], show: <i className={`dash ${d}`} /> }))} />
          )}
          {!(types.size === 1 && has('draw')) && (
            <Doodle value={now('rough')} onChange={(rough) => set({ rough })} />
          )}
          {has('rect', 'diamond', 'table') && (
            <Segments label="Corners" value={now('round') === null ? null : now('round') ? 1 : 0} onChange={(v) => set({ round: !!v })} options={[{ value: 1, label: 'Round corners', icon: 'round' }, { value: 0, label: 'Sharp corners', icon: 'sharp' }]} />
          )}
        </section>
      )}
      {has('link') && tool !== 'line' && (
        <section>
          <h3>Connector</h3>
          <Segments label="Route" value={now('route')} onChange={(route) => set({ route })} options={[{ value: 'curve', label: 'Direct or curved', icon: 'curve' }, { value: 'elbow', label: 'Right angles', icon: 'elbow' }]} />
          {(['headA', 'headB'] as const).map((h) => (
            <Segments key={h} label={h === 'headA' ? 'Start' : 'End'} value={now(h)} onChange={(v) => set({ [h]: v })} options={(['none', 'arrow', 'triangle', 'dot', 'bar'] as const).map((v) => ({ value: v, label: `${h === 'headA' ? 'Start' : 'End'}: ${v === 'none' ? 'plain' : v}`, show: <Head kind={v} flip={h === 'headA'} /> }))} />
          ))}
        </section>
      )}
      {text && (
        <section>
          <h3>Text</h3>
          <Segments label="Font" value={now('font')} onChange={(font) => set({ font })} options={[
            { value: 'doodle', label: 'Doodle', show: <span className="f-doodle">Aa</span> }, { value: 'plain', label: 'Plain', show: <span className="f-plain">Aa</span> }, { value: 'code', label: 'Code', show: <span className="f-code">Aa</span> },
          ]} />
          <Segments label="Size" value={now('size')} onChange={(size) => set({ size })} options={types.size === 1 && has('doc') ? [{ value: 13, label: 'S' }, { value: 15, label: 'M' }, { value: 18, label: 'L' }, { value: 22, label: 'XL' }] : [{ value: 16, label: 'S' }, { value: 22, label: 'M' }, { value: 34, label: 'L' }, { value: 56, label: 'XL' }]} />
          {!(types.size === 1 && has('chart', 'doc')) && <Segments label="Alignment" value={now('align')} onChange={(align) => set({ align })} options={[{ value: 'left', label: 'Left', icon: 'alignLeft' }, { value: 'center', label: 'Centre', icon: 'alignCenter' }, { value: 'right', label: 'Right', icon: 'alignRight' }]} />}
        </section>
      )}
      <section>
        <label className="slide"><h3>Opacity</h3><input type="range" min={10} max={100} step={5} value={now('opacity') ?? 100} onChange={(e) => board.restyle({ opacity: +e.target.value }, false)} onPointerUp={(e) => board.restyle({ opacity: +e.currentTarget.value })} onKeyUp={(e) => board.restyle({ opacity: +e.currentTarget.value })} /></label>
      </section>
      {picked.length > 0 && (
        <section>
          <h3>Stack</h3>
          <Stack board={board} />
        </section>
      )}
    </Panel>
  )
}

export function Stack({ board }: { board: Board }) {
  return (
    <div className="row tight">
      <IconButton icon="back" label="Send to back" keys="Shift [" onClick={() => board.restack('back')} />
      <IconButton icon="down" label="One level back" keys="[" onClick={() => board.restack('down')} />
      <IconButton icon="up" label="One level forward" keys="]" onClick={() => board.restack('up')} />
      <IconButton icon="front" label="Bring to front" keys="Shift ]" onClick={() => board.restack('front')} />
    </div>
  )
}

function Head({ kind, flip }: { kind: string; flip: boolean }) {
  return (
    <svg width="24" height="16" viewBox="0 0 24 16" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" style={{ transform: flip ? 'scaleX(-1)' : undefined }} aria-hidden>
      <path d="M3 8H20" />
      {kind === 'arrow' && <path d="M15 3.5L21 8L15 12.5" />}
      {kind === 'triangle' && <path d="M14 3.5L21 8L14 12.5Z" fill="currentColor" />}
      {kind === 'dot' && <circle cx="18" cy="8" r="3.4" fill="currentColor" />}
      {kind === 'bar' && <path d="M20 3V13" />}
    </svg>
  )
}

export const moduleTint = (id: string) => paint(mod(id)?.color ?? 'gray')
export const backgroundOf = (c: string) => ground(c)
