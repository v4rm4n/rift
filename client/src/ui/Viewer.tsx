import { m } from 'motion/react'
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { assetAt, type Crop } from '../../../shared/body.ts'
import { sayBytes } from '../../../shared/model.ts'
import { about, pullCrop, save, viewer, type Shown } from '../lib/media.ts'
import { say } from '../lib/notes.ts'
import { useStore } from '../lib/store.ts'
import { Button, IconButton } from './kit.tsx'
import { Player } from './Player.tsx'

/**
 * Pictures and videos up close, one after the other. Pictures can be zoomed, moved around and
 * cropped. A crop is only a note of which part shows, so it can always be taken back.
 */
const close = () => viewer.set({ list: null, cutting: false })
type Handle = { zoom: (by: number) => void; whole: () => void; real: () => void }

export default function Viewer() {
  const { list, at, cutting } = useStore(viewer, (v) => v)
  const root = useRef<HTMLDivElement>(null)
  const stage = useRef<Handle>(null)
  const [zoom, setZoom] = useState(1)
  const [size, setSize] = useState<{ w: number; h: number } | null>(null)
  const [weight, setWeight] = useState('')
  // What was shown last stays while it fades out.
  const last = useRef(list)
  if (list) last.current = list
  const all = last.current!
  const it = all[Math.min(at, all.length - 1)]
  const go = (d: number) => viewer.set((v) => (v.cutting ? {} : { at: Math.max(0, Math.min(all.length - 1, v.at + d)) }))

  useEffect(() => { setSize(null); setZoom(1) }, [it.key])
  useEffect(() => {
    setWeight('')
    let here = true
    if (assetAt(it.src)) void about(it.src).then((a) => { if (here && a) setWeight(sayBytes(a.size)) })
    // The next ones are there before they are asked for.
    for (const d of [1, -1]) { const n = all[at + d]; if (n && !n.film) new Image().src = n.src; else if (n?.poster) new Image().src = n.poster }
    return () => { here = false }
  }, [it.src])

  const key = (e: KeyboardEvent) => {
    if (e.key === 'Tab') {
      // The page behind is out of reach.
      const some = [...root.current!.querySelectorAll<HTMLElement>('button, a, input, [tabindex="0"]')].filter((x) => x.offsetParent && !(x as HTMLButtonElement).disabled)
      const i = some.indexOf(document.activeElement as HTMLElement)
      e.preventDefault()
      some[(i + (e.shiftKey ? -1 : 1) + some.length) % some.length]?.focus()
      return e.stopPropagation()
    }
    if (e.ctrlKey || e.metaKey) return
    e.stopPropagation()
    if (e.key === 'Escape') { if (!root.current!.querySelector('.speeds')) { if (viewer.get().cutting) viewer.set({ cutting: false }); else close() } }
    else if (viewer.get().cutting) return
    else if (e.key === 'PageDown' || (e.key === 'ArrowRight' && (!it.film || e.shiftKey))) go(1)
    else if (e.key === 'PageUp' || (e.key === 'ArrowLeft' && (!it.film || e.shiftKey))) go(-1)
    else if (it.film) return
    else if (e.key === '+' || e.key === '=') stage.current?.zoom(1.4)
    else if (e.key === '-') stage.current?.zoom(1 / 1.4)
    else if (e.key === '0') stage.current?.whole()
    else if (e.key === '1') stage.current?.real()
    else if (e.key.toLowerCase() === 'c' && it.cut) viewer.set({ cutting: true })
    else return
    e.preventDefault()
  }
  const keys = useRef(key)
  keys.current = key
  useEffect(() => {
    const before = document.activeElement as HTMLElement | null
    root.current!.focus()
    const on = (e: KeyboardEvent) => keys.current(e)
    addEventListener('keydown', on, true)
    return () => { removeEventListener('keydown', on, true); before?.focus?.() }
  }, [])

  const cut = (crop: Crop | null) => {
    it.cut!(crop)
    viewer.set((v) => ({ cutting: false, list: v.list?.map((x) => (x.key === it.key ? { ...x, crop } : x)) ?? null }))
    setSize(null)
    say(crop ? 'Cropped. The whole picture is kept, and Uncrop brings it back.' : 'The whole picture shows again.')
  }
  const facts = [size && `${size.w} × ${size.h}`, weight].filter(Boolean).join(', ')
  return (
    <m.div ref={root} className="viewer" role="dialog" aria-modal="true" aria-label={it.name || (it.film ? 'Video' : 'Picture')} tabIndex={-1} initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} transition={{ duration: 0.14 }}>
      <header>
        <span className="grow"><b>{it.name.split('\n')[0] || (it.film ? 'Video' : 'Picture')}</b><small>{[all.length > 1 && `${at + 1} of ${all.length}`, facts].filter(Boolean).join(' · ')}</small></span>
        {!it.film && !cutting && <>
          <IconButton icon="minus" label="Zoom out" keys="-" className="wide" onClick={() => stage.current?.zoom(1 / 1.4)} />
          <button type="button" className="pace wide" data-tip="Whole picture, or 100%" onClick={() => (Math.abs(zoom - 1) < 0.01 ? stage.current?.whole() : stage.current?.real())}>{Math.round(zoom * 100)}%</button>
          <IconButton icon="plus" label="Zoom in" keys="+" className="wide" onClick={() => stage.current?.zoom(1.4)} />
          {it.cut && <IconButton icon="crop" label="Crop" keys="C" onClick={() => viewer.set({ cutting: true })} />}
          {it.cut && it.crop && <Button kind="quiet" onClick={() => cut(null)}>Uncrop</Button>}
        </>}
        {!cutting && <IconButton icon="download" label="Download" onClick={() => void save(it)} />}
        <IconButton icon="close" label="Close" keys="Esc" onClick={() => (cutting ? viewer.set({ cutting: false }) : close())} />
      </header>
      {it.film ? <div className="watch"><Player key={it.key} auto far src={it.src} poster={it.poster} name={it.name} /></div>
        : cutting && it.cut ? <Cutter key={it.key} it={it} cut={cut} />
        : <Stage key={it.key + String(it.crop)} ref={stage} it={it} go={go} told={setZoom} sized={(w, h) => setSize({ w, h })} />}
      {!cutting && all.length > 1 && <>
        <IconButton icon="left" label="Previous" keys={it.film ? 'Shift ←' : '←'} size={24} className="prev" disabled={at === 0} onClick={() => go(-1)} />
        <IconButton icon="right" label="Next" keys={it.film ? 'Shift →' : '→'} size={24} className="next" disabled={at === all.length - 1} onClick={() => go(1)} />
      </>}
    </m.div>
  )
}

/** The part of a picture that shows, in a box of any size. */
const partOf = ([x, y, w, h]: Crop) => ({ position: 'absolute', left: `${(-x / w) * 100}%`, top: `${(-y / h) * 100}%`, width: `${100 / w}%`, height: `${100 / h}%` }) as const

function Stage({ it, go, told, sized, ref }: { it: Shown; go: (d: number) => void; told: (z: number) => void; sized: (w: number, h: number) => void; ref: React.Ref<Handle> }) {
  const box = useRef<HTMLDivElement>(null)
  const sheet = useRef<HTMLDivElement>(null)
  const [state, setState] = useState<'wait' | 'ok' | 'bad'>('wait')
  const crop = it.crop ?? ([0, 0, 1, 1] as Crop)
  const v = useRef({ z: 1, x: 0, y: 0, w: 0, h: 0, fit: true, fingers: new Map<number, { x: number; y: number }>(), from: null as null | { x: number; y: number; t: number }, moved: false }).current

  const least = () => { const r = box.current!; return Math.min(1, (r.clientWidth - 24) / v.w, (r.clientHeight - 24) / v.h) }
  const show = (glide = false) => {
    const el = sheet.current
    if (!el || !v.w) return
    // Never further than its own edges.
    const r = box.current!
    const lim = (all: number, some: number) => Math.max(0, (all - some) / 2 + 40)
    const [mx, my] = [v.w * v.z > r.clientWidth ? lim(v.w * v.z, r.clientWidth) : 0, v.h * v.z > r.clientHeight ? lim(v.h * v.z, r.clientHeight) : 0]
    if (v.fingers.size < 1 || !v.fit) { v.x = Math.max(-mx, Math.min(mx, v.x)); v.y = Math.max(-my, Math.min(my, v.y)) }
    el.classList.toggle('glide', glide)
    el.style.width = `${v.w * v.z}px`
    el.style.height = `${v.h * v.z}px`
    el.style.transform = `translate(-50%, -50%) translate(${v.x}px, ${v.y}px)`
    r.dataset.free = v.fit ? '' : 'yes'
    told(v.z)
  }
  /** Zoom so that what is under `p` stays there. */
  const zoom = (by: number, p?: { x: number; y: number }, glide = !p) => {
    const lo = least()
    const z = Math.max(lo, Math.min(Math.max(12, lo * 2), v.z * by))
    const r = box.current!.getBoundingClientRect()
    const c = p ? { x: p.x - r.left - r.width / 2, y: p.y - r.top - r.height / 2 } : { x: 0, y: 0 }
    v.x = c.x - ((c.x - v.x) * z) / v.z
    v.y = c.y - ((c.y - v.y) * z) / v.z
    v.z = z
    v.fit = z <= lo * 1.001
    if (v.fit) v.x = v.y = 0
    show(glide)
  }
  const whole = () => zoom(least() / v.z)
  const real = () => zoom(1 / v.z)
  useLayoutEffect(() => {
    const it = { zoom, whole, real }
    if (typeof ref === 'function') ref(it)
    else if (ref) ref.current = it
  })
  useEffect(() => {
    const r = box.current!
    const wheel = (e: WheelEvent) => { e.preventDefault(); if (v.w) zoom(Math.exp(-e.deltaY * (e.deltaMode ? 0.05 : e.ctrlKey ? 0.01 : 0.0022)), { x: e.clientX, y: e.clientY }) }
    const sizes = new ResizeObserver(() => { if (!v.w) return; if (v.fit) { v.z = least(); v.x = v.y = 0 } show() })
    r.addEventListener('wheel', wheel, { passive: false })
    sizes.observe(r)
    return () => { r.removeEventListener('wheel', wheel); sizes.disconnect() }
  }, [])
  const down = (e: React.PointerEvent) => {
    if (e.button) return
    box.current!.setPointerCapture(e.pointerId)
    v.fingers.set(e.pointerId, { x: e.clientX, y: e.clientY })
    v.from = v.fingers.size === 1 ? { x: e.clientX, y: e.clientY, t: performance.now() } : null
    v.moved = false
  }
  const move = (e: React.PointerEvent) => {
    const was = v.fingers.get(e.pointerId)
    if (!was || !v.w) return
    const now = { x: e.clientX, y: e.clientY }
    const other = [...v.fingers].find(([id]) => id !== e.pointerId)?.[1]
    v.fingers.set(e.pointerId, now)
    if (Math.hypot(now.x - (v.from?.x ?? 0), now.y - (v.from?.y ?? 0)) > 5) v.moved = true
    if (other) {
      const far = (a: typeof now) => Math.hypot(a.x - other.x, a.y - other.y)
      return zoom(far(now) / Math.max(1, far(was)), { x: (now.x + other.x) / 2, y: (now.y + other.y) / 2 })
    }
    v.x += now.x - was.x
    v.y += v.fit ? 0 : now.y - was.y
    show()
  }
  const up = (e: React.PointerEvent) => {
    v.fingers.delete(e.pointerId)
    if (v.fingers.size) return
    const [far, from] = [v.x, v.from]
    if (v.fit) {
      v.x = v.y = 0
      // A swipe leads on, a click beside the picture closes.
      if (from && Math.abs(far) > 70) return go(far < 0 ? 1 : -1)
      if (from && !v.moved && !sheet.current!.contains(document.elementFromPoint(e.clientX, e.clientY))) return close()
      show(true)
    }
  }
  return (
    <div ref={box} className="desk" onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={up} onDoubleClick={(e) => (v.fit && least() < 0.98 ? zoom(1 / v.z, { x: e.clientX, y: e.clientY }, true) : v.fit ? zoom(2, { x: e.clientX, y: e.clientY }, true) : whole())}>
      <div ref={sheet} className="sheet-in">
        <img src={it.src} alt={it.name} draggable={false} referrerPolicy="no-referrer" style={partOf(crop)}
          onLoad={(e) => {
            const el = e.currentTarget
            v.w = (el.naturalWidth || 300) * crop[2]
            v.h = (el.naturalHeight || 200) * crop[3]
            v.z = least()
            sized(Math.round(v.w), Math.round(v.h))
            setState('ok')
            show()
          }} onError={() => setState('bad')} />
      </div>
      {state === 'wait' && <i className="spin" role="status" aria-label="Loading" />}
      {state === 'bad' && <p className="broken">This picture can’t be shown.</p>}
    </div>
  )
}

const SHAPES: [string, number | 'own'][] = [['Free', 0], ['As it is', 'own'], ['Square', 1], ['4:3', 4 / 3], ['16:9', 16 / 9], ['3:4', 3 / 4], ['9:16', 9 / 16]]
const HANDLES = [[-1, -1], [0, -1], [1, -1], [1, 0], [1, 1], [0, 1], [-1, 1], [-1, 0]] as [number, number][]

/** The whole picture, with the part that is to show marked on it. */
function Cutter({ it, cut }: { it: Shown; cut: (c: Crop | null) => void }) {
  const box = useRef<HTMLDivElement>(null)
  const sheet = useRef<HTMLDivElement>(null)
  const [n, setN] = useState<{ w: number; h: number } | null>(null)
  const [c, setC] = useState<Crop>(it.crop ?? [0, 0, 1, 1])
  const [shape, setShape] = useState(0)
  const [k, setK] = useState(0)
  useLayoutEffect(() => {
    if (!n) return
    const fit = () => setK(Math.min((box.current!.clientWidth - 48) / n.w, (box.current!.clientHeight - 48) / n.h, 8))
    fit()
    const sizes = new ResizeObserver(fit)
    sizes.observe(box.current!)
    return () => sizes.disconnect()
  }, [n])
  /** Width by height, as parts of the picture. */
  const ratio = (i = shape) => { const r = SHAPES[i][1]; return !r || !n ? 0 : r === 'own' ? 1 : (r * n.h) / n.w }
  const take = (i: number) => {
    setShape(i)
    const a = ratio(i)
    if (!a) return
    // The largest of that shape around the same middle.
    const [mx, my] = [c[0] + c[2] / 2, c[1] + c[3] / 2]
    const w = Math.min(1, a, Math.max(c[2], c[3] * a))
    const h = w / a
    setC([Math.max(0, Math.min(1 - w, mx - w / 2)), Math.max(0, Math.min(1 - h, my - h / 2)), w, h])
  }
  const grab = (e: React.PointerEvent, handle: [number, number] | null) => {
    if (e.button || !n) return
    e.preventDefault()
    e.stopPropagation()
    const el = e.currentTarget as HTMLElement
    el.setPointerCapture(e.pointerId)
    const r = sheet.current!.getBoundingClientRect()
    const at = (p: { clientX: number; clientY: number }) => ({ x: (p.clientX - r.left) / r.width, y: (p.clientY - r.top) / r.height })
    const [from, start] = [c, at(e)]
    // A handle is taken where it is, not pulled to the pointer.
    const edge = handle && { x: from[0] + (from[2] * (handle[0] + 1)) / 2 - start.x, y: from[1] + (from[3] * (handle[1] + 1)) / 2 - start.y }
    const least = { w: Math.min(1, 24 / r.width), h: Math.min(1, 24 / r.height) }
    const move = (p: PointerEvent) => {
      const q = at(p)
      if (handle) return setC(pullCrop(from, handle, { x: q.x + edge!.x, y: q.y + edge!.y }, ratio() || (p.shiftKey ? from[2] / from[3] : 0), least))
      setC([Math.max(0, Math.min(1 - from[2], from[0] + q.x - start.x)), Math.max(0, Math.min(1 - from[3], from[1] + q.y - start.y)), from[2], from[3]])
    }
    el.addEventListener('pointermove', move)
    el.addEventListener('lostpointercapture', () => el.removeEventListener('pointermove', move), { once: true })
  }
  const all = c[2] > 0.999 && c[3] > 0.999
  const done = () => cut(all ? null : c)
  const keys = useRef<(e: KeyboardEvent) => void>(() => {})
  keys.current = (e) => {
    if (e.key === 'Enter' && !(e.target as Element).closest?.('button:not([role=radio])')) { e.preventDefault(); return done() }
    const d = ({ ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] } as Record<string, [number, number]>)[e.key]
    if (!d || !n) return
    e.preventDefault()
    const by = e.shiftKey ? 10 : 1
    setC([Math.max(0, Math.min(1 - c[2], c[0] + (d[0] * by) / n.w)), Math.max(0, Math.min(1 - c[3], c[1] + (d[1] * by) / n.h)), c[2], c[3]])
  }
  useEffect(() => {
    const on = (e: KeyboardEvent) => keys.current(e)
    addEventListener('keydown', on, true)
    return () => removeEventListener('keydown', on, true)
  }, [])
  return (
    <>
      <div ref={box} className="desk cutting">
        <div ref={sheet} className="sheet-in" style={n ? { width: n.w * k, height: n.h * k, transform: 'translate(-50%, -50%)' } : { opacity: 0 }}>
          <img src={it.src} alt={it.name} draggable={false} referrerPolicy="no-referrer" style={{ width: '100%', height: '100%' }} onLoad={(e) => setN({ w: e.currentTarget.naturalWidth || 300, h: e.currentTarget.naturalHeight || 200 })} />
          {n && <div className="cutout" role="group" aria-label="The part that will show. Arrow keys move it." style={{ left: `${c[0] * 100}%`, top: `${c[1] * 100}%`, width: `${c[2] * 100}%`, height: `${c[3] * 100}%` }} onPointerDown={(e) => grab(e, null)}>
            <i /><i />
            {HANDLES.map(([x, y]) => <b key={`${x} ${y}`} data-x={x} data-y={y} style={{ left: `${(x + 1) * 50}%`, top: `${(y + 1) * 50}%`, cursor: !x ? 'ns-resize' : !y ? 'ew-resize' : x === y ? 'nwse-resize' : 'nesw-resize' }} onPointerDown={(e) => grab(e, [x, y])} />)}
          </div>}
        </div>
      </div>
      <footer>
        <div className="shapes" role="radiogroup" aria-label="Shape">{SHAPES.map(([label], i) => <button type="button" role="radio" aria-checked={i === shape} key={label} onClick={() => take(i)}>{label}</button>)}</div>
        {n && <small>{Math.round(n.w * c[2])} × {Math.round(n.h * c[3])}</small>}
        <Button kind="quiet" disabled={all} onClick={() => { setShape(0); setC([0, 0, 1, 1]) }}>Whole picture</Button>
        <Button kind="main" onClick={done}>Apply</Button>
      </footer>
    </>
  )
}
