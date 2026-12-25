import { useCallback, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react'
import { placeOf, type Obj, type Place, type Task } from '../../../shared/model.ts'
import { bounds } from '../engine/geom.ts'
import { onImage } from '../engine/images.ts'
import { drawScene, moving, resetMoving } from '../engine/paint.ts'
import type { Patch, Scene } from '../engine/scene.ts'
import { cellKey, cellText, drop, gridOf, insert, pinned, retrack } from '../engine/table.ts'
import { FONTS } from '../engine/text.ts'
import { paint } from '../engine/theme.ts'
import { api } from '../lib/api.ts'
import { mayWrite, nameAt } from '../lib/docs.ts'
import { followLink } from '../lib/links.ts'
import { look } from '../lib/look.ts'
import { homeId, sceneOf, space } from '../lib/session.ts'
import { useStore } from '../lib/store.ts'
import { called, canWork, goTo, plan, retitle } from '../lib/tasks.ts'
import { mod, onPreview, world } from '../lib/world.ts'
import { Icon, type IconName } from '../ui/icons.tsx'
import { Avatar } from '../ui/kit.tsx'
import { AskFor } from '../ui/Shut.tsx'
import { Due, RingButton } from '../ui/PlanBits.tsx'

/** A module's canvas for as long as something in a doc needs it. */
export function useScene(module: string | null): Scene | null {
  const open = useStore(world, (v) => !!module && (module === homeId() || v.byId.has(module)))
  const [s, setS] = useState<Scene | null>(null)
  useEffect(() => {
    if (!open || !module) return setS(null)
    const now = sceneOf(module)
    now.kept++
    setS(now)
    return () => { now.kept-- }
  }, [module, open])
  useSyncExternalStore(useCallback((fn) => s?.on(fn) ?? (() => {}), [s]), () => (s ? s.stamp() : 0))
  return s
}

const ICON: Partial<Record<Obj['type'] | 'module', IconName>> = { module: 'module', table: 'table', chart: 'chart', list: 'checklist', doc: 'doc', image: 'image', note: 'note', text: 'text' }

/** Something of Rift's inside a doc: the thing itself, not a copy. Tables, checklists and tasks can be worked in right here. */
export function Element({ href, edit, found, drop: away, link }: { href: string; edit: boolean; found: (href: string) => void; /** Take it out of the doc, or leave only a link to it. */ drop: () => void; link: () => void }) {
  const p = placeOf(href)
  const [moved, setMoved] = useState<Place | null>(null)
  const at = moved ?? p
  const module = at ? at.module ?? homeId() : null
  const card = at && (!at.object || at.object.startsWith('p:')) ? mod(at.object ? at.object.slice(2) : at.module) : undefined
  const s = useScene(card ? null : module)
  useStore(world, (v) => v.tree)
  const o = at?.object ? s?.get(at.object) : undefined
  const inside = o?.type === 'module' ? mod(o.module) : card
  // It may have moved to another canvas since.
  const lost = !!s?.synced && !o && !inside && !moved
  useEffect(() => {
    if (!lost || !p?.object) return
    let on = true
    api.get<Place>(`/where?module=${encodeURIComponent(p.module ?? '')}&object=${encodeURIComponent(p.object)}`).then((w) => {
      if (!on || (w.module === p.module && w.object === p.object)) return
      setMoved(w)
      if (edit) found(`${w.module ? `/m/${w.module}` : ''}/o/${w.object}`)
    }, () => {})
    return () => { on = false }
  }, [lost, href])
  const task = useStore(plan, (v) => (o ? v.tasks.find((t) => !t.parent && !t.row && t.object === o.id && t.module === module) : undefined))

  const asLink = edit && <button type="button" data-tip="Show as link" aria-label="Show as link" onClick={link}><Icon name="chain" size={14} /></button>
  const cross = edit && <button type="button" className="ib" data-tip="Remove" aria-label="Remove this" onClick={away}><Icon name="close" size={14} /></button>
  const chip = inside ? <Chip icon="module" colour={paint(inside.color)} name={inside.title} href={href} /> : o?.type === 'doc' ? <Chip icon="doc" name={o.text.trim() || 'Untitled'} href={href} /> : null
  if (chip) return <div className="element chip">{chip}{asLink && <span className="on-canvas" contentEditable={false}>{asLink}</span>}</div>
  if (!s && !card) return <p className="absent"><Icon name="lock" size={15} /><span>Something you can’t open</span>{p?.module && <AskFor what={href} />}{cross}</p>
  if (!o) return <p className="absent">{s?.synced ? <><span>This isn’t there any more</span>{cross}</> : 'Loading…'}</p>
  const can = edit && mayWrite(module!)
  return (
    <div className="element">
      {task && <TaskLine t={task} edit={can} />}
      {o.type === 'table' || o.type === 'list' ? <Grid s={s!} o={o} edit={can} />
        : !(task && (o.type === 'text' || o.type === 'note') && o.text.trim() === task.title) && <Drawn s={s!} o={o} />}
      <span className="on-canvas" contentEditable={false}>
        {o.type === 'chart' && can && space.get().at === module && <button type="button" data-tip="Its numbers" aria-label="Change its numbers" onClick={() => space.set({ sheet: o.id })}><Icon name="table" size={14} /></button>}
        <button type="button" data-tip="Show on the canvas" aria-label={`Show ${nameAt(module!, o.id)} on the canvas`} onClick={() => followLink(href)}><Icon name={ICON[o.type] ?? 'out'} size={14} /></button>
        {asLink}
      </span>
    </div>
  )
}
const Chip = ({ icon, name, href, colour }: { icon: IconName; name: string; href: string; colour?: string }) => (
  <button type="button" className="lead-to" onClick={() => followLink(href)}><Icon name={icon} size={18} /><b>{name}</b>{colour && <i style={{ background: colour }} />}<Icon name="right" size={12} /></button>
)

function TaskLine({ t, edit }: { t: Task; edit: boolean }) {
  return (
    <div className={`doc-task ${t.state}`}>
      <RingButton t={t} size={22} />
      {edit && canWork(t) ? <Field text={t.title} label="Task" set={(v) => void retitle(t, v)} /> : <b>{called(t)}</b>}
      <Due t={t} />
      {t.who && <Avatar name={t.who.name} color={t.who.color} size={22} faint={t.lost} />}
      <button type="button" className="ib" aria-label="Open the task" data-tip="Open the task" onClick={() => void goTo(t)}><Icon name="right" size={13} /></button>
    </div>
  )
}

/** Words that are written down when one stops for a moment, or leaves. */
function Field({ text, label, set, first, onKey, className }: { text: string; label: string; set: (v: string) => void; first?: boolean; className?: string; onKey?: (e: React.KeyboardEvent<HTMLTextAreaElement>, el: HTMLTextAreaElement) => void }) {
  const [now, setNow] = useState<string | null>(null)
  const el = useRef<HTMLTextAreaElement>(null)
  const last = useRef({ now, set, text })
  last.current = { now, set, text }
  const keep = () => { const l = last.current; if (l.now !== null && l.now !== l.text) l.set(l.now) }
  useEffect(() => { if (now === null) return; const t = setTimeout(keep, 500); return () => clearTimeout(t) }, [now])
  useEffect(() => () => keep(), [])
  useEffect(() => { if (first) el.current?.focus() }, [first])
  const value = now ?? text
  // Browsers that can't size a field to its text get told how high it has to be.
  useLayoutEffect(() => { const e = el.current!; if (CSS.supports('field-sizing', 'content')) return; e.style.height = '0'; e.style.height = `${e.scrollHeight}px` }, [value])
  return <textarea ref={el} rows={1} aria-label={label} className={className} value={value} onFocus={() => setNow(text)} onChange={(e) => setNow(e.target.value)} onBlur={() => { keep(); setNow(null) }} onKeyDown={(e) => onKey?.(e, el.current!)} />
}

/** A table or checklist, to read and fill in. What it looks like is set on the canvas. */
function Grid({ s, o, edit }: { s: Scene; o: Obj; edit: boolean }) {
  const { rows, cols } = gridOf(o)
  const list = o.type === 'list'
  const [fresh, setFresh] = useState<string | null>(null)
  const change = (p: Patch) => { if (Object.keys(p).length) s.patch({ [o.id]: pinned(s.get(o.id) ?? o, p) }) }
  const add = (kind: 'r' | 'c', at: number) => {
    const p = insert(o, kind, at)
    change(p)
    const id = Object.keys(p).find((k) => k[0] === kind)?.slice(2)
    if (id && kind === 'r') setFresh(`${id}:${cols[0].id}`)
  }
  const key = (r: number) => (e: React.KeyboardEvent<HTMLTextAreaElement>, el: HTMLTextAreaElement) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault()
      const below = el.closest('tr')?.nextElementSibling?.querySelectorAll('textarea')[[...el.closest('tr')!.querySelectorAll('textarea')].indexOf(el)]
      if (!list && below) return below.focus()
      if (list && !el.value.trim()) return el.blur()
      el.blur()
      add('r', r + 1)
    } else if (list && e.key === 'Backspace' && !el.value && rows.length > 1) {
      e.preventDefault()
      const before = el.closest('tr')?.previousElementSibling?.querySelector('textarea')
      change(drop(o, 'r', rows[r].id))
      before?.focus()
    } else if (e.key === 'Escape') { e.stopPropagation(); el.blur() }
  }
  const tint = o.fill === 'none' ? undefined : paint(o.fill)
  return (
    <div className={`grid-in ${list ? 'ticks' : ''}`} style={{ fontFamily: FONTS[o.font], '--tint': tint } as React.CSSProperties}>
      <table><tbody>
        {rows.map((r, i) => (
          <tr key={r.id} className={r.done ? 'done' : ''}>
            {list && <td className="tickbox"><input type="checkbox" checked={r.done} disabled={!edit} aria-label={cellText(o, r.id, cols[0].id) || 'Item'} onChange={() => change(retrack(o, 'r', r.id, { bold: !r.done }))} /></td>}
            {cols.map((c, j) => {
              const text = cellText(o, r.id, c.id)
              const Cell = r.bold || c.bold ? 'th' : 'td'
              return (
                <Cell key={c.id} style={{ textAlign: o.align, minWidth: list ? undefined : Math.min(160, c.size * 0.6) }}>
                  {edit ? <Field text={text} label={list ? 'Item' : `Row ${i + 1}, column ${j + 1}`} first={fresh === `${r.id}:${c.id}`} set={(v) => change({ [cellKey({ r: r.id, c: c.id })]: v || undefined } as Patch)} onKey={key(i)} /> : text}
                </Cell>
              )
            })}
          </tr>
        ))}
      </tbody></table>
      {edit && <button type="button" className="add-row" aria-label={list ? 'Add an item' : 'Add a row'} data-tip={list ? 'Add an item' : 'Add a row'} onClick={() => add('r', rows.length)}><Icon name="plus" size={13} /></button>}
      {edit && !list && <button type="button" className="add-col" aria-label="Add a column" data-tip="Add a column" onClick={() => add('c', cols.length)}><Icon name="plus" size={13} /></button>}
    </div>
  )
}

/** Anything else is drawn as it is on the canvas. */
function Drawn({ s, o }: { s: Scene; o: Obj }) {
  const el = useRef<HTMLCanvasElement>(null)
  const [w, setW] = useState(0)
  const [, again] = useState(0)
  const theme = useStore(look, (v) => v.theme)
  const b = bounds(o, s.get)
  useEffect(() => {
    const seen = new ResizeObserver(() => setW(el.current?.parentElement?.clientWidth ?? 0))
    seen.observe(el.current!.parentElement!)
    const more = () => again((n) => n + 1)
    const offs = [onImage(more), onPreview(more)]
    return () => { seen.disconnect(); for (const f of offs) f() }
  }, [])
  const pad = 6
  const k = w ? Math.min(w / (b.w + pad * 2), 1.4) : 0
  const h = (b.h + pad * 2) * k
  useLayoutEffect(() => {
    const c = el.current
    if (!c || !k) return
    let raf = 0
    const draw = (now: number) => {
      const dpr = Math.min(2, devicePixelRatio || 1)
      const [cw, ch] = [Math.round((b.w + pad * 2) * k * dpr), Math.round(h * dpr)]
      if (c.width !== cw || c.height !== ch) { c.width = cw; c.height = ch }
      const g = c.getContext('2d')!
      g.setTransform(1, 0, 0, 1, 0, 0)
      g.clearRect(0, 0, cw, ch)
      resetMoving()
      drawScene(g, { objects: [o], find: s.get, now }, { x: b.x - pad, y: b.y - pad, z: k }, { w: cw, h: ch }, new DOMMatrix([dpr, 0, 0, dpr, 0, 0]))
      if (moving) raf = requestAnimationFrame(draw)
    }
    draw(performance.now())
    return () => cancelAnimationFrame(raf)
  })
  return <canvas ref={el} className="drawn" data-theme={theme} role="img" aria-label={nameAt(s.id, o.id)} style={{ width: (b.w + pad * 2) * k, height: h }} />
}
