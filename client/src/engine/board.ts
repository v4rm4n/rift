import { arrange } from './arrange.ts'
import { newId, newSeed, DEFAULTS, type Anchor, type ChartKind, type Dash, type FillStyle, type FontName, type Head, type Obj, type ObjType } from '../../../shared/model.ts'
import { Store } from '../lib/store.ts'
import { mod, onPreview, preview, world } from '../lib/world.ts'
import {
  anchorAt, bounds, boundsOf, boxOf, clamp, corners, dist, grow, hit, holds, lerp, meets, mid, outline, route, simplify, toScreen, toWorld, turn, within,
  type Box, type Cam, type Pt,
} from './geom.ts'
import { Laser } from './laser.ts'
import { onImage } from './images.ts'
import { drawScene, fitWindow, labelColour, moving, onPlay, resetMoving } from './paint.ts'
import { Scene, type Patch, type Peer } from './scene.ts'
import {
  boxAt, cellAt, cellBox, cellKey, cellText, drop, fillCells, gridOf, holding, inkBox, insert, isCells, isGrid, makeCells, nextCell, pinned, readCells,
  retrack, sample, scrollBy, settle, showCell, stretch, WIDE, type Spot,
} from './table.ts'
import { FONTS, LEADING, fitText, labelWidth, layout } from './text.ts'
import { ground, paint, readable, theme } from './theme.ts'

export type Tool = 'select' | 'hand' | 'rect' | 'ellipse' | 'diamond' | 'link' | 'line' | 'pencil' | 'text' | 'note' | 'image' | 'eraser' | 'laser' | 'module'

export type Style = {
  stroke: string; fill: string; fillStyle: FillStyle; width: number; dash: Dash; rough: number; round: boolean; opacity: number
  font: FontName; size: number; align: Obj['align']; headA: Head; headB: Head; route: Obj['route']
}
const START: Style = {
  stroke: 'ink', fill: 'none', fillStyle: 'hachure', width: 2, dash: 'solid', rough: 1, round: true, opacity: 100,
  font: 'doodle', size: 22, align: 'center', headA: 'none', headB: 'arrow', route: 'curve',
}

/** Things on their way from one module to another, held at `grab`. */
export type Load = { scene: Scene; ids: string[]; grab: Pt }
/** How things move between levels. The sign-in page has none of this. */
export type Levels = {
  /** Why these can't go there, or null when they can. */
  bars(load: Load, to: string): string | null
  /** Travel there, with whatever is being carried. */
  go(to: string, card?: Obj): void
  /** Put them down there, moved by `by`, or on a free spot. */
  drop(load: Load, to: string, by: { dx: number; dy: number } | null): void
  refuse(why: string): void
}

export type Host = {
  levels?: Levels
  /** Make a new module here and return nothing; its card appears once the server has it. */
  makeModule(box: Box): void
  open(o: Obj, how: 'click' | 'zoom'): void
  leave(how: 'key' | 'zoom'): void
  removeObjects(objects: Obj[]): void
  pickImage(at: Pt): void
  copyObjects(objects: Obj[], move: { dx: number; dy: number }): Promise<string[]>
  undo(): void
  redo(): void
  menu(at: Pt, target: Obj | null): void
  comment(o: Obj): void
  say?(text: string): void
  /** Put objects in the plan. */
  task?(objects: Obj[]): void
  /** Open a link, and say where it leads. The sign-in page has no links. */
  follow?(href: string): void
  whither?(href: string): string
  link?(ids: string[]): void
  /** Look at the numbers behind a chart. */
  sheet?(o: Obj): void
  /** Pictures and videos: look at one up close, and play one in its place. */
  look?(o: Obj): void
  play?(o: Obj): void
  /** Riftdocs: open one, and what is dragged onto the open one. `show` puts it there in place, rather than as a link. */
  doc?: { open(o: Obj): void; over(at: Pt | null): void; take(ids: string[], at: Pt, show: boolean): void }
  /** Only on the sign-in page, where there is no selecting: what pressing something does, and how the pointer looks over it. */
  press?(p: Pt, o: Obj | null, touch: boolean): ((p: Pt) => Record<string, Patch>) | 'cell' | 'done' | null
  hint?(p: Pt, o: Obj | null): string | null
}

type Drag =
  | { t: 'pan'; at: Pt; cam: Cam; pick?: Obj }
  | { t: 'maybe'; at: Pt; world: Pt; target: Obj | null; add: boolean; cell?: boolean }
  | { t: 'marquee'; from: Pt; to: Pt; keep: string[] }
  | { t: 'move'; from: Pt; start: Obj[]; box: Box; lines: { x: number[]; y: number[] }; copy: boolean; dx: number; dy: number }
  | { t: 'size'; handle: number; start: Obj[]; box: Box }
  | { t: 'turn'; start: Obj; from: number }
  | { t: 'end'; which: 'a' | 'b' | 'mid'; start: Obj }
  | { t: 'shape'; from: Pt; o: Obj }
  | { t: 'link'; from: Pt; o: Obj }
  | { t: 'ink'; o: Obj; pts: number[]; pen: boolean }
  | { t: 'erase'; ids: Set<string>; last: Pt }
  | { t: 'module'; from: Pt; to: Pt }
  | { t: 'laser' }
  | { t: 'pull'; to: (p: Pt) => Record<string, Patch>; last?: Record<string, Patch> }
  | { t: 'follow'; at: Pt; world: Pt; o: Obj; badge: boolean; add: boolean }
  | { t: 'carry'; load: Load; list: Obj[]; z: number; let: PointerEvent | null }

/** What a drag is held over: a module's card, or a name in the path or the tree. */
type Aim = { to: string; why: string | null; card?: Obj; el?: HTMLElement; since: number; p: Pt; done: boolean }
/** How long to hold still before travelling along, and when to start showing it. */
const [HOLD, SHOW] = [900, 180]

const HANDLES = [[0, 0], [0.5, 0], [1, 0], [1, 0.5], [1, 1], [0.5, 1], [0, 1], [0, 0.5]] as const
const MIN_ZOOM = 0.06
const MAX_ZOOM = 12
const ease = (t: number) => (t < 0.5 ? 4 * t ** 3 : 1 - (-2 * t + 2) ** 3 / 2)

export class Board {
  readonly ui = new Store({
    tool: 'select' as Tool,
    sel: [] as string[],
    style: START,
    zoom: 1,
    editing: null as string | null,
    /** Bumped whenever the scene changes, so panels refresh. */
    tick: 0,
    busy: false,
    /** The table or checklist under the pointer. */
    near: null as string | null,
    /** The chart under the pointer, and where in it. */
    chart: null as { id: string; at: Pt; q: Pt } | null,
  })
  scene: Scene
  cam: Cam = { x: 0, y: 0, z: 1 }
  canEdit = true
  calm = false
  /** Things line up with each other while being moved. Holding Ctrl does the opposite. */
  snapping = true
  grid: 'dots' | 'lines' | 'none' = 'dots'
  /** The sign-in page: no menus or panels, and pressing a module card opens it whatever the tool. */
  plain = false
  /** While set, pressing only picks: it is told what was clicked. Dragging moves the canvas, and module cards open. */
  picking: ((o: Obj) => void) | null = null
  /** Draws under a scene, in place of the grid. */
  backdrop: ((g: CanvasRenderingContext2D, s: Scene, now: number, pointer: Pt) => void) | null = null
  /** Draws moving things over a scene, in its own coordinates. Returns true to keep moving. */
  decor: ((g: CanvasRenderingContext2D, s: Scene, now: number, pointer: Pt) => boolean) | null = null
  private decorated = false
  /** Called after each drawn frame, to keep page elements in place over the drawing. */
  /** Called after every frame, for page elements that follow the drawing. */
  frames = new Set<() => void>()

  private host: Host
  private root: HTMLElement
  private canvas = document.createElement('canvas')
  private top = document.createElement('canvas')
  private g: CanvasRenderingContext2D
  private h: CanvasRenderingContext2D
  private spare: HTMLCanvasElement | null = null
  private w = 1
  private ht = 1
  private dpr = 1
  private raf = 0
  private then = 0
  private unscene: () => void = () => {}
  private off: (() => void)[] = []

  private drag: Drag | null = null
  private pointers = new Map<number, Pt>()
  private pinch: { d: number; c: Pt } | null = null
  private pointer: Pt = { x: 0, y: 0 }
  private space = false
  private hover: Obj | null = null
  private snaps: { x: number[]; y: number[] } | null = null
  private fly: { from: Cam; to: Cam; t: number; ms: number; done?: () => void } | null = null
  private dive: null | { outer: Scene; card: Obj; inner: Scene; into: boolean; from: Cam; to: Cam; end: number; t: number; ms: number; done: () => void } = null
  private area: HTMLTextAreaElement | null = null
  private cursors = new Map<number, Pt>()
  private lastClick = { at: 0, p: { x: 0, y: 0 } }

  constructor(root: HTMLElement, scene: Scene, host: Host) {
    this.root = root
    this.scene = scene
    this.host = host
    for (const c of [this.canvas, this.top]) {
      c.className = 'board-canvas'
      root.append(c)
    }
    this.g = this.canvas.getContext('2d', { alpha: false })!
    this.h = this.top.getContext('2d')!
    const ro = new ResizeObserver(() => this.resize())
    ro.observe(root)
    const on = <K extends keyof HTMLElementEventMap>(el: HTMLElement | Window, type: K, fn: (e: HTMLElementEventMap[K]) => void, opt?: AddEventListenerOptions) => {
      el.addEventListener(type, fn as EventListener, opt)
      this.off.push(() => el.removeEventListener(type, fn as EventListener, opt))
    }
    on(this.top, 'pointerdown', (e) => this.down(e))
    on(this.top, 'pointermove', (e) => this.move(e))
    on(this.top, 'pointerup', (e) => this.up(e))
    on(this.top, 'pointercancel', (e) => this.up(e, true))
    on(this.top, 'pointerleave', (e) => {
      if (!(e.relatedTarget as HTMLElement | null)?.closest?.('.edges')) this.ui.set({ near: null })
      this.ui.set({ chart: null })
      this.scene.point(null); this.unlase(); this.hover = this.pointed = null; this.redraw()
    })
    on(this.top, 'wheel', (e) => this.wheel(e), { passive: false })
    on(this.top, 'contextmenu', (e) => { e.preventDefault(); this.context(e) })
    on(window, 'keydown', (e) => this.key(e))
    on(window, 'keyup', (e) => { if (e.code === 'Space') { this.space = false; this.cursor() } })
    on(window, 'blur', () => { this.space = false })
    this.off.push(() => ro.disconnect(), onImage(this.redraw), onPreview(this.redraw))
    this.attach()
    this.resize()
  }

  destroy() {
    this.finishText()
    cancelAnimationFrame(this.raf)
    this.raf = -1
    this.unscene()
    for (const f of this.off) f()
    this.canvas.remove()
    this.top.remove()
  }

  private attach() {
    this.scene.onBeam = (client, color, pts) => { if (pts) this.laser.add(client, color, pts, 60); else this.laser.end(client); this.redraw() }
    this.scene.show(true)
    this.unscene = this.scene.on(() => {
      const sel = this.ui.get().sel
      const left = sel.filter((id) => this.scene.get(id))
      if (left.length !== sel.length) this.select(left)
      this.ui.set((u) => ({ tick: u.tick + 1 }))
      this.redraw()
    })
  }
  private swap(scene: Scene, cam: Cam) {
    this.finishText()
    this.unscene()
    this.scene.live(null)
    this.scene.onBeam = null
    this.scene.show(false)
    this.laser.clear()
    this.scene = scene
    this.cam = cam
    if (this.drag?.t !== 'carry') this.drag = null
    this.aim(null)
    this.cursors.clear()
    this.hover = this.pointed = null
    this.flashed = null
    this.attach()
    this.ui.set((u) => ({ sel: [], tick: u.tick + 1, zoom: cam.z }))
    this.scene.select([])
    this.redraw()
  }

  private resize() {
    const r = this.root.getBoundingClientRect()
    this.w = Math.max(1, r.width)
    this.ht = Math.max(1, r.height)
    this.dpr = Math.min(2, devicePixelRatio || 1)
    for (const c of [this.canvas, this.top]) {
      c.width = Math.round(this.w * this.dpr)
      c.height = Math.round(this.ht * this.dpr)
    }
    this.frame(performance.now())
  }

  // ── Frame loop ─────────────────────────────────────────────────────────────

  redraw = () => { if (!this.raf) this.raf = requestAnimationFrame(this.frame) }

  private frame = (now: number) => {
    if (this.raf === -1) return
    this.raf = 0
    const dt = Math.min(64, now - this.then)
    this.then = now
    let again = this.scene.step(dt, this.calm)
    if (this.drag?.t === 'carry' && this.drag.let && !this.dive) this.up(this.drag.let)
    if (this.dive) { this.drawDive(now, dt); for (const f of this.frames) f(); this.redraw(); return }
    if (this.fly) {
      const f = this.fly
      f.t = Math.min(1, f.t + dt / f.ms)
      this.cam = between(f.from, f.to, ease(f.t), this.w, this.ht)
      this.ui.set({ zoom: this.cam.z })
      if (f.t >= 1) { this.fly = null; f.done?.() }
      again = true
    }
    if (this.aimed && !this.aimed.why && !this.aimed.done) {
      again = true
      if (performance.now() - this.aimed.since > HOLD) this.held()
    }
    resetMoving()
    this.drawBoard(this.g, this.scene, this.cam, now)
    again = this.drawTop(dt) || again
    this.placeText()
    for (const f of this.frames) f()
    if (again || moving || this.decorated) this.redraw()
  }

  private drawBoard(g: CanvasRenderingContext2D, s: Scene, cam: Cam, now: number) {
    const d = this.dpr
    g.setTransform(d, 0, 0, d, 0, 0)
    g.globalAlpha = 1
    g.fillStyle = ground(s.background)
    g.fillRect(0, 0, this.w, this.ht)
    if (this.backdrop) {
      g.setTransform(d * cam.z, 0, 0, d * cam.z, -cam.x * cam.z * d, -cam.y * cam.z * d)
      this.backdrop(g, s, now, toWorld(this.pointer, cam))
      g.setTransform(d, 0, 0, d, 0, 0)
    } else this.drawGrid(g, cam)
    const erasing = this.drag?.t === 'erase' && s === this.scene ? this.drag.ids : null
    drawScene(g, {
      objects: s.frame(), find: s.drawn, scale: s.scale, editing: this.ui.get().editing, cell: this.cell && cellKey(this.cell), now,
      alpha: erasing ? (o) => s.alpha(o) * (erasing.has(o.id) ? 0.2 : 1) : s.alpha,
    }, cam, { w: this.w, h: this.ht }, new DOMMatrix([d, 0, 0, d, 0, 0]))
    if (!this.decor) return
    g.setTransform(d * cam.z, 0, 0, d * cam.z, -cam.x * cam.z * d, -cam.y * cam.z * d)
    g.globalAlpha = 1
    this.decorated = this.decor(g, s, now, toWorld(this.pointer, cam))
  }

  private drawGrid(g: CanvasRenderingContext2D, cam: Cam) {
    if (this.grid === 'none') return
    let step = 24
    while (step * cam.z < 16) step *= 4
    while (step * cam.z > 90) step /= 4
    const s = step * cam.z
    const [ox, oy] = [-(((cam.x * cam.z) % s) + s) % s, -(((cam.y * cam.z) % s) + s) % s]
    g.globalAlpha = theme().dark ? 0.2 : 0.17
    g.fillStyle = paint('ink')
    if (this.grid === 'dots') for (let y = oy; y < this.ht + s; y += s) for (let x = ox; x < this.w + s; x += s) g.fillRect(x - 0.75, y - 0.75, 1.5, 1.5)
    else {
      g.globalAlpha *= 0.5
      for (let x = ox; x < this.w; x += s) g.fillRect(x, 0, 1, this.ht)
      for (let y = oy; y < this.ht; y += s) g.fillRect(0, y, this.w, 1)
    }
    g.globalAlpha = 1
  }

  // ── Camera ─────────────────────────────────────────────────────────────────

  size = () => ({ w: this.w, h: this.ht })
  centre = (): Pt => toWorld({ x: this.w / 2, y: this.ht / 2 }, this.cam)
  /** A camera that shows a box comfortably. */
  framing(b: Box, max = 1, pad = 90): Cam {
    const z = clamp(Math.min((this.w - pad * 2) / b.w, (this.ht - pad * 2) / b.h), MIN_ZOOM * 1.5, max)
    const c = mid(b)
    return { z, x: c.x - this.w / 2 / z, y: c.y - this.ht / 2 / z }
  }
  home(): Cam {
    const s = this.scene
    const b = boundsOf(s.all().filter((o) => s.presence(o) > 0 && s.lit(o)), s.drawn)
    return b ? this.framing(b) : { x: -this.w / 2, y: -this.ht / 2, z: 1 }
  }
  /** The view being shown, or flown to. */
  get bound() { return this.fly?.to ?? this.cam }
  jump(cam: Cam) { this.fly = null; this.cam = cam; this.ui.set({ zoom: cam.z }); this.redraw() }
  flyTo(to: Cam, ms = 420, done?: () => void) {
    if (this.calm) { this.jump(to); done?.(); return }
    this.then = performance.now()
    this.fly = { from: this.cam, to, t: 0, ms, done }
    this.redraw()
  }
  fit = () => this.flyTo(this.home())
  zoomTo(z: number, at: Pt = { x: this.w / 2, y: this.ht / 2 }, smooth = true) {
    z = clamp(z, MIN_ZOOM, MAX_ZOOM)
    const p = toWorld(at, this.cam)
    const to = { z, x: p.x - at.x / z, y: p.y - at.y / z }
    if (smooth) this.flyTo(to, 220)
    else this.jump(to)
  }

  wheel(e: WheelEvent) {
    e.preventDefault()
    if (this.dive) return
    const at = this.local(e)
    if (e.ctrlKey || e.metaKey) {
      const by = Math.exp(clamp(-e.deltaY * (e.deltaMode ? 0.05 : Math.abs(e.deltaY) > 40 ? 0.0022 : 0.01), -0.5, 0.5))
      this.zoomBy(by, at)
    } else {
      const k = e.deltaMode ? 24 : 1
      const [dx, dy] = e.shiftKey && !e.deltaX ? [e.deltaY, 0] : [e.deltaX, e.deltaY]
      if (this.scrollFrame(at, (dx * k) / this.cam.z, (dy * k) / this.cam.z)) return
      this.jump({ ...this.cam, x: this.cam.x + (dx * k) / this.cam.z, y: this.cam.y + (dy * k) / this.cam.z })
    }
  }
  /** The wheel scrolls inside a framed table or checklist while it is selected. */
  private scrollFrame(at: Pt, dx: number, dy: number): boolean {
    const o = this.chosen()[0]
    if (!o?.framed || !isGrid(o) || this.ui.get().sel.length > 1 || !within(turn(toWorld(at, this.cam), mid(o), -o.angle), o)) return false
    const g = gridOf(o)
    if (Math.abs(dy) > Math.abs(dx) ? g.h <= o.h + 1 : g.w <= o.w + 1) return false
    if (scrollBy(o, dx, dy)) { this.finishText(); this.ui.set((u) => ({ tick: u.tick + 1 })); this.redraw() }
    return true
  }
  /** Zooming keeps going through module walls: far enough in dives, far enough out surfaces. */
  private zoomBy(by: number, at: Pt) {
    const z = this.cam.z * by
    this.zoomTo(z, at, false)
    if (this.drag) return
    if (by > 1) {
      const c = this.centre()
      const card = this.scene.all().findLast((o) => o.type === 'module' && !o.angle && this.scene.usable(o) && within(c, o))
      if (card && card.w * this.cam.z > this.w * 0.94 && card.h * this.cam.z > this.ht * 0.94) this.host.open(card, 'zoom')
    } else if (by < 1 && z <= MIN_ZOOM) this.host.leave('zoom')
  }

  // ── Moving between modules ─────────────────────────────────────────────────

  /** The camera inside a module that shows exactly what its card's window shows from outside. */
  private through(card: Obj, cam: Cam): Cam {
    const f = fitWindow(card, preview(card.module!))
    return { z: cam.z * f.k, x: f.b.x + (cam.x - f.r.x) / f.k, y: f.b.y + (cam.y - f.r.y) / f.k }
  }
  private back(card: Obj, cam: Cam): Cam {
    const f = fitWindow(card, preview(card.module!))
    return { z: cam.z / f.k, x: f.r.x + (cam.x - f.b.x) * f.k, y: f.r.y + (cam.y - f.b.y) * f.k }
  }
  /** Fly through a card into the module behind it, as one continuous zoom. */
  enter(card: Obj, inner: Scene, to: Cam | null, done: () => void) {
    const end = to ?? this.through(card, this.cam)
    if (this.calm || card.angle) { this.swap(inner, to ?? { x: -this.w / 2, y: -this.ht / 2, z: 1 }); if (!to) this.cam = this.home(); return done() }
    this.finishText()
    this.then = performance.now()
    this.dive = {
      outer: this.scene, card, inner, into: true, from: this.cam, to: this.back(card, end), end: end.z, t: 0, ms: to ? 520 : 160,
      done: () => { this.dive = null; this.swap(inner, end); done() },
    }
    this.redraw()
  }
  exit(card: Obj | undefined, outer: Scene, to: Cam | null, done: () => void) {
    if (this.calm || !card || card.angle) { this.swap(outer, to ?? this.cam); if (!to) this.jump(this.home()); return done() }
    this.finishText()
    this.then = performance.now()
    const from = this.back(card, this.cam)
    const end = to ?? this.framing(grow(card, 40), Math.max(0.35, Math.min(from.z, 1)), 60)
    this.dive = {
      outer, card, inner: this.scene, into: false, from, to: end, end: end.z, t: 0, ms: 520,
      done: () => { this.dive = null; this.swap(outer, end); done() },
    }
    this.redraw()
  }
  /** Somewhere unrelated: a short fade instead of a flight. */
  switchTo(scene: Scene, cam: Cam | null) {
    if (!this.calm) this.root.animate([{ opacity: 0.2, transform: 'scale(.985)' }, { opacity: 1, transform: 'none' }], { duration: 220, easing: 'ease-out' })
    this.swap(scene, cam ?? this.cam)
    if (!cam) this.jump(this.home())
  }
  get diving() { return !!this.dive }
  get dragging() { return !!this.drag }

  private drawDive(now: number, dt: number) {
    const d = this.dive!
    d.t = Math.min(1, d.t + dt / d.ms)
    const cam = between(d.from, d.to, ease(d.t), this.w, this.ht)
    d.outer.step(dt, false)
    d.inner.step(dt, false)
    // The inside takes over the whole screen at the deep end of the flight.
    const deep = d.into ? d.t : 1 - d.t
    const blend = clamp((deep - 0.55) / 0.45, 0, 1)
    if (blend < 1) this.drawBoard(this.g, d.outer, cam, now)
    if (blend > 0) {
      if (!this.spare || this.spare.width !== this.canvas.width || this.spare.height !== this.canvas.height) {
        this.spare = document.createElement('canvas')
        this.spare.width = this.canvas.width
        this.spare.height = this.canvas.height
      }
      this.drawBoard(this.spare.getContext('2d', { alpha: false })!, d.inner, this.through(d.card, cam), now)
      this.g.setTransform(1, 0, 0, 1, 0, 0)
      this.g.globalAlpha = blend
      this.g.drawImage(this.spare, 0, 0)
      this.g.globalAlpha = 1
    }
    this.h.setTransform(1, 0, 0, 1, 0, 0)
    this.h.clearRect(0, 0, this.top.width, this.top.height)
    this.drawCarry(dt, now)
    if (d.t >= 1) d.done()
  }

  // ── Selection ──────────────────────────────────────────────────────────────

  select(ids: string[]) {
    this.ui.set({ sel: ids })
    this.scene.select(ids)
    this.redraw()
  }
  chosen = (): Obj[] => this.ui.get().sel.map((id) => this.scene.get(id)).filter((o): o is Obj => !!o)
  private family(o: Obj): string[] {
    return o.group ? this.scene.all().filter((x) => x.group === o.group && this.scene.usable(x)).map((x) => x.id) : [o.id]
  }
  private at(p: Pt): { o: Obj; hollow: boolean } | null {
    const slack = 6 / this.cam.z
    let soft: Obj | null = null
    const all = this.scene.all()
    for (let i = all.length - 1; i >= 0; i--) {
      const o = all[i]
      if (!this.scene.usable(o)) continue
      const k = hit(o, p, slack, this.scene.get)
      if (k === 'solid') return { o, hollow: false }
      if (k === 'hollow' && (!soft || o.w * o.h < soft.w * soft.h)) soft = o
    }
    return soft && { o: soft, hollow: true }
  }
  /** What a connector would attach to here. */
  private target(p: Pt, not?: string): Obj | null {
    const all = this.scene.all()
    let best: Obj | null = null
    for (let i = all.length - 1; i >= 0; i--) {
      const o = all[i]
      if (o.id === not || o.type === 'link' || (o.type === 'draw' && !o.closed) || !this.scene.usable(o)) continue
      if (!within(p, grow(bounds(o, this.scene.get), 10 / this.cam.z)) || !hit(o, p, 10 / this.cam.z, this.scene.get)) continue
      if (!best || (o.w * o.h < best.w * best.h && best.fill === 'none')) best = o
    }
    return best
  }

  // ── Pointer ────────────────────────────────────────────────────────────────

  private local = (e: { clientX: number; clientY: number }): Pt => {
    const r = this.root.getBoundingClientRect()
    return { x: e.clientX - r.left, y: e.clientY - r.top }
  }

  private blank(type: ObjType, p: Pt, more: Patch = {}): Obj {
    const s = this.ui.get().style
    return {
      ...DEFAULTS, id: newId(), type, seed: newSeed(), z: this.scene.above(), x: p.x, y: p.y, w: 1, h: 1,
      stroke: s.stroke, fill: s.fill, fillStyle: s.fillStyle, width: s.width, dash: s.dash, rough: s.rough, round: s.round, opacity: s.opacity,
      font: s.font, size: s.size, align: s.align, ...more,
    }
  }

  private down(e: PointerEvent) {
    this.gliding?.()
    if (this.dive) return
    const at = this.local(e)
    this.pointers.set(e.pointerId, at)
    this.top.setPointerCapture(e.pointerId)
    if (this.area) { this.finishText(); if (this.ui.get().tool === 'text') { this.tool('select'); return } }
    ;(document.activeElement as HTMLElement | null)?.blur?.()
    if (this.pointers.size === 2 && e.pointerType === 'touch') {
      this.cancel()
      const [a, b] = [...this.pointers.values()]
      this.pinch = { d: dist(a, b), c: mid(boxOf([a, b])) }
      return
    }
    if (this.pointers.size > 1) return
    this.fly = null
    const p = toWorld(at, this.cam)
    let { tool } = this.ui.get()
    if (e.button === 1 || this.space || tool === 'hand') { this.drag = { t: 'pan', at, cam: this.cam }; this.cursor(); return }
    if (e.button !== 0) return
    if (this.picking) { this.drag = { t: 'pan', at, cam: this.cam, pick: this.at(p)?.o }; return }
    if (this.plain) {
      const f = this.at(p)
      if (f?.o.type === 'module') return this.host.open(f.o, 'click')
      const act = this.host.press?.(p, f && !f.hollow ? f.o : null, e.pointerType === 'touch')
      if (act === 'cell') { const item = boxAt(f!.o, p); return item ? this.reshape(f!.o, retrack(f!.o, 'r', item, { bold: !f!.o[`r:${item}`]?.[2] })) : this.writeCell(f!.o, cellAt(f!.o, p)) }
      if (act === 'done') return this.redraw()
      if (act) { this.drag = { t: 'pull', to: act }; this.top.style.cursor = 'grabbing'; return }
    }
    if (!this.canEdit && tool !== 'laser') tool = 'select'

    const again = performance.now() - this.lastClick.at < 350 && dist(this.lastClick.p, at) < 8
    this.lastClick = { at: performance.now(), p: at }

    switch (tool) {
      case 'select': return this.pressSelect(e, at, p, again)
      case 'rect': case 'ellipse': case 'diamond': {
        this.drag = { t: 'shape', from: p, o: this.blank(tool, p) }
        break
      }
      case 'module': this.drag = { t: 'module', from: p, to: p }; break
      case 'link': case 'line': {
        const t = this.target(p)
        const s = this.ui.get().style
        const from = t && tool === 'link' ? anchorAt(t, p) : null
        this.drag = {
          t: 'link', from: p,
          o: this.blank('link', p, { fill: 'none', w: 0, h: 0, from, headA: tool === 'line' ? 'none' : s.headA, headB: tool === 'line' ? 'none' : s.headB, route: tool === 'line' ? 'curve' : s.route }),
        }
        break
      }
      case 'pencil': {
        const pen = e.pointerType === 'pen'
        this.drag = { t: 'ink', o: this.blank('draw', p), pts: [p.x, p.y, pen ? e.pressure : 0.5], pen }
        break
      }
      case 'laser': this.drag = { t: 'laser' }; this.lase([e], 2); break
      case 'eraser': this.drag = { t: 'erase', ids: new Set(), last: p }; this.erase(p); break
      case 'text': {
        const o = this.blank('text', p, { fill: 'none', align: 'left', h: this.ui.get().style.size * LEADING })
        o.y -= o.h / 2
        this.tool('select')
        this.write(o, true)
        break
      }
      case 'note': {
        const s = this.ui.get().style
        const o = this.blank('note', { x: p.x - 95, y: p.y - 95 }, { w: 190, h: 190, stroke: 'none', fill: s.fill === 'none' ? 'yellow' : s.fill, rough: 0 })
        this.scene.put([o])
        this.tool('select')
        this.select([o.id])
        this.write(this.scene.get(o.id)!, false)
        break
      }
      case 'image': this.host.pickImage(p); this.tool('select'); break
    }
    this.redraw()
  }

  private pressSelect(e: PointerEvent, at: Pt, p: Pt, again: boolean) {
    const badge = this.badgeAt(at)
    const linked = badge ?? (e.ctrlKey || e.metaKey ? this.at(p)?.o : null)
    if (linked?.href && this.host.follow) { this.drag = { t: 'follow', at, world: p, o: linked, badge: !!badge, add: e.shiftKey }; return }
    const sel = this.chosen()
    if (this.canEdit && sel.length && !e.shiftKey && !again) {
      const grip = this.grip(at, sel)
      if (grip !== null) { this.drag = grip; return }
    }
    const found = this.at(p)
    const item = found && this.canEdit && !e.shiftKey ? boxAt(found.o, p) : null
    if (found && item) return this.reshape(found.o, retrack(found.o, 'r', item, { bold: !found.o[`r:${item}`]?.[2] }))
    if (again && found && !e.shiftKey) {
      if (found.o.type === 'module') return this.host.open(found.o, 'click')
      if (found.o.group && !(sel.length === 1 && sel[0].id === found.o.id)) return this.select([found.o.id])
      if (found.o.type === 'chart') { this.select([found.o.id]); return this.host.sheet?.(found.o) }
      if (found.o.type === 'doc') { this.select([found.o.id]); return this.host.doc?.open(found.o) }
      if (found.o.type === 'image') { this.select([found.o.id]); return this.host.look?.(found.o) }
      if (this.canEdit && isGrid(found.o)) { this.select([found.o.id]); return this.writeCell(found.o, cellAt(found.o, p)) }
      if (this.canEdit && found.o.type !== 'draw') { this.select([found.o.id]); return this.write(found.o, false) }
    }
    if (again && !found && this.canEdit) {
      const o = this.blank('text', p, { fill: 'none', align: 'left', h: this.ui.get().style.size * LEADING })
      o.y -= o.h / 2
      return this.write(o, true)
    }
    this.drag = { t: 'maybe', at, world: p, target: found?.o ?? null, add: e.shiftKey, cell: !!found && !e.shiftKey && sel.length === 1 && sel[0].id === found.o.id && isGrid(found.o) }
    // Pressing an object that isn't selected selects it right away, so it can be dragged in one go.
    if (found && !found.hollow && !this.ui.get().sel.includes(found.o.id)) {
      const ids = this.family(found.o)
      this.select(e.shiftKey ? [...new Set([...this.ui.get().sel, ...ids])] : ids)
      this.drag.add = false
    } else if (found?.hollow && !this.ui.get().sel.includes(found.o.id)) this.drag.target = null
  }

  /** The handle under the pointer, as a ready-to-run drag. */
  private grip(at: Pt, sel: Obj[]): Drag | null {
    const near = (p: Pt, r = 9) => dist(toScreen(p, this.cam), at) <= r
    if (sel.length === 1 && sel[0].type === 'link') {
      const r = route(sel[0], this.scene.get)
      if (near(r.a)) return { t: 'end', which: 'a', start: sel[0] }
      if (near(r.b)) return { t: 'end', which: 'b', start: sel[0] }
      if (near(r.mid)) return { t: 'end', which: 'mid', start: sel[0] }
      return null
    }
    const { box, angle } = this.frameOf(sel)
    if (!box) return null
    if (sel.length === 1 && near(this.knob(box, angle, isGrid(sel[0]) ? 42 : 24), 10)) {
      const c = mid(box)
      const p = toWorld(at, this.cam)
      return { t: 'turn', start: sel[0], from: Math.atan2(p.y - c.y, p.x - c.x) }
    }
    for (const [i, [u, v]] of HANDLES.entries()) {
      if ((sel.length > 1 && i % 2) || this.handled(sel, i)) continue
      if (i % 2 && (i % 4 === 1 ? box.w : box.h) * this.cam.z < 40) continue
      if (near(turn({ x: box.x + box.w * u, y: box.y + box.h * v }, mid(box), angle))) return { t: 'size', handle: i, start: sel, box }
    }
    return null
  }
  /** Selection frame with a little air around it. One object keeps its own angle. */
  private frameOf(sel: Obj[]): { box: Box | null; angle: number } {
    const pad = 6 / this.cam.z
    if (sel.length === 1 && sel[0].type !== 'link') { const o = this.scene.drawn(sel[0].id) ?? sel[0]; return { box: grow({ x: o.x, y: o.y, w: o.w, h: o.h }, pad), angle: o.angle } }
    const b = boundsOf(sel, this.scene.drawn)
    return { box: b && grow(b, pad), angle: 0 }
  }
  private knob = (box: Box, angle: number, out: number) => turn({ x: box.x + box.w / 2, y: box.y - out / this.cam.z }, mid(box), angle)
  /** Tables have their own grips along the top and left. */
  private handled = (sel: Obj[], i: number) => sel.length === 1 && isGrid(sel[0]) && (i === 1 || i === 7)

  private move(e: PointerEvent): void {
    const at = this.local(e)
    if (this.pointers.has(e.pointerId)) this.pointers.set(e.pointerId, at)
    if (this.pinch && this.pointers.size === 2) {
      const [a, b] = [...this.pointers.values()]
      const [d, c] = [dist(a, b), mid(boxOf([a, b]))]
      this.jump({ ...this.cam, x: this.cam.x - (c.x - this.pinch.c.x) / this.cam.z, y: this.cam.y - (c.y - this.pinch.c.y) / this.cam.z })
      this.zoomBy(d / this.pinch.d, c)
      this.pinch = { d, c }
      return
    }
    this.pointer = at
    const p = toWorld(at, this.cam)
    if (e.pointerType !== 'touch' || this.drag) this.scene.point(p)
    const d = this.drag
    if (this.ui.get().tool === 'laser' && (!d || d.t === 'laser')) { this.lase(e.getCoalescedEvents?.() ?? [e], d ? 1 : 0); return this.idle(at, p) }
    if (!d) return this.idle(at, p)
    switch (d.t) {
      case 'pan': this.jump({ ...this.cam, x: d.cam.x - (at.x - d.at.x) / this.cam.z, y: d.cam.y - (at.y - d.at.y) / this.cam.z }); return
      case 'follow': {
        // Pressing Ctrl also moves things without snapping, so a drag is still a drag.
        if (dist(at, d.at) < 5 || d.badge) return
        if (!this.ui.get().sel.includes(d.o.id)) this.select(this.family(d.o))
        this.drag = { t: 'maybe', at: d.at, world: d.world, target: d.o, add: d.add }
        return this.move(e)
      }
      case 'maybe': {
        if (dist(at, d.at) < 4) return
        const sel = this.chosen()
        if (d.target && this.canEdit && sel.length) {
          const box = boundsOf(sel, this.scene.get)!
          // A connector dragged on its own lets go of what it was attached to.
          const alone = sel.length === 1 && sel[0].type === 'link' && !e.altKey
          document.documentElement.dataset.moving = ''
          this.drag = { t: 'move', from: d.world, start: alone ? [this.freed(sel[0])] : sel, box, lines: this.edges(sel), copy: e.altKey, dx: 0, dy: 0 }
          return this.move(e)
        }
        this.drag = { t: 'marquee', from: d.world, to: p, keep: d.add ? this.ui.get().sel : [] }
        return this.move(e)
      }
      case 'marquee': {
        d.to = p
        const box = boxOf([d.from, p])
        const touch = p.x < d.from.x // dragging leftwards picks up whatever it touches
        const ids = new Set(d.keep)
        for (const o of this.scene.all()) {
          if (!this.scene.usable(o)) continue
          const b = bounds(o, this.scene.get)
          if (holds(box, b) || (touch && corners(b).some((c) => within(c, box)))) for (const id of this.family(o)) ids.add(id)
        }
        const now = [...ids]
        if (now.length !== this.ui.get().sel.length || now.some((x) => !this.ui.get().sel.includes(x))) this.select(now)
        break
      }
      case 'move': {
        let [dx, dy] = [p.x - d.from.x, p.y - d.from.y]
        if (e.shiftKey) { if (Math.abs(dx) > Math.abs(dy)) dy = 0; else dx = 0 }
        this.snaps = null
        if ((e.ctrlKey || e.metaKey) !== this.snapping) [dx, dy] = this.snap(d, dx, dy)
        d.dx = dx; d.dy = dy; d.copy = e.altKey
        this.scene.live(this.shifted(d))
        this.seek(e)
        break
      }
      case 'carry': this.seek(e); break
      case 'pull': d.last = d.to(p); this.scene.live(d.last); break
      case 'size': this.scene.live(this.resizeBy(d, p, e.shiftKey, e.altKey)); break
      case 'turn': {
        const c = mid(d.start)
        let a = d.start.angle + Math.atan2(p.y - c.y, p.x - c.x) - d.from
        const step = Math.PI / 12
        if (e.shiftKey || (this.snapping && Math.abs(a - Math.round(a / (Math.PI / 2)) * (Math.PI / 2)) < 0.05)) a = Math.round(a / step) * step
        this.scene.live({ [d.start.id]: { angle: a } })
        break
      }
      case 'end': this.scene.live({ [d.start.id]: this.pull(d.start, d.which, p, e.shiftKey) }); break
      case 'shape': {
        let [w, h] = [p.x - d.from.x, p.y - d.from.y]
        if (e.shiftKey) { const m = Math.max(Math.abs(w), Math.abs(h)); w = m * Math.sign(w || 1); h = m * Math.sign(h || 1) }
        const c = e.altKey
        d.o = { ...d.o, x: c ? d.from.x - Math.abs(w) : Math.min(d.from.x, d.from.x + w), y: c ? d.from.y - Math.abs(h) : Math.min(d.from.y, d.from.y + h), w: Math.max(1, Math.abs(w) * (c ? 2 : 1)), h: Math.max(1, Math.abs(h) * (c ? 2 : 1)) }
        this.scene.live({ [d.o.id]: d.o })
        break
      }
      case 'module': d.to = p; break
      case 'link': {
        d.o = { ...d.o, ...this.pull(d.o, 'b', p, e.shiftKey, this.ui.get().tool === 'line') }
        this.scene.live({ [d.o.id]: d.o })
        break
      }
      case 'ink': {
        for (const c of e.getCoalescedEvents?.() ?? [e]) {
          const q = toWorld(this.local(c), this.cam)
          const n = d.pts.length
          if (Math.hypot(q.x - d.pts[n - 3], q.y - d.pts[n - 2]) * this.cam.z < 1.2) continue
          d.pts.push(q.x, q.y, d.pen ? c.pressure : 0.5)
        }
        d.o = inkFrom(d.o, d.pts)
        this.scene.live({ [d.o.id]: d.o })
        break
      }
      case 'erase': {
        const n = Math.max(1, Math.ceil((dist(p, d.last) * this.cam.z) / 6))
        for (let i = 1; i <= n; i++) this.erase({ x: lerp(d.last.x, p.x, i / n), y: lerp(d.last.y, p.y, i / n) })
        d.last = p
        break
      }
    }
    this.redraw()
  }

  private up(e: PointerEvent, cancelled = false) {
    this.pointers.delete(e.pointerId)
    if (this.pinch) { if (this.pointers.size < 2) this.pinch = null; return }
    const d = this.drag
    if (cancelled) return this.cancel()
    if (d?.t === 'carry' && this.dive) { d.let = e; return } // put down on arrival
    const over = this.aimed
    const doc = this.overDoc
    this.overDoc = false
    this.aim(null)
    delete document.documentElement.dataset.moving
    this.drag = null
    this.snaps = null
    if (!d) return
    // What was dragged onto a doc stays where it was; the doc gets a link to it.
    if (doc && d.t === 'move') { this.scene.live(null); return this.host.doc!.take(d.start.map((o) => o.id), { x: e.clientX, y: e.clientY }, e.shiftKey) }
    if ((d.t === 'move' && !d.copy && over?.el) || d.t === 'carry') return this.putDown(d, over, this.local(e))
    const at = this.local(e)
    const { sel } = this.ui.get()
    switch (d.t) {
      case 'pan': if (d.pick && dist(d.at, at) < 7) { if (d.pick.type === 'module') this.host.open(d.pick, 'click'); else this.picking?.(d.pick) } break
      case 'follow': if (!d.badge || this.badgeAt(at)?.id === d.o.id) { const o = this.scene.get(d.o.id); if (o?.href) this.host.follow!(o.href) } break
      case 'maybe': {
        const found = this.at(d.world)
        if (d.cell && found && this.canEdit && !cancelled) { this.writeCell(found.o, cellAt(found.o, d.world)); break }
        if (found && !d.add && !cancelled && onPlay(found.o, d.world)) this.host.play?.(found.o)
        if (!found) { if (!d.add) this.select([]) }
        else {
          const ids = this.family(found.o)
          if (d.add) this.select(sel.includes(found.o.id) ? sel.filter((x) => !ids.includes(x)) : [...new Set([...sel, ...ids])])
          else if (!sel.includes(found.o.id) || (sel.length > ids.length && !e.shiftKey)) this.select(ids)
        }
        break
      }
      case 'move': {
        if (d.copy) {
          this.scene.live(null)
          void this.host.copyObjects(d.start, { dx: d.dx, dy: d.dy }).then((ids) => this.select(ids))
        } else {
          this.scene.patch(this.shifted(d))
        }
        break
      }
      case 'pull': if (d.last) this.scene.patch(d.last); break
      case 'size': case 'turn': case 'end': {
        const list = d.t === 'size' ? d.start : [d.start]
        this.scene.patch(Object.fromEntries(list.map((o) => {
          const n = this.scene.get(o.id)!
          const p: Patch = { x: n.x, y: n.y, w: n.w, h: n.h, angle: n.angle, size: n.size, wrap: n.wrap }
          if (isGrid(o)) for (const [k, v] of Object.entries(n)) if (isCells(k) && k[0] !== 'x' && JSON.stringify(v) !== JSON.stringify(o[k as `r:${string}`])) p[k as `r:${string}`] = v as Obj[`r:${string}`]
          if (o.type === 'link') Object.assign(p, { from: n.from, to: n.to, bend: n.bend })
          return [o.id, d.t === 'size' ? { ...p, ...fitText({ ...n, ...p }) } : p]
        })))
        break
      }
      case 'shape': {
        const small = Math.max(d.o.w, d.o.h) * this.cam.z < 6
        const o = small ? { ...d.o, x: d.from.x - 70, y: d.from.y - 45, w: 140, h: 90 } : d.o
        this.scene.put([o])
        this.done([o.id])
        break
      }
      case 'module': {
        const b = boxOf([d.from, d.to])
        const small = Math.max(b.w, b.h) * this.cam.z < 24
        this.host.makeModule(small ? { x: d.from.x - 170, y: d.from.y - 115, w: 340, h: 230 } : { ...b, w: Math.max(120, b.w), h: Math.max(90, b.h) })
        this.tool('select')
        break
      }
      case 'link': {
        const r = route(d.o, this.scene.get)
        if (dist(r.a, r.b) * this.cam.z < 8) { this.scene.live(null); break }
        this.scene.put([d.o])
        this.done([d.o.id])
        break
      }
      case 'ink': {
        const flat = simplify(chunk(d.pts), 0.35 / this.cam.z)
        const keep = new Set(flat.map((q) => `${q.x},${q.y}`))
        const pts: number[] = []
        for (let i = 0; i < d.pts.length; i += 3) if (keep.has(`${d.pts[i]},${d.pts[i + 1]}`)) pts.push(d.pts[i], d.pts[i + 1], d.pts[i + 2])
        this.scene.put([inkFrom(d.o, pts.length < 6 ? [...pts, pts[0] + 0.1, pts[1] + 0.1, 0.5] : pts, true)])
        break
      }
      case 'erase': {
        const gone = [...d.ids].map((id) => this.scene.get(id)).filter((o): o is Obj => !!o)
        if (gone.length) this.host.removeObjects(gone)
        break
      }
    }
    this.idle(at, toWorld(at, this.cam))
    this.redraw()
  }

  private shifted = (d: Extract<Drag, { t: 'move' }>): Record<string, Patch> =>
    Object.fromEntries(d.start.map((o) => [o.id, {
      x: o.x + d.dx, y: o.y + d.dy,
      ...(d.start.length === 1 && o.type === 'link' ? { w: o.w, h: o.h, from: o.from, to: o.to } : {}),
    }]))
  /** A connector with its ends where they are now, attached to nothing. */
  freed = (o: Obj): Obj => freed(o, this.scene.get)
  private done(ids: string[]) { this.tool('select'); this.select(ids) }
  private cancel() {
    const d = this.drag
    this.drag = null
    this.snaps = null
    this.aim(null)
    delete document.documentElement.dataset.moving
    this.scene.live(null)
    if (this.overDoc) { this.overDoc = false; this.host.doc?.over(null) }
    if (d?.t !== 'carry') return
    d.load.scene.lift(null)
    if (this.scene !== d.load.scene) this.host.levels!.go(d.load.scene.id)
  }

  // ── Between levels ─────────────────────────────────────────────────────────

  private aimed: Aim | null = null
  /** Held over the open doc, which takes a link rather than the thing itself. */
  private overDoc = false
  private loadOf(d: Extract<Drag, { t: 'move' | 'carry' }>): Load {
    return d.t === 'carry' ? d.load : { scene: this.scene, ids: this.scene.together(d.start.map((o) => o.id)).map((o) => o.id), grab: d.from }
  }
  /** Look for a level under whatever is being dragged. */
  private seek(e: PointerEvent) {
    const d = this.drag
    const { levels } = this.host
    if (!levels || this.dive || (d?.t !== 'carry' && (d?.t !== 'move' || d.copy))) return this.aim(null)
    const at = this.local(e)
    const over = document.elementFromPoint(e.clientX, e.clientY)
    const doc = d.t === 'move' && !!this.host.doc && !!over?.closest('[data-doc]')
    if (doc || this.overDoc) this.host.doc?.over(doc ? { x: e.clientX, y: e.clientY } : null)
    this.overDoc = doc
    if (doc) return this.aim(null)
    const el = over?.closest<HTMLElement>('[data-level]') ?? undefined
    let card: Obj | undefined
    if (!el && !over?.closest('.panel:not(.cardbar)')) {
      const p = toWorld(at, this.cam)
      const own = d.t === 'move' ? d.start : []
      card = this.scene.all().findLast((o) => o.type === 'module' && !own.some((x) => x.id === o.id) && this.scene.usable(o) && within(turn(p, mid(o), -o.angle), o))
    }
    const to = el?.dataset.level ?? card?.module
    if (!to) return this.aim(null)
    const now = this.aimed
    if (now?.to === to && now.el === el) {
      // Passing over a card isn't holding still over it.
      if (card && dist(at, now.p) > 10) { now.since = performance.now(); now.p = at; now.done = false }
      return
    }
    this.aim({ to, el, card, why: levels.bars(this.loadOf(d), to), since: performance.now(), p: at, done: false })
  }
  private aim(a: Aim | null) {
    if (this.aimed?.el) delete this.aimed.el.dataset.aim
    this.aimed = a
    if (a?.el) a.el.dataset.aim = a.why ? 'no' : 'yes'
    this.redraw()
  }
  /** Held long enough. A folded branch of the tree opens; anywhere else we travel along. */
  private held() {
    const a = this.aimed!
    a.done = true
    if (a.el?.closest('[role=treeitem]')) return a.el.querySelector<HTMLElement>('[aria-label=Expand]')?.click()
    const d = this.drag
    if (d?.t === 'move') {
      const load = this.loadOf(d)
      const list = loose(load.ids.map((id) => load.scene.get(id)!), load.scene.get)
      this.snaps = null
      this.scene.live(null)
      this.scene.lift(load.ids)
      this.select([])
      this.drag = { t: 'carry', load, list, z: this.cam.z, let: null }
    }
    this.host.levels!.go(a.to, a.card)
  }
  private putDown(d: Extract<Drag, { t: 'move' | 'carry' }>, over: Aim | null, at: Pt) {
    const load = this.loadOf(d)
    const { levels } = this.host
    if (over?.el && over.why) { this.drag = d; this.cancel(); return levels!.refuse(over.why) }
    this.scene.live(null)
    load.scene.lift(load.ids)
    this.select([])
    const p = toWorld(at, this.cam)
    levels!.drop(load, over?.el ? over.to : this.scene.id, over?.el ? null : { dx: p.x - load.grab.x, dy: p.y - load.grab.y })
  }
  /** What is being carried stays in the hand while the levels fly by. */
  private drawCarry(dt: number, now: number): boolean {
    const d = this.drag
    if (d?.t !== 'carry') return false
    const to = this.dive?.end ?? this.cam.z
    d.z = this.calm || Math.abs(d.z - to) < 0.002 ? to : lerp(d.z, to, 1 - Math.exp(-dt / 90))
    const { grab } = d.load
    const by = new Map(d.list.map((o) => [o.id, o]))
    const p = this.pointer
    drawScene(this.h, { objects: d.list, find: (id) => by.get(id), alpha: () => 0.85, now }, { z: d.z, x: grab.x - p.x / d.z, y: grab.y - p.y / d.z }, { w: this.w, h: this.ht }, new DOMMatrix([this.dpr, 0, 0, this.dpr, 0, 0]))
    this.h.setTransform(this.dpr, 0, 0, this.dpr, 0, 0)
    this.h.globalAlpha = 1
    return d.z !== to
  }
  /** Shows that holding still over a card is about to dive in. */
  private drawAim(g: CanvasRenderingContext2D) {
    const a = this.aimed
    const o = a?.card && !a.why && !a.done && this.scene.drawn(a.card.id)
    const t = a ? performance.now() - a.since - SHOW : 0
    if (!o || t < 0) return
    const part = Math.min(1, t / (HOLD - SHOW))
    g.strokeStyle = g.fillStyle = paint('blue')
    g.beginPath()
    outline(o).map((p) => toScreen(p, this.cam)).forEach((p, i) => (i ? g.lineTo(p.x, p.y) : g.moveTo(p.x, p.y)))
    g.closePath()
    g.globalAlpha = 0.1 * part
    g.fill()
    g.globalAlpha = 1
    g.lineWidth = 3
    g.stroke()
    const { x, y } = this.pointer
    g.font = `15px ${FONTS.doodle}`
    const text = `Dive into “${short(this.titleOf(a!.to))}”`
    const w = g.measureText(text).width + 46
    const left = clamp(x + 18, 8, this.w - w - 8)
    g.beginPath()
    g.roundRect(left, y + 18, w, 32, 10)
    g.fill()
    g.fillStyle = g.strokeStyle = readable(paint('blue'))
    g.textBaseline = 'middle'
    g.fillText(text, left + 34, y + 35)
    g.lineWidth = 3
    g.beginPath()
    g.arc(left + 18, y + 34, 7, -Math.PI / 2, -Math.PI / 2 + part * Math.PI * 2)
    g.stroke()
    g.globalAlpha = 0.3
    g.beginPath()
    g.arc(left + 18, y + 34, 7, 0, 7)
    g.stroke()
    g.globalAlpha = 1
  }

  // ── Links ──────────────────────────────────────────────────────────────────

  private pointed: Obj | null = null
  /** The little arrow beside something with a link: at its lower right corner, or past the middle of a connector. */
  private badge(o: Obj): Pt | null {
    if (o.type === 'link') {
      const r = route(o, this.scene.drawn)
      if (dist(r.a, r.b) * this.cam.z < 30) return null
      const m = toScreen(r.mid, this.cam)
      return { x: m.x, y: m.y + (o.text ? (layout(o.text, o.font, o.size, 260).h / 2) * this.cam.z + 14 : 18) }
    }
    if (Math.max(o.w, o.h) * this.cam.z < 24) return null
    const c = turn({ x: o.x + o.w, y: o.y + o.h }, mid(o), o.angle)
    const q = toScreen(c, this.cam)
    const [cos, sin] = [Math.cos(o.angle), Math.sin(o.angle)]
    return { x: q.x + 16 * cos + 9 * sin, y: q.y + 16 * sin - 9 * cos }
  }
  private badgeAt(at: Pt): Obj | null {
    if (!this.host.follow) return null
    return this.scene.all().findLast((o) => { const b = o.href && this.scene.presence(o) > 0.5 && this.badge(this.scene.drawn(o.id) ?? o); return b && dist(b, at) < 12 }) ?? null
  }
  private drawLinks(g: CanvasRenderingContext2D) {
    if (!this.host.follow) return
    const blue = paint('blue')
    const d = this.drag
    for (const x of this.scene.all()) {
      if (!x.href || (d && d.t !== 'pan' && d.t !== 'follow' && this.ui.get().sel.includes(x.id))) continue
      const o = this.scene.drawn(x.id) ?? x
      const p = this.badge(o)
      if (!p || p.x < -20 || p.y < -20 || p.x > this.w + 20 || p.y > this.ht + 20) continue
      const on = this.pointed?.id === x.id
      const r = on ? 10.5 : 9
      g.globalAlpha = this.scene.alpha(o)
      g.fillStyle = blue
      g.beginPath()
      g.arc(p.x, p.y, r, 0, 7)
      g.fill()
      g.strokeStyle = readable(blue)
      g.lineWidth = 1.8
      g.lineCap = g.lineJoin = 'round'
      const k = r * 0.36
      g.beginPath()
      g.moveTo(p.x - k, p.y + k); g.lineTo(p.x + k, p.y - k)
      g.moveTo(p.x - k * 0.7, p.y - k); g.lineTo(p.x + k, p.y - k); g.lineTo(p.x + k, p.y + k * 0.7)
      g.stroke()
    }
    g.globalAlpha = 1
    const o = this.pointed && this.scene.get(this.pointed.id)
    const p = o?.href && this.badge(o)
    if (!p) return
    const text = this.host.whither!(o.href!)
    g.font = `15px ${FONTS.doodle}`
    const w = g.measureText(text).width + 22
    const left = clamp(p.x + 18, 8, this.w - w - 8)
    const top = clamp(p.y - 15, 8, this.ht - 38)
    g.fillStyle = paint('ink')
    g.beginPath()
    g.roundRect(left, top, w, 30, 9)
    g.fill()
    g.fillStyle = theme().paper
    g.textAlign = 'left'
    g.textBaseline = 'middle'
    g.fillText(text, left + 11, top + 16)
  }

  private flashed: { id: string; t: number } | null = null
  /** Ripple around an object, so whoever just came here sees which one it is. */
  flash(id: string) { this.then = performance.now(); this.flashed = { id, t: 0 }; this.redraw() }
  private drawFlash(g: CanvasRenderingContext2D, dt: number): boolean {
    const f = this.flashed
    const o = f && this.scene.drawn(f.id)
    if (!f || !o) { this.flashed = null; return false }
    if (!this.fly) f.t += dt / 1900
    if (f.t >= 1) { this.flashed = null; return false }
    g.strokeStyle = paint('blue')
    g.lineJoin = 'round'
    const pts = o.type === 'link' ? route(o, this.scene.drawn).pts : corners(o).map((p) => turn(p, mid(o), o.angle))
    const c = o.type === 'link' ? null : toScreen(mid(o), this.cam)
    for (const wave of this.calm ? [0] : [f.t * 2, f.t * 2 - 0.5]) {
      if (wave < 0 || wave > 1) continue
      const out = c ? 6 + (1 - (1 - wave) ** 3) * 20 : 0
      g.globalAlpha = this.calm ? 0.9 : 1 - wave
      g.lineWidth = c ? 3.5 : 4 + wave * 8
      g.beginPath()
      pts.map((p) => toScreen(p, this.cam)).forEach((p, i) => {
        const away = c ? dist(p, c) || 1 : 1
        const q = c ? { x: p.x + ((p.x - c.x) / away) * out, y: p.y + ((p.y - c.y) / away) * out } : p
        if (i) g.lineTo(q.x, q.y); else g.moveTo(q.x, q.y)
      })
      if (c) g.closePath()
      g.stroke()
    }
    g.globalAlpha = 1
    return true
  }

  private laser = new Laser()
  /** Laser points: 0 while hovering, 1 while pressing, 2 for the press itself. */
  private lase(events: PointerEvent[], kind: 0 | 1 | 2) {
    const pts = events.flatMap((e) => { const p = toWorld(this.local(e), this.cam); return [Math.round(p.x * 10) / 10, Math.round(p.y * 10) / 10, kind] })
    if (!pts.length) return
    this.laser.add(-1, world.get().me?.color ?? paint('red'), pts, 0)
    this.scene.shine(pts)
    this.redraw()
  }

  private unlase() { this.laser.end(-1); this.scene.shine(null) }

  private erase(p: Pt) {
    const d = this.drag
    if (d?.t !== 'erase') return
    for (const o of this.scene.all()) if (!d.ids.has(o.id) && this.scene.usable(o) && hit(o, p, 7 / this.cam.z, this.scene.get) === 'solid') d.ids.add(o.id)
  }

  private idle(at: Pt, p: Pt) {
    const { tool, sel } = this.ui.get()
    let hover: Obj | null = null
    let shape = ''
    let pointed: Obj | null = null
    const under = this.plain || this.picking ? this.at(p) : null
    const door = under?.o
    const hint = this.plain && this.host.hint?.(p, under && !under.hollow ? under.o : null)
    let near: string | null = null
    let chart: Obj | null = null
    if (door && door.type === 'module') { hover = door; shape = 'pointer' }
    else if (hint) { shape = hint; if (door?.type === 'chart') chart = door }
    else if (this.picking) { hover = under?.o ?? null; shape = hover ? 'pointer' : 'grab' }
    else if (this.space || tool === 'hand') shape = 'grab'
    else if (tool === 'select' && this.badgeAt(at)) { shape = 'pointer'; pointed = this.badgeAt(at) } else if (tool === 'select') {
      const grip = this.canEdit && sel.length ? this.grip(at, this.chosen()) : null
      if (grip) {
        shape = grip.t === 'size' ? ['nwse-resize', 'ns-resize', 'nesw-resize', 'ew-resize'][grip.handle % 4] : grip.t === 'turn' ? 'grab' : 'move'
      } else {
        const f = this.at(p)
        hover = f && !f.hollow ? f.o : null
        chart = hover?.type === 'chart' ? hover : null
        shape = hover && (onPlay(hover, p) || (this.canEdit && boxAt(hover, p))) ? 'pointer' : hover && isGrid(hover) && sel.length === 1 && sel[0] === hover.id && this.canEdit ? 'text' : hover ? (hover.type === 'module' && !sel.includes(hover.id) ? 'pointer' : 'move') : 'default'
      }
    } else if (tool === 'link') { hover = this.target(p); shape = 'crosshair' } else if (tool === 'text') shape = 'text'
    else if (tool === 'laser') shape = 'none'
    else shape = 'crosshair'
    this.top.style.cursor = shape
    if (tool === 'select' && this.canEdit && !this.plain) {
      // The bars for more rows and columns sit just outside, so the way there still counts.
      const reach = 34 / this.cam.z
      const over = (o: Obj) => this.scene.usable(o) && within(turn(p, mid(o), -o.angle), grow(o, reach))
      const now = this.ui.get().near && this.scene.get(this.ui.get().near!)
      near = hover && isGrid(hover) ? hover.id : now && over(now) ? now.id : null
    }
    this.ui.set({ near, chart: chart && { id: chart.id, at, q: ((q) => ({ x: q.x - chart.x, y: q.y - chart.y }))(turn(p, mid(chart), -chart.angle)) } })
    if (pointed?.id !== this.pointed?.id) { this.pointed = pointed; this.redraw() }
    if (hover?.id !== this.hover?.id) { this.hover = hover; this.redraw() }
    if (tool === 'eraser') this.redraw()
  }
  private cursor() { this.top.style.cursor = this.drag?.t === 'pan' ? 'grabbing' : this.space ? 'grab' : 'default' }

  private context(e: MouseEvent) {
    if (this.dive || this.plain) return
    const p = toWorld(this.local(e), this.cam)
    const f = this.at(p)
    if (f && !this.ui.get().sel.includes(f.o.id)) this.select(this.family(f.o))
    if (!f) this.select([])
    this.host.menu({ x: e.clientX, y: e.clientY }, f?.o ?? null)
  }

  // ── Shaping ────────────────────────────────────────────────────────────────

  private resizeBy(d: Extract<Drag, { t: 'size' }>, p: Pt, keep: boolean, centred: boolean): Record<string, Patch> {
    const [u, v] = HANDLES[d.handle]
    const pad = 6 / this.cam.z
    if (d.start.length === 1) {
      const o = d.start[0]
      const c = mid(o)
      const q = turn(p, c, -o.angle)
      const corner = d.handle % 2 === 0
      const text = o.type === 'text'
      if (o.type === 'image' || o.type === 'draw' ? corner : text && corner) keep = !keep || text
      const edge = (at: number, lo: number, size: number, q0: number) => (at === 0 ? [q0 + pad, lo + size] : at === 1 ? [lo, q0 - pad] : [lo, lo + size])
      let [x0, x1] = edge(u, o.x, o.w, q.x)
      let [y0, y1] = edge(v, o.y, o.h, q.y)
      if (centred) {
        if (u !== 0.5) { const half = Math.abs((u ? x1 : x0) - c.x); x0 = c.x - half; x1 = c.x + half }
        if (v !== 0.5) { const half = Math.abs((v ? y1 : y0) - c.y); y0 = c.y - half; y1 = c.y + half }
      }
      const least = o.type === 'chart' || o.type === 'doc' ? 120 : 8
      let [w, h] = [Math.max(least, x1 - x0), Math.max(least, y1 - y0)]
      const grid = isGrid(o)
      if (grid && !o.framed && corner) keep = true
      if (keep && corner) {
        const k = Math.max(w / o.w, h / o.h)
        w = o.w * k
        h = o.h * k
      }
      const tracks = !grid ? {} : o.framed ? {} : stretch(o, w / o.w, h / o.h, corner)
      if (grid) {
        // A table is never smaller than its text, nor a frame larger than what is in it.
        const n = settle({ ...o, ...tracks, ...(o.framed ? { w: Math.max(90, w), h: Math.max(60, h) } : {}) })
        w = n.w
        h = n.h
      }
      if (!centred) { if (u === 0) x0 = x1 - w; if (v === 0) y0 = y1 - h; if (u === 1) x1 = x0 + w; if (v === 1) y1 = y0 + h } else { x0 = c.x - w / 2; y0 = c.y - h / 2 }
      // Keep the opposite side still even when the object is rotated.
      const nc = turn({ x: x0 + w / 2, y: y0 + h / 2 }, c, o.angle)
      const out: Patch = { ...tracks, x: nc.x - w / 2, y: nc.y - h / 2, w, h }
      if (text) {
        if (corner) out.size = clamp(o.size * (w / o.w), 4, 800)
        else { out.wrap = true; out.h = layout(o.text, o.font, o.size, w).h; out.y = o.y }
      }
      return { [o.id]: out }
    }
    // Several objects scale together around the opposite corner.
    const b = d.box
    const fix = { x: b.x + b.w * (1 - u), y: b.y + b.h * (1 - v) }
    const k = Math.max(0.04, Math.max(Math.abs(p.x - fix.x) / b.w, Math.abs(p.y - fix.y) / b.h))
    return Object.fromEntries(d.start.map((o) => [o.id, {
      x: fix.x + (o.x - fix.x) * k, y: fix.y + (o.y - fix.y) * k, w: o.w * k, h: o.h * k,
      ...(isGrid(o) ? stretch(o, k, k, true) : {}),
      ...(o.type === 'link' ? { bend: [o.bend[0] * k, o.bend[1] * k] as [number, number] } : { size: clamp(o.size * k, 4, 800) }),
    }]))
  }

  /** Drag one end (or the middle) of a connector. */
  private pull(o: Obj, which: 'a' | 'b' | 'mid', p: Pt, straight: boolean, free = false): Patch {
    if (which === 'mid') {
      const at = (x: Anchor | null, q: Pt): Pt => { const t = x && this.scene.get(x.id); return t ? turn({ x: t.x + t.w * x.u, y: t.y + t.h * x.v }, mid(t), t.angle) : q }
      const [a, b] = [at(o.from, { x: o.x, y: o.y }), at(o.to, { x: o.x + o.w, y: o.y + o.h })]
      const bend: [number, number] = [p.x - (a.x + b.x) / 2, p.y - (a.y + b.y) / 2]
      return { bend: o.route === 'curve' && Math.hypot(...bend) * this.cam.z < 7 ? [0, 0] : bend }
    }
    const [ax, ay, bx, by] = [o.x, o.y, o.x + o.w, o.y + o.h]
    const t = free ? null : this.target(p, o.id)
    this.hover = t
    const anchor = t ? anchorAt(t, p) : null
    if (straight && !t) {
      const f = which === 'a' ? { x: bx, y: by } : { x: ax, y: ay }
      const a = Math.round(Math.atan2(p.y - f.y, p.x - f.x) / (Math.PI / 12)) * (Math.PI / 12)
      const l = dist(p, f)
      p = { x: f.x + Math.cos(a) * l, y: f.y + Math.sin(a) * l }
    }
    return which === 'a'
      ? { from: anchor, x: p.x, y: p.y, w: bx - p.x, h: by - p.y }
      : { to: anchor, w: p.x - ax, h: p.y - ay }
  }

  private edges(sel: Obj[]) {
    const ids = new Set(sel.map((o) => o.id))
    const view = grow({ x: this.cam.x, y: this.cam.y, w: this.w / this.cam.z, h: this.ht / this.cam.z }, 0)
    const [x, y]: number[][] = [[], []]
    for (const o of this.scene.all()) {
      if (ids.has(o.id) || o.type === 'link' || o.type === 'draw' || !this.scene.usable(o)) continue
      const b = bounds(o, this.scene.get)
      if (!holds(grow(view, Math.max(b.w, b.h)), b)) continue
      x.push(b.x, b.x + b.w / 2, b.x + b.w)
      y.push(b.y, b.y + b.h / 2, b.y + b.h)
      if (x.length > 900) break
    }
    return { x, y }
  }
  /** Line up edges and centres with nearby objects. */
  private snap(d: Extract<Drag, { t: 'move' }>, dx: number, dy: number): [number, number] {
    const reach = 6 / this.cam.z
    const best = (lines: number[], lo: number, size: number, by: number) => {
      let [off, at] = [reach, NaN]
      for (const l of lines) for (const e of [lo, lo + size / 2, lo + size]) {
        const g = l - (e + by)
        if (Math.abs(g) < Math.abs(off)) { off = g; at = l }
      }
      return Number.isNaN(at) ? null : { by: by + off, at }
    }
    const [x, y] = [best(d.lines.x, d.box.x, d.box.w, dx), best(d.lines.y, d.box.y, d.box.h, dy)]
    this.snaps = { x: x ? [x.at] : [], y: y ? [y.at] : [] }
    return [x?.by ?? dx, y?.by ?? dy]
  }

  // ── Text ───────────────────────────────────────────────────────────────────

  private fresh: Obj | null = null
  /** The cell being typed in, when it is a table or checklist. */
  private cell: Spot | null = null
  /** Start typing into an object. `isNew` objects are only saved once they have text. */
  write(o: Obj, isNew: boolean, cell: Spot | null = null, byKey = false) {
    if (!this.canEdit) return
    this.finishText()
    this.cell = cell
    if (isNew) { this.fresh = o; this.scene.live({ [o.id]: o }) }
    const a = document.createElement('textarea')
    a.className = 'board-text'
    a.value = cell ? cellText(o, cell.r, cell.c) : o.text
    a.spellcheck = false
    a.setAttribute('aria-label', 'Text')
    a.addEventListener('input', () => {
      const now = this.scene.get(o.id)
      if (!now) return this.finishText()
      if (cell) { this.scene.live({ [o.id]: this.typed(now, cell, a.value) }); showCell(this.scene.get(o.id)!, cell); this.placeText(); return }
      const next = { ...now, text: a.value }
      const fit = fitText(next)
      this.scene.live({ [o.id]: isNew ? { ...next, ...fit } : { text: a.value, ...fit } })
      this.placeText()
    })
    a.addEventListener('keydown', (e) => {
      e.stopPropagation()
      if (cell && this.cellKeys(e, a, o.id, cell)) return
      if (e.key === 'Escape' || (e.key === 'Enter' && (e.ctrlKey || e.metaKey))) { e.preventDefault(); this.finishText() }
    })
    a.addEventListener('blur', () => { if (this.area === a) this.finishText() })
    a.addEventListener('wheel', (e) => this.wheel(e), { passive: false })
    if (cell) a.addEventListener('paste', (e) => {
      const text = e.clipboardData?.getData('text/plain') ?? ''
      const now = this.scene.get(o.id)
      const block = now?.type === 'list' ? text.trim().split(/\r?\n/).map((t) => [t.replace(/^\s*(?:[-*•]\s+)?(?:\[[ xX]?\]\s*)?/, '')]).filter(([t]) => t) : readCells(text)
      if (!now || !block || (block.length < 2 && block[0].length < 2)) return
      e.preventDefault()
      const at = cell
      a.value = cellText(this.scene.saved(o.id) ?? now, at.r, at.c)
      this.finishText()
      const last = this.scene.get(o.id)!
      this.reshape(last, fillCells(last, at, block))
    })
    this.area = a
    this.root.append(a)
    this.ui.set({ editing: o.id })
    this.placeText()
    const start = () => { a.focus(); if (o.type === 'list') a.setSelectionRange(a.value.length, a.value.length); else a.select() }
    // A press takes the focus away once more after this, a key doesn't.
    if (byKey) start()
    else requestAnimationFrame(start)
    this.redraw()
  }
  finishText() {
    const a = this.area
    const id = this.ui.get().editing
    if (!a || !id) return
    this.area = null
    a.remove()
    this.ui.set({ editing: null })
    const o = this.scene.get(id)
    const text = a.value.replace(/\s+$/, '')
    const fresh = this.fresh
    const cell = this.cell
    this.fresh = this.cell = null
    if (!o) return
    if (cell) {
      const was = this.scene.saved(id)
      if (was?.type === 'list' && !text && gridOf(was).rows.length > 1) this.reshape(was, drop(was, 'r', cell.r)) // an item without words was never one
      else if (was && cellText(was, cell.r, cell.c) !== text && was[`r:${cell.r}`] && was[`c:${cell.c}`]) this.scene.patch({ [id]: this.typed(was, cell, text) })
      else this.scene.live(null)
      this.redraw()
      return
    }
    if (fresh) {
      if (!text) { this.scene.live(null); return }
      const done = { ...o, text }
      this.scene.put([{ ...done, ...fitText(done) }])
      this.select([id])
    } else if (o.type === 'text' && !text) this.host.removeObjects([o])
    else this.scene.patch({ [id]: { text, ...fitText({ ...o, text }) } })
    this.redraw()
  }
  private placeText() {
    const a = this.area
    const o = a && this.scene.get(this.ui.get().editing!)
    if (!a || !o) return
    const z = this.cam.z
    const s = a.style
    let box: Box
    let heavy = false
    if (this.cell) {
      const g = gridOf(o)
      const [r, c, at] = [g.rows.find((l) => l.id === this.cell!.r), g.cols.find((l) => l.id === this.cell!.c), cellBox(o, this.cell)]
      if (!r || !c || !at) return
      const inner = inkBox(o, { ...r, pos: 0 }, { ...c, pos: 0 }, 0)
      const { h } = layout(a.value || ' ', o.font, o.size, inner.w)
      box = { x: at.x + inner.x, y: at.y + inkBox(o, { ...r, pos: 0 }, c, h).y, w: inner.w, h }
      heavy = r.bold || c.bold
    } else if (o.type === 'link') {
      const l = layout(a.value || ' ', o.font, o.size, 260)
      const m = route(o, this.scene.get).mid
      box = { x: m.x - l.w / 2 - 10, y: m.y - l.h / 2, w: l.w + 20, h: l.h }
    } else if (o.type === 'text') box = { x: o.x, y: o.y, w: o.wrap ? o.w : Math.max(o.w, o.size) + 4, h: o.h }
    else {
      const w = labelWidth(o)
      const h = layout(a.value || ' ', o.font, o.size, w).h
      box = { x: o.x + (o.w - w) / 2, y: o.y + (o.h - h) / 2, w, h }
    }
    const c = toScreen(o.type === 'link' ? mid(box) : turn(mid(box), mid(o), o.angle), this.cam)
    Object.assign(s, {
      left: `${c.x - box.w / 2}px`, top: `${c.y - box.h / 2}px`, width: `${box.w}px`, height: `${box.h + 2}px`,
      transform: `rotate(${o.type === 'link' ? 0 : o.angle}rad) scale(${z})`, font: `${o.size}px/${LEADING} ${FONTS[o.font]}`,
      webkitTextStroke: heavy ? '.045em' : '0',
      color: o.type === 'text' || o.type === 'link' || (this.cell && !heavy) ? paint(o.stroke === 'none' ? 'ink' : o.stroke) : labelColour(o), textAlign: o.type === 'link' ? 'center' : o.align,
      whiteSpace: o.type === 'text' && !o.wrap ? 'pre' : 'pre-wrap', background: o.type === 'link' ? ground(this.scene.background) : 'none',
    })
  }

  /** What a cell's new text changes, including how large that makes the table. */
  private typed = (o: Obj, c: Spot, text: string): Patch => pinned(o, { [cellKey(c)]: text || undefined } as Patch)
  /** Type into a cell, or the first one. */
  writeCell(o: Obj, at: Spot | null, byKey = false) {
    const g = gridOf(o)
    at ??= g.rows[0] && g.cols[0] ? { r: g.rows[0].id, c: g.cols[0].id } : null
    if (!at) return
    showCell(o, at)
    this.write(o, false, at, byKey)
  }
  /** Tab, Enter and the arrows go from cell to cell. Returns true when the key is dealt with. */
  private cellKeys(e: KeyboardEvent, a: HTMLTextAreaElement, id: string, at: Spot): boolean {
    const o = this.scene.get(id)
    if (!o || e.isComposing) return false
    const g = gridOf(o)
    const list = o.type === 'list'
    const row = g.rows.findIndex((l) => l.id === at.r)
    const go = (to: Spot | null) => { e.preventDefault(); this.finishText(); const now = this.scene.get(id); if (now && to) this.writeCell(now, to, true); return true }
    const add = (i: number, c: string) => {
      e.preventDefault()
      this.finishText()
      const now = this.scene.get(id)
      const p = now && insert(now, 'r', i)
      const key = p && Object.keys(p)[0]
      if (now && key) { this.reshape(now, p); this.writeCell(this.scene.get(id)!, { r: key.slice(2), c }, true) }
      return true
    }
    if (e.key === 'Tab') {
      const to = nextCell(o, at, e.shiftKey ? -1 : 1)
      return to || e.shiftKey ? go(to) : add(g.rows.length, g.cols[0].id)
    }
    if (e.key === 'Enter' && !e.shiftKey && !e.ctrlKey && !e.metaKey) {
      if (list) return a.value.trim() ? add(row + 1, at.c) : go(null)
      return go(g.rows[row + 1] ? { r: g.rows[row + 1].id, c: at.c } : null)
    }
    if (list && e.key === 'Backspace' && !a.value && g.rows.length > 1) {
      e.preventDefault()
      this.finishText()
      const now = this.scene.get(id)!
      this.reshape(now, drop(now, 'r', at.r))
      const near = g.rows[row - 1] ?? g.rows[row + 1]
      this.writeCell(this.scene.get(id)!, { r: near.id, c: at.c }, true)
      return true
    }
    const by = e.key === 'ArrowDown' ? 1 : e.key === 'ArrowUp' ? -1 : 0
    const edge = by > 0 ? a.value.indexOf('\n', a.selectionStart) < 0 : a.value.lastIndexOf('\n', a.selectionStart - 1) < 0
    if (by && !e.shiftKey && edge && layout(a.value || ' ', o.font, o.size, inkBox(o, g.rows[row], g.cols.find((l) => l.id === at.c)!, 0).w).lines.length === a.value.split('\n').length && g.rows[row + by]) return go({ r: g.rows[row + by].id, c: at.c })
    return false
  }
  /** Change the rows, columns or cells of a table, shown only or for good. */
  reshape(o: Obj, p: Patch, live = false) {
    const change = { [o.id]: pinned(o, p) }
    if (live) this.scene.live(change)
    else if (Object.keys(p).length) this.scene.patch(change)
    else this.scene.live(null)
  }

  /** Give a table a fixed size to scroll in, or let it show everything again. */
  setFrame(o: Obj) {
    const g = gridOf(o)
    this.finishText()
    this.scene.patch({ [o.id]: o.framed ? { framed: false, w: g.w, h: g.h } : { framed: true, w: Math.min(g.w, 520), h: g.h > 360 ? 320 : g.h } })
  }

  // ── Advanced elements ──────────────────────────────────────────────────────

  private settleDown(o: Obj): Obj {
    const n = settle(o)
    const c = this.centre()
    const at = { x: c.x - n.w / 2, y: c.y - n.h / 2, w: n.w, h: n.h }
    // Beside what is there already, unless that is a larger thing around it.
    const taken = this.scene.all().filter((x) => x.type !== 'link' && this.scene.usable(x)).map((x) => grow(bounds(x, this.scene.get), 30)).filter((b) => !holds(b, at))
    for (let hit, i = 0; i < 60 && (hit = taken.find((b) => meets(b, at))); i++) at.x = hit.x + hit.w + 1
    this.scene.put([{ ...n, x: at.x, y: at.y }])
    this.done([n.id])
    this.reveal(n.id)
    return this.scene.get(n.id)!
  }
  /** Put down a table with this many rows and columns, or holding these cells. */
  addTable(rows: number, cols: number, cells?: string[][]) {
    const o = this.settleDown(this.blank('table', { x: 0, y: 0 }, { fill: 'none', align: 'left', size: 18, ...this.inked(), ...makeCells(rows, cols, cells) }))
    if (!cells) this.writeCell(o, null)
  }
  /** Put down an empty sheet to write on, or one with something on it already. */
  addDoc(at: Pt | null, more: Patch = {}): Obj {
    const o = this.blank('doc', at ?? { x: 0, y: 0 }, { w: 360, h: 460, fill: 'none', align: 'left', font: 'plain', size: 15, stroke: 'ink', width: 1.6, dash: 'solid', opacity: 100, body: [], ...more })
    if (!at) return this.settleDown(o)
    this.scene.put([o])
    this.done([o.id])
    return this.scene.get(o.id)!
  }
  addList() {
    const cells = makeCells(1, 1, [], false)
    const c = Object.keys(cells).find((k) => k[0] === 'c') as `c:${string}`
    this.writeCell(this.settleDown(this.blank('list', { x: 0, y: 0 }, { fill: 'none', align: 'left', size: 20, ...this.inked(), ...cells, [c]: ['a0', WIDE * 2.2, false] })), null)
  }
  /** A chart of the selected table, or one with numbers of its own to start from. */
  addChart(kind: ChartKind) {
    const t = this.chosen().find((o) => o.type === 'table')
    const one = sample(kind)
    const o = this.blank('chart', { x: 0, y: 0 }, { w: 460, h: 300, chart: kind, fill: 'none', fillStyle: 'hachure', align: 'left', size: 15, ...this.inked(), ...(t ? { source: t.id } : makeCells(one.length, one[0].length, one)) })
    if (!t) return void this.settleDown(o)
    this.scene.put([{ ...o, x: t.x + t.w + 60, y: t.y }])
    this.done([o.id])
    this.reveal(o.id)
  }
  private inked = (): Patch => ({ stroke: this.ui.get().style.stroke === 'none' ? 'ink' : this.ui.get().style.stroke, width: 2, dash: 'solid' })

  // ── Keyboard ───────────────────────────────────────────────────────────────

  tool(t: Tool) {
    if (!this.canEdit && t !== 'hand' && t !== 'laser') t = 'select'
    if (this.ui.get().tool === 'laser' && t !== 'laser') this.unlase()
    this.finishText()
    this.ui.set({ tool: t })
    if (t !== 'select') this.select([])
    this.idle(this.pointer, toWorld(this.pointer, this.cam))
    this.redraw()
  }

  private key(e: KeyboardEvent) {
    const t = e.target as HTMLElement
    if (e.defaultPrevented || this.dive || t.closest?.('input, textarea, select, [contenteditable], [role=dialog], [role=menu]')) return
    const cmd = e.ctrlKey || e.metaKey
    const k = e.key.toLowerCase()
    this.gliding?.()
    const sel = this.chosen()
    const stop = () => e.preventDefault()
    if (e.code === 'Space') { if (t.closest?.('button')) return; stop(); this.space = true; if (!this.drag) this.cursor(); return }
    if (cmd) {
      if (k === 'z') { stop(); if (e.shiftKey) this.host.redo(); else this.host.undo() }
      else if (k === 'y') { stop(); this.host.redo() }
      else if (k === 'a') { stop(); this.select(this.scene.all().filter(this.scene.usable).map((o) => o.id)) }
      else if (k === 'd' && sel.length && this.canEdit) { stop(); void this.host.copyObjects(sel, { dx: 24, dy: 24 }).then((ids) => this.select(ids)) }
      else if (k === '=' || k === '+') { stop(); this.zoomTo(this.cam.z * 1.25) }
      else if (k === '-') { stop(); this.zoomTo(this.cam.z / 1.25) }
      else if (k === '0') { stop(); this.zoomTo(1) }
      return
    }
    if (e.altKey) return
    if (k === 'escape') {
      if (this.drag) this.cancel()
      else if (this.plain) this.host.leave('key')
      else if (this.ui.get().tool !== 'select') this.tool('select')
      else if (sel.length) this.select([])
      else if (this.scene.rest) this.scene.fadeRest(null)
      else this.host.leave('key')
      return
    }
    if (e.shiftKey && k === '1' || k === '!') { this.fit(); return }
    if (e.shiftKey && k === '2' || k === '@') { const b = boundsOf(sel, this.scene.get); if (b) this.flyTo(this.framing(b, 2)); return }
    if (k.startsWith('arrow')) {
      stop()
      const n = e.shiftKey ? 20 : 2
      const [dx, dy] = { arrowleft: [-n, 0], arrowright: [n, 0], arrowup: [0, -n], arrowdown: [0, n] }[k] ?? [0, 0]
      if (sel.length && this.canEdit) this.scene.patch(Object.fromEntries(sel.map((o) => [o.id, { x: o.x + dx, y: o.y + dy }])))
      else this.jump({ ...this.cam, x: this.cam.x + (dx * 10) / this.cam.z, y: this.cam.y + (dy * 10) / this.cam.z })
      return
    }
    if (k === 'enter' && sel.length === 1) {
      stop()
      if (sel[0].type === 'module') this.host.open(sel[0], 'click')
      else if (sel[0].type === 'chart') this.host.sheet?.(sel[0])
      else if (sel[0].type === 'doc') this.host.doc?.open(sel[0])
      else if (sel[0].type === 'image') this.host.look?.(sel[0])
      else if (isGrid(sel[0])) this.writeCell(sel[0], null, true)
      else if (sel[0].type !== 'draw') this.write(sel[0], false, null, true)
      return
    }
    if (k === 'a' && e.shiftKey) { stop(); this.arrange(); return }
    if (k === 'c' && !e.shiftKey && !this.plain) { if (sel.length) { stop(); this.host.comment(sel.at(-1)!) } return }
    if (k === 't' && e.shiftKey && !this.plain) { if (sel.length) { stop(); this.host.task?.(sel) } return }
    if (!this.canEdit) { const t = { h: 'hand', v: 'select', k: 'laser' }[k] as Tool | undefined; if (t) this.tool(t); return }
    if ((k === 'delete' || k === 'backspace') && sel.length) { stop(); this.host.removeObjects(sel); return }
    if (sel.length && (k === ']' || k === '}')) { this.restack(e.shiftKey ? 'front' : 'up'); return }
    if (sel.length && (k === '[' || k === '{')) { this.restack(e.shiftKey ? 'back' : 'down'); return }
    if (k === 'u' && sel.length && this.host.link) { stop(); this.host.link(sel.map((o) => o.id)); return }
    if (k === 'f' && !this.plain) { this.fadeRest(); return }
    const tools: Record<string, Tool> = {
      v: 'select', h: 'hand', r: 'rect', o: 'ellipse', d: 'diamond', a: 'link', l: 'line', p: 'pencil', k: 'laser', t: 'text', n: 'note', i: 'image', e: 'eraser', m: 'module',
    }
    if (tools[k] && !(this.plain && ['image', 'module'].includes(tools[k]))) { stop(); this.tool(tools[k]) }
  }

  // ── Commands used by the panels ────────────────────────────────────────────

  /** Change the style of the selection, or of whatever is drawn next. */
  restyle(p: Partial<Style>, settle = true) {
    const sel = this.chosen()
    this.ui.set((u) => ({ style: { ...u.style, ...p } }))
    if (!sel.length || !this.canEdit) return
    const changes = Object.fromEntries(sel.map((o) => {
      const n = { ...o, ...p }
      return [o.id, 'size' in p || 'font' in p ? { ...p, ...fitText(n) } : p]
    }))
    if (settle) this.scene.patch(changes)
    else this.scene.live(changes)
  }

  /** Finishes an arrangement that is still on its way. */
  private gliding: (() => void) | null = null
  /** Lay out what is selected: along its arrows, or as a grid. One step to undo. */
  arrange() {
    if (!this.canEdit || this.gliding) return
    const s = this.scene
    const moves = arrange(this.chosen(), s.all().filter((o) => s.presence(o) > 0), s.get)
    if (!moves || !Object.keys(moves).length) return moves ? this.host.say?.('This is already arranged.') : this.host.say?.('Select two or more things to arrange them.')
    // The places they come from and go to. Arrows let go of their bends on the way.
    const from = new Map(Object.keys(moves).map((id) => [id, s.get(id)!]))
    const start = performance.now()
    // Written while the last frame is still up, so that nothing falls back to where it was in between.
    const end = () => { this.gliding = null; s.patch(Object.fromEntries(Object.entries(moves).filter(([id]) => s.get(id)))) ; this.show() }
    if (this.calm) return end()
    let raf = 0
    const step = () => {
      const t = Math.min(1, (performance.now() - start) / 380)
      if (t === 1) return end()
      const k = 1 - (1 - t) ** 3
      s.live(Object.fromEntries(Object.entries(moves).map(([id, m]) => { const o = from.get(id)!; return [id, m.x === undefined ? leaning(o, m, k) : { x: lerp(o.x, m.x, k), y: lerp(o.y, m.y!, k) }] })))
      raf = requestAnimationFrame(step)
    }
    this.gliding = () => { cancelAnimationFrame(raf); end() }
    step()
  }
  /** Bring the selection into view, if some of it isn't. */
  private show() {
    const b = boundsOf(this.chosen(), this.scene.get)
    if (!b) return
    const [p, q] = [toScreen(b, this.cam), toScreen({ x: b.x + b.w, y: b.y + b.h }, this.cam)]
    if (p.x < 0 || p.y < 60 || q.x > this.w || q.y > this.ht - 60) this.flyTo(this.framing(b, Math.min(this.cam.z, 2)))
  }

  restack(how: 'front' | 'back' | 'up' | 'down') {
    const s = this.scene
    const ids = new Set(this.ui.get().sel)
    const all = s.all()
    const picked = all.filter((o) => ids.has(o.id))
    const rest = all.filter((o) => !ids.has(o.id))
    if (!picked.length || !rest.length) return
    let at: number // how many of the others end up below
    if (how === 'front') at = rest.length
    else if (how === 'back') at = 0
    else {
      // One level means past the next object it actually overlaps, so every press shows.
      const b = boundsOf(picked, s.get)!
      const over = (o: Obj) => { const x = bounds(o, s.get); return x.x < b.x + b.w && b.x < x.x + x.w && x.y < b.y + b.h && b.y < x.y + x.h }
      const below = (o: Obj, p: Obj) => all.indexOf(o) < all.indexOf(p)
      const up = how === 'up'
      const edge = up ? picked.at(-1)! : picked[0]
      const next = up ? rest.find((o) => below(edge, o) && over(o)) : rest.findLast((o) => below(o, edge) && over(o))
      if (!next) return
      at = rest.indexOf(next) + (up ? 1 : 0)
    }
    const keys = s.keys(rest[at - 1]?.z ?? null, rest.slice(at).find((o) => o.z > (rest[at - 1]?.z ?? ''))?.z ?? null, picked.length)
    s.patch(Object.fromEntries(picked.map((o, i) => [o.id, { z: keys[i] }])))
  }

  // ── Overlay ────────────────────────────────────────────────────────────────

  private drawTop(dt: number): boolean {
    const g = this.h
    g.setTransform(this.dpr, 0, 0, this.dpr, 0, 0)
    g.clearRect(0, 0, this.w, this.ht)
    const { sel, tool, editing } = this.ui.get()
    const blue = paint('blue')
    const S = (p: Pt) => toScreen(p, this.cam)
    const trace = (pts: Pt[], close = true) => {
      g.beginPath()
      pts.map(S).forEach((p, i) => (i ? g.lineTo(p.x, p.y) : g.moveTo(p.x, p.y)))
      if (close) g.closePath()
    }
    g.lineJoin = 'round'

    const d = this.drag
    if (this.hover && !sel.includes(this.hover.id) && (!d || d.t === 'link' || d.t === 'end')) {
      const o = this.scene.drawn(this.hover.id)
      if (o) {
        g.strokeStyle = blue
        g.globalAlpha = 0.55
        g.lineWidth = d || tool === 'link' ? 3 : 1.5
        if (o.type === 'link') trace(route(o, this.scene.drawn).pts, false)
        else trace(o.type === 'draw' && !o.closed ? corners(o).map((p) => turn(p, mid(o), o.angle)) : outline(o))
        g.stroke()
        g.globalAlpha = 1
      }
    }

    const typing = this.cell && editing && this.scene.drawn(editing)
    const box = typing && cellBox(typing, this.cell!)
    if (typing && box) {
      g.strokeStyle = blue
      g.lineWidth = 2
      trace(corners(box).map((p) => turn(p, mid(typing), typing.angle)))
      g.stroke()
    }
    const picked = sel.map((id) => this.scene.drawn(id)).filter((o): o is Obj => !!o)
    if (picked.length && !editing) {
      g.strokeStyle = blue
      g.lineWidth = 1.5
      if (picked.length > 1) {
        g.globalAlpha = 0.5
        for (const o of picked.slice(0, 400)) {
          if (o.type === 'link') trace(route(o, this.scene.drawn).pts, false)
          else trace(corners(o).map((p) => turn(p, mid(o), o.angle)))
          g.stroke()
        }
        g.globalAlpha = 1
      }
      const handle = (p: Pt, round = false) => {
        const q = S(p)
        g.beginPath()
        if (round) g.arc(q.x, q.y, 5, 0, 7)
        else g.roundRect(q.x - 4.5, q.y - 4.5, 9, 9, 2.5)
        g.fillStyle = theme().dark ? '#16161a' : '#ffffff'
        g.fill()
        g.stroke()
      }
      if (picked.length === 1 && picked[0].type === 'link') {
        const r = route(picked[0], this.scene.drawn)
        g.globalAlpha = 0.35
        trace(r.pts, false)
        g.stroke()
        g.globalAlpha = 1
        if (this.canEdit) { handle(r.a, true); handle(r.b, true); handle(r.mid, true) }
      } else {
        const { box, angle } = this.frameOf(picked)
        const c = mid(box!)
        trace(corners(box!).map((p) => turn(p, c, angle)))
        g.stroke()
        if (this.canEdit && d?.t !== 'move') {
          for (const [i, [u, v]] of HANDLES.entries()) {
            if (this.handled(picked, i) || i % 2 && (picked.length > 1 || (i % 4 === 1 ? box!.w : box!.h) * this.cam.z < 40)) continue
            handle(turn({ x: box!.x + box!.w * u, y: box!.y + box!.h * v }, c, angle))
          }
          if (picked.length === 1) handle(this.knob(box!, angle, isGrid(picked[0]) ? 42 : 24), true)
        }
      }
    }

    if (d?.t === 'marquee' || d?.t === 'module') {
      const b = boxOf([d.from, d.to])
      const q = S(b)
      g.strokeStyle = d.t === 'module' ? paint('red') : blue
      g.lineWidth = d.t === 'module' ? 2.5 : 1.25
      g.beginPath()
      g.roundRect(q.x, q.y, b.w * this.cam.z, b.h * this.cam.z, d.t === 'module' ? 14 : 3)
      g.globalAlpha = 0.1
      g.fillStyle = g.strokeStyle
      g.fill()
      g.globalAlpha = 1
      g.stroke()
    }
    if (this.snaps) {
      g.strokeStyle = paint('red')
      g.lineWidth = 1
      g.beginPath()
      for (const x of this.snaps.x) { const q = S({ x, y: 0 }).x; g.moveTo(q, 0); g.lineTo(q, this.ht) }
      for (const y of this.snaps.y) { const q = S({ x: 0, y }).y; g.moveTo(0, q); g.lineTo(this.w, q) }
      g.globalAlpha = 0.6
      g.stroke()
      g.globalAlpha = 1
    }
    if (tool === 'eraser' && (this.pointers.size || !matchMedia('(hover: none)').matches)) {
      g.strokeStyle = paint('ink')
      g.lineWidth = 1.5
      g.beginPath()
      g.arc(this.pointer.x, this.pointer.y, 8, 0, 7)
      g.stroke()
    }
    this.drawLinks(g)
    const flash = this.drawFlash(g, dt)
    const lit = this.laser.draw(g, this.cam, this.calm)
    const eased = this.drawCarry(dt, performance.now())
    this.drawAim(g)
    return this.drawPeers(g, dt) || lit || eased || flash
  }

  private drawPeers(g: CanvasRenderingContext2D, dt: number): boolean {
    let busy = false
    const dark = theme().dark
    for (const p of this.scene.peers.values()) {
      g.strokeStyle = p.user.color
      g.lineWidth = 1.5
      for (const id of p.sel.slice(0, 60)) {
        const o = this.scene.drawn(id)
        if (!o || this.scene.presence(o) === 0) continue
        const b = grow(bounds(o, this.scene.drawn), 4 / this.cam.z)
        const q = toScreen(b, this.cam)
        g.globalAlpha = 0.8
        g.beginPath()
        g.roundRect(q.x, q.y, b.w * this.cam.z, b.h * this.cam.z, 4)
        g.stroke()
        g.globalAlpha = 1
      }
    }
    for (const id of this.cursors.keys()) if (!this.scene.peers.get(id)?.cursor) this.cursors.delete(id)
    for (const p of this.scene.peers.values()) {
      if (!p.cursor) continue
      const c = this.cursors.get(p.client) ?? { ...p.cursor }
      const k = this.calm ? 1 : 1 - Math.exp(-dt / 45)
      c.x = lerp(c.x, p.cursor.x, k)
      c.y = lerp(c.y, p.cursor.y, k)
      this.cursors.set(p.client, c)
      if (dist(c, p.cursor) * this.cam.z > 0.3) busy = true
      const q = toScreen(c, this.cam)
      if (q.x < -40 || q.y < -40 || q.x > this.w + 40 || q.y > this.ht + 40) continue
      this.drawCursor(g, q, p, dark, this.laser.on(p.client))
    }
    return busy
  }
  private drawCursor(g: CanvasRenderingContext2D, q: Pt, p: Peer, dark: boolean, laser: boolean) {
    g.save()
    g.translate(q.x, q.y)
    g.beginPath()
    if (!laser) {
      g.moveTo(0, 0); g.quadraticCurveTo(3, 9, 4.6, 18.5); g.quadraticCurveTo(7, 14, 9.2, 12.2); g.quadraticCurveTo(13, 10.6, 17.4, 10); g.quadraticCurveTo(8, 6, 0, 0)
      g.closePath()
      g.fillStyle = p.user.color
      g.strokeStyle = dark ? '#111' : '#fff'
      g.lineWidth = 2.5
      g.stroke()
      g.fill()
    }
    g.fillStyle = p.user.color
    g.font = `13px ${FONTS.doodle}`
    const w = g.measureText(p.user.name).width
    g.beginPath()
    g.roundRect(14, 17, w + 14, 21, 7)
    g.fill()
    g.fillStyle = '#fff'
    g.textBaseline = 'middle'
    g.fillText(p.user.name, 21, 28)
    g.restore()
  }

  /** Bring a point to the middle of the screen, close enough to see. */
  goTo(p: Pt) { const z = Math.max(this.cam.z, 0.5); this.flyTo({ z, x: p.x - this.w / 2 / z, y: p.y - this.ht / 2 / z }) }
  /** Everything but the selection nearly vanishes, for this person only. */
  fadeRest = () => {
    const s = this.scene
    const { sel } = this.ui.get()
    if (s.rest || !sel.length) return s.fadeRest(null)
    s.fadeRest({ ids: sel, name: sel.length === 1 ? 'the selection' : `${sel.length} selected` })
  }

  /** The screen position just above the selection, for its floating toolbar. */
  selectionBox(): Box | null {
    const sel = this.chosen()
    const b = boundsOf(sel, this.scene.get)
    return b && { ...toScreen(b, this.cam), w: b.w * this.cam.z, h: b.h * this.cam.z }
  }
  /** Where an object is on screen this frame, or null while it is hidden. */
  screenBox(id: string): Box | null {
    const o = this.scene.drawn(id) ?? this.scene.get(id)
    if (!o || !this.scene.presence(o)) return null
    const b = bounds(o, this.scene.drawn)
    return { ...toScreen(b, this.cam), w: b.w * this.cam.z, h: b.h * this.cam.z }
  }
  /** Bring an object into view, unless it already is. */
  reveal(id: string) {
    const o = this.scene.get(id)
    const b = this.screenBox(id)
    if (!o || !b) return
    if (b.x > 60 && b.y > 80 && b.x + b.w < this.w - Math.min(340, this.w * 0.2) && b.y + b.h < this.ht - 90 && Math.max(b.w, b.h) > 40) return
    this.flyTo(this.framing(bounds(o, this.scene.get), 1, Math.min(200, this.w * 0.14)))
  }
  cardFor = (module: string): Obj | undefined => this.scene.all().find((o) => o.module === module)
  titleOf = (id: string) => mod(id)?.title ?? world.get().me?.name ?? ''
}

type Find = (id: string) => Obj | undefined
const freed = (o: Obj, find: Find): Obj => {
  const r = route(o, find)
  return { ...o, x: r.a.x, y: r.a.y, w: r.b.x - r.a.x, h: r.b.y - r.a.y, from: null, to: null }
}
/** Objects as they stand without the rest: connectors let go of whatever stays behind, and keep their place. */
export function loose(list: Obj[], find: Find): Obj[] {
  const ids = new Set(list.map((o) => o.id))
  const kept = (a: Anchor | null) => (a && ids.has(a.id) ? a : null)
  return list.map((o) => (o.source && !ids.has(o.source) ? holding(o, find) : o.type === 'link' && (o.from || o.to) && (kept(o.from) !== o.from || kept(o.to) !== o.to) ? { ...freed(o, find), from: kept(o.from), to: kept(o.to) } : o))
}
/** A connector part of the way to other bends and other places to hold on to. */
function leaning(o: Obj, m: Partial<Obj>, k: number): Partial<Obj> {
  const hold = (a: Anchor | null, b: Anchor | null | undefined) => (a && b && a.id === b.id ? { ...b, u: lerp(a.u, b.u, k), v: lerp(a.v, b.v, k) } : b ?? null)
  return { bend: [lerp(o.bend[0], m.bend![0], k), lerp(o.bend[1], m.bend![1], k)], from: hold(o.from, m.from), to: hold(o.to, m.to) }
}
const short = (t: string) => (t.length > 28 ? `${t.slice(0, 26)}…` : t)
const chunk = (f: number[]): Pt[] => { const out: Pt[] = []; for (let i = 0; i < f.length; i += 3) out.push({ x: f[i], y: f[i + 1] }); return out }

/** Build a freehand object from absolute points. */
function inkFrom(o: Obj, pts: number[], final = false): Obj {
  const b = boxOf(chunk(pts))
  const r = (n: number) => (final ? Math.round(n * 100) / 100 : n)
  const rel = pts.map((v, i) => r(i % 3 === 0 ? v - b.x : i % 3 === 1 ? v - b.y : v))
  const [w, h] = [Math.max(1, b.w), Math.max(1, b.h)]
  return { ...o, x: b.x, y: b.y, w, h, pw: w, ph: h, pts: rel }
}

/** Zoom on a curve that feels even, keeping both ends' centres on course. */
function between(a: Cam, b: Cam, t: number, w: number, h: number): Cam {
  if (t >= 1) return b
  const z = Math.exp(lerp(Math.log(a.z), Math.log(b.z), t))
  // Blend in screen space of the changing zoom, so the flight heads straight for its target.
  const k = Math.abs(a.z - b.z) < 1e-6 ? t : (1 / a.z - 1 / z) / (1 / a.z - 1 / b.z)
  const [ax, ay, bx, by] = [a.x + w / 2 / a.z, a.y + h / 2 / a.z, b.x + w / 2 / b.z, b.y + h / 2 / b.z]
  return { z, x: lerp(ax, bx, k) - w / 2 / z, y: lerp(ay, by, k) - h / 2 / z }
}
