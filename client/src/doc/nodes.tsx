import { createRoot, type Root } from 'react-dom/client'
import type { Node } from 'prosemirror-model'
import type { NodeView, NodeViewConstructor } from 'prosemirror-view'
import { cleanCrop } from '../../../shared/body.ts'
import { view as look, type Shown } from '../lib/media.ts'
import { IconButton } from '../ui/kit.tsx'
import { Player } from '../ui/Player.tsx'
import { TextSelection } from 'prosemirror-state'
import { placeOf } from '../../../shared/model.ts'
import { docs } from '../lib/docs.ts'
import { callPlace, followLink } from '../lib/links.ts'
import { homeId, openScene, sceneOf } from '../lib/session.ts'
import { onPreview, world } from '../lib/world.ts'
import { Element } from './Element.tsx'

/** Pictures, Rift elements and columns in the editor, with grips to resize them by. */
type GetPos = () => number | undefined
type View = Parameters<NodeViewConstructor>[1]

/** Drag a grip. `move` hears how far, `end` that it is over. */
function pull(grip: HTMLElement, start: () => (dx: number) => void, end: () => void) {
  grip.addEventListener('pointerdown', (e) => {
    e.preventDefault()
    e.stopPropagation()
    const move = start()
    grip.setPointerCapture(e.pointerId)
    document.documentElement.dataset.sizing = ''
    const on = (p: PointerEvent) => move(p.clientX - e.clientX)
    const off = () => { grip.removeEventListener('pointermove', on); delete document.documentElement.dataset.sizing; end() }
    grip.addEventListener('pointermove', on)
    grip.addEventListener('lostpointercapture', off, { once: true })
  })
}
const grip = (className: string, label: string) => { const g = Object.assign(document.createElement('i'), { className, contentEditable: 'false' }); g.setAttribute('aria-hidden', 'true'); g.dataset.tip = label; return g }
const setAttrs = (view: View, getPos: GetPos, more: object) => {
  const pos = getPos()
  const now = pos === undefined ? null : view.state.doc.nodeAt(pos)
  if (now) view.dispatch(view.state.tr.setNodeMarkup(pos!, null, { ...now.attrs, ...more }))
}

/** Something shown in place becomes a plain link to it again. */
export function asLink(view: View, pos: number) {
  const n = view.state.doc.nodeAt(pos)
  if (!n?.attrs.href) return
  const { nodes } = view.state.schema
  const tr = view.state.tr.replaceWith(pos, pos + n.nodeSize, nodes.paragraph.create(null, nodes.place.create({ href: n.attrs.href })))
  view.dispatch(tr.setSelection(TextSelection.near(tr.doc.resolve(pos + 2))))
  view.focus()
}

/** A box whose width is a part of the line it is in. */
function sized(box: HTMLElement, view: View, getPos: GetPos) {
  const g = grip('widen', 'Drag to resize')
  let width: number | null = null
  pull(g, () => {
    const all = box.parentElement!.clientWidth
    const from = box.getBoundingClientRect().width
    return (dx) => { width = Math.max(10, Math.min(100, Math.round(((from + dx) / all) * 100))); box.style.width = `${width}%`; box.dataset.size = `${width}%` }
  }, () => { delete box.dataset.size; if (width !== null) setAttrs(view, getPos, { width: width === 100 && box.classList.contains('embed') ? null : width }) })
  return g
}

const embed = (edit: boolean): NodeViewConstructor => (node, view, getPos) => {
  const dom = Object.assign(document.createElement('div'), { className: 'embed', contentEditable: 'false' })
  const inner = document.createElement('div')
  dom.append(inner)
  const root = createRoot(inner)
  const show = (n: Node) => {
    dom.style.width = n.attrs.width ? `${n.attrs.width}%` : ''
    root.render(<Element href={n.attrs.href} edit={edit} found={(href) => setAttrs(view, getPos, { href })} drop={() => { const pos = getPos(); if (pos !== undefined) { view.dispatch(view.state.tr.delete(pos, pos + node.nodeSize)); view.focus() } }} link={() => { const pos = getPos(); if (pos !== undefined) asLink(view, pos) }} />)
  }
  show(node)
  if (edit) dom.append(sized(dom, view, getPos))
  return {
    dom,
    update(n) { if (n.type !== node.type) return false; node = n; show(n); return true },
    selectNode: () => dom.classList.add('picked'),
    deselectNode: () => dom.classList.remove('picked'),
    stopEvent: (e) => e.type !== 'dragover' && e.type !== 'drop' && (/^(key|input|paste|copy|cut|composition|focus)/.test(e.type) || !!(e.target as HTMLElement).closest('textarea, input, button, .widen')),
    ignoreMutation: () => true,
    destroy: () => void setTimeout(() => root.unmount()),
  }
}

/** Everything there is to look at in this doc, and the place to go on from. */
function lookAt(view: View, pos: number, edit: boolean, cutting = false) {
  const list: Shown[] = []
  let at = ''
  view.state.doc.descendants((n, p) => {
    if (n.type.name !== 'media') return
    const { src, kind, alt, poster, crop } = n.attrs
    const key = `${list.length}`
    if (p === pos) at = key
    list.push({ key, src, film: kind === 'video', name: alt ?? '', ...(poster && { poster }), crop: cleanCrop(crop), ...(edit && kind !== 'video' && { cut: (c) => {
      // Others may have written above it meanwhile, so it is looked for again by what it shows and its turn among the same.
      let turn = list.slice(0, +key).filter((x) => x.src === src).length
      view.state.doc.descendants((m, q) => { if (m.type.name === 'media' && m.attrs.src === src && turn-- === 0) view.dispatch(view.state.tr.setNodeMarkup(q, null, { ...m.attrs, crop: c?.join() ?? null })) })
    } }) })
  })
  look(list, at, cutting)
}

/** Where the links on screen are in their doc. */
export const placed = new WeakMap<Element, GetPos>()
/** A link by the name of what it leads to, which stays right when that is renamed, and says nothing to those who can't open it. */
const place: NodeViewConstructor = (node, view, getPos) => {
  const dom = Object.assign(document.createElement('a'), { contentEditable: 'false', draggable: false })
  placed.set(dom, getPos)
  const p = placeOf(node.attrs.href)
  const module = p?.module ?? homeId()
  // One's own home isn't in the miniatures, so it is opened for as long as something needs its name.
  const s = p?.object && module === homeId() && module ? sceneOf(module) : openScene(module)
  if (s) s.kept++
  const show = () => {
    const { name, state } = callPlace(node.attrs.href)
    if (dom.textContent !== name) dom.textContent = name
    dom.className = `rift ${state}`
  }
  dom.href = dom.dataset.place = node.attrs.href
  // While writing, a click only picks a link. There is nothing to be done with a closed one but to ask, so that needs no detour.
  dom.addEventListener('click', (e) => { if (view.editable && !e.ctrlKey && !e.metaKey && callPlace(node.attrs.href).state === 'shut') followLink(node.attrs.href) })
  show()
  const off = [onPreview(show), world.on(show), docs.on(show), s?.on(show)]
  return {
    dom,
    selectNode: () => dom.classList.add('picked'),
    deselectNode: () => dom.classList.remove('picked'),
    ignoreMutation: () => true,
    destroy: () => { for (const f of off) f?.(); if (s) s.kept-- },
  }
}

const media = (edit: boolean): NodeViewConstructor => (node, view, getPos) => {
  const dom = Object.assign(document.createElement('span'), { className: 'media', contentEditable: 'false' })
  const film = node.attrs.kind === 'video'
  const open = (cutting = false) => { const pos = getPos(); if (pos !== undefined) lookAt(view, pos, edit, cutting) }
  const inner = Object.assign(document.createElement('span'), { className: film ? 'player-in' : 'cut-in' })
  dom.append(inner)
  const img = film ? null : document.createElement('img')
  const roots: Root[] = []
  const at = (el: HTMLElement) => { const r = createRoot(el); roots.push(r); return r }
  const player = film ? at(inner) : null
  /** A cropped picture shows through a window with the shape of its part. */
  const fit = () => {
    if (!img?.naturalWidth) return
    const [x, y, w, h] = cleanCrop(node.attrs.crop) ?? [0, 0, 1, 1]
    const whole = w === 1 && h === 1
    inner.style.cssText = whole ? '' : `width:${img.naturalWidth * w}px;aspect-ratio:${img.naturalWidth * w}/${img.naturalHeight * h}`
    img.style.cssText = whole ? '' : `position:absolute;max-width:none;width:${100 / w}%;height:${100 / h}%;left:${(-x / w) * 100}%;top:${(-y / h) * 100}%`
  }
  if (img) {
    Object.assign(img, { loading: 'lazy', decoding: 'async', referrerPolicy: 'no-referrer', draggable: false })
    img.addEventListener('error', () => dom.classList.add('gone'))
    img.addEventListener('load', () => { dom.classList.remove('gone'); fit() })
    inner.append(img)
    dom.addEventListener(edit ? 'dblclick' : 'click', (e) => { if (!(e.target as HTMLElement).closest('.widen, .media-bar')) open() })
    // Its buttons come with the first pointer over it.
    dom.addEventListener('pointerenter', () => {
      const bar = Object.assign(document.createElement('span'), { className: 'media-bar' })
      dom.append(bar)
      at(bar).render(<><IconButton icon="grow" label="Look closer" size={16} onClick={() => open()} />{edit && <IconButton icon="crop" label="Crop" size={16} onClick={() => open(true)} />}</>)
    }, { once: true })
  }
  let ratio = ''
  const show = (n: Node) => {
    const { src, alt, title, poster, width } = n.attrs
    if (img) {
      if (img.getAttribute('src') !== src) img.setAttribute('src', src)
      img.alt = alt ?? ''
      fit()
    } else {
      player!.render(<Player key={src} src={src} poster={poster ?? undefined} name={alt ?? ''} extra={<IconButton icon="grow" label="Watch it large" onClick={() => open()} />} />)
      // It takes the shape of its still, so that nothing moves once the video is there.
      if (poster && poster !== ratio) { ratio = poster; const p = new Image(); p.onload = () => { dom.style.aspectRatio = `${p.naturalWidth} / ${p.naturalHeight}`; if (p.naturalHeight > p.naturalWidth && !node.attrs.width) dom.style.width = '50%' }; p.src = poster }
      else if (!poster) inner.addEventListener('loadedmetadata', (e) => { const v = e.target as HTMLVideoElement; if (v.videoWidth) dom.style.aspectRatio = `${v.videoWidth} / ${v.videoHeight}` }, { capture: true, once: true })
    }
    dom.title = title ?? ''
    dom.dataset.alt = alt || (film ? 'Video' : 'Picture')
    dom.style.width = width ? `${width}%` : ''
  }
  if (film) dom.classList.add('reeled')
  show(node)
  if (edit) dom.append(sized(dom, view, getPos))
  return {
    dom,
    update(n) { if (n.type !== node.type || n.attrs.kind !== node.attrs.kind) return false; node = n; show(n); return true },
    selectNode: () => dom.classList.add('picked'),
    deselectNode: () => dom.classList.remove('picked'),
    stopEvent: (e) => {
      const el = e.target as HTMLElement
      return !!el.closest('.widen, .media-bar') || (film && !!el.closest('.player') && /^(pointer|mouse|click|dblclick|key|touch|focus)/.test(e.type))
    },
    ignoreMutation: () => true,
    destroy: () => void setTimeout(() => { for (const r of roots) r.unmount() }),
  }
}

const columns = (edit: boolean): NodeViewConstructor => (node, view, getPos): NodeView => {
  const dom = Object.assign(document.createElement('div'), { className: 'cols' })
  const contentDOM = Object.assign(document.createElement('div'), { className: 'cols-in' })
  dom.append(contentDOM)
  let grips: HTMLElement[] = []
  const place = (w: number[]) => {
    const all = w.reduce((a, b) => a + b, 0)
    let sum = 0
    grips.forEach((g, i) => { sum += w[i]; g.style.left = `calc((100% - ${w.length - 1} * var(--gap)) * ${sum / all} + ${i + 0.5} * var(--gap))` })
  }
  const widths = () => node.content.content.map((c) => c.attrs.width as number)
  const show = () => {
    if (!edit) return
    if (grips.length !== node.childCount - 1) {
      for (const g of grips) g.remove()
      grips = Array.from({ length: node.childCount - 1 }, (_, i) => {
        const g = grip('between', 'Drag to change the columns')
        let now = widths()
        pull(g, () => {
          const from = widths()
          const all = from.reduce((a, b) => a + b, 0)
          const room = contentDOM.clientWidth
          return (dx) => {
            const by = Math.max(12 - from[i], Math.min(from[i + 1] - 12, Math.round((dx / room) * all)))
            now = from.map((w, j) => (j === i ? w + by : j === i + 1 ? w - by : w))
            place(now)
            now.forEach((w, j) => { (contentDOM.children[j] as HTMLElement).style.flexGrow = String(w) })
          }
        }, () => {
          const pos = getPos()
          if (pos === undefined || JSON.stringify(now) === JSON.stringify(widths())) return
          const tr = view.state.tr
          let at = pos + 1
          node.forEach((c, _o, j) => { tr.setNodeMarkup(at, null, { width: now[j] }); at += c.nodeSize })
          view.dispatch(tr)
        })
        return g
      })
      dom.append(...grips)
    }
    place(widths())
  }
  show()
  return {
    dom, contentDOM,
    update(n) { if (n.type !== node.type) return false; node = n; show(); return true },
    stopEvent: (e) => grips.includes(e.target as HTMLElement),
    ignoreMutation: (m) => m.type !== 'selection' && (!contentDOM.contains(m.target) || (m.type === 'attributes' && m.target.parentNode === contentDOM)),
  }
}

export const nodeViews = (edit: boolean): Record<string, NodeViewConstructor> => ({ embed: embed(edit), place, media: media(edit), columns: columns(edit) })
