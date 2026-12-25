import { DEFAULTS, type Group, type Obj, type TreeModule } from '../../../shared/model.ts'
import { dist, mid, type Box, type Pt } from '../engine/geom.ts'
import type { Patch, Peer, Scene } from '../engine/scene.ts'
import { isGrid, lines } from '../engine/table.ts'
import { FONTS } from '../engine/text.ts'
import { ground, paint, theme } from '../engine/theme.ts'
import * as draw from '../learn/draw.ts'
import { TORN } from '../ui/icons.tsx'

/**
 * The rabbit hole behind the sign-in card: a handful of small worlds, each showing one
 * thing Rift does, with a module card that leads to the next. They repeat, so it never
 * ends. What stands in them are ordinary objects that work as they do inside: numbers
 * feed charts, items get ticked, connectors follow. The stick figure is one too.
 */

type Level = { title: string; color: string; ground: string; head: string; sub: string; says: string[] }
export const LEVELS: Level[] = [
  { title: 'Back at the start', color: 'blue', ground: 'paper', head: '', sub: '', says: ['hello, come on in', 'you can move me'] },
  { title: 'Numbers that move', color: 'orange', ground: 'yellow.soft', head: 'Numbers you can play with', sub: 'Change one in the table. Tap a chart for another look.', says: ['try a number', 'more this way'] },
  { title: 'A sprint, start to finish', color: 'teal', ground: 'green.soft', head: 'Plans that keep themselves', sub: 'Tick something off and watch the sprint fill up.', says: ['nearly there', 'come, meet others'] },
  { title: 'Better together', color: 'pink', ground: 'red.soft', head: 'One canvas, everyone on it', sub: 'Move a note yourself. This is how it looks with others around.', says: ['room for everyone', 'follow me'] },
  { title: 'Everything connects', color: 'purple', ground: '#2b2147', head: 'Connections that hold', sub: 'Drag any of these. The arrows come along.', says: ['join the dots', 'one more level'] },
  { title: 'Deeper still', color: 'red', ground: 'blue.soft', head: 'Modules inside modules', sub: 'As deep as your ideas go.', says: ['any way is fine', 'keep going'] },
]
export const levelOf = (depth: number) => LEVELS[depth % LEVELS.length]
export const holeId = (depth: number) => `hole-${depth % LEVELS.length}`

/** The levels as modules, so the canvas shows and opens their cards like any others. */
export const holes = (): TreeModule[] => LEVELS.map((l, i) => ({
  id: `hole-${i}`, parentId: `hole-${(i + LEVELS.length - 1) % LEVELS.length}`, title: l.title, color: l.color,
  rank: 1, canEdit: true, canDelete: false, canManage: false, canSnapshot: false, canDetach: false, private: false, place: null, linked: false, shared: false,
  objects: 1, updatedAt: 0, snapshot: false, origin: null, waiting: 0, off: false, owner: null,
}))

const roomy = (w: number) => w > 980
/** Where the card to the next level hangs, clear of the sign-in form. */
export function doorOf(w: number, h: number): Box {
  if (roomy(w)) { const cw = Math.min(290, w / 2 - 260); return { x: w / 2 - cw - 60, y: -cw * 0.36 + 20, w: cw, h: cw * 0.72 } }
  const ch = Math.min(130, h / 2 - 250)
  return { x: w / 2 - 188, y: h / 2 - Math.max(84, ch) - 34, w: 168, h: Math.max(84, ch) }
}
/** The open space where a level's centrepiece goes. */
function stageOf(w: number, h: number): Pt & { s: number } {
  return roomy(w) ? { x: -w / 4 - 88, y: 0, s: Math.min(1.3, (w / 2 - 175) / 400) } : { x: 0, y: -h / 4 - 95, s: Math.min(0.62, (h / 2 - 190) / 330) }
}
/** Where the figure stands, and how big it is. */
const spotOf = (w: number, h: number): Pt & { s: number } => {
  const door = doorOf(w, h)
  if (!roomy(w)) return { x: door.x - 62, y: door.y + door.h + 10, s: 0.62 }
  const s = Math.min(door.w / 290, (h / 2 - door.y - door.h - 40) / 200)
  return { x: Math.max(door.x + 10, 178 + 78 * s), y: Math.min(h / 2 - 22, door.y + door.h + 236 * s), s }
}

const NIGHT = '#e6dcff'
const inkOf = (level: number) => (LEVELS[level].ground.startsWith('#') ? NIGHT : 'ink')

// ── The stick figure ─────────────────────────────────────────────────────────

/** Its dots, from the feet up, and what holds them together. */
const JOINTS = {
  head: [0, -178], neck: [0, -146], hip: [0, -86], elbowL: [-29, -118], handL: [-44, -84], elbowR: [30, -124], handR: [58, -140],
  kneeL: [-13, -45], footL: [-24, -5], kneeR: [14, -45], footR: [26, -5],
} as const
type Joint = keyof typeof JOINTS
const NAMES = Object.keys(JOINTS) as Joint[]
const BONES: [Joint, Joint][] = [['neck', 'elbowL'], ['elbowL', 'handL'], ['neck', 'elbowR'], ['elbowR', 'handR'], ['hip', 'kneeL'], ['kneeL', 'footL'], ['hip', 'kneeR'], ['kneeR', 'footR'], ['neck', 'hip'], ['head', 'neck']]
/** Not drawn; it only keeps the back straight. */
const SPINE: [Joint, Joint] = ['head', 'hip']
export const FIGURE: Group = { id: 'figure', name: 'Stick figure', hidden: false, locked: false, faded: false }
type Stance = Record<Joint, Pt>

/** What moves to put the dots there: the dots, and the lines between them. */
function stance(at: Stance, find: (id: string) => Obj | undefined): Record<string, Patch> {
  const out: Record<string, Patch> = {}
  for (const n of NAMES) { const o = find(`f:${n}`); if (o) out[o.id] = { x: at[n].x - o.w / 2, y: at[n].y - o.h / 2 } }
  for (const [a, b] of BONES) if (find(`f:${a}-${b}`)) out[`f:${a}-${b}`] = { x: at[a].x, y: at[a].y, w: at[b].x - at[a].x, h: at[b].y - at[a].y }
  return out
}
const standing = (find: (id: string) => Obj | undefined): Stance | null => {
  const at: Partial<Stance> = {}
  for (const n of NAMES) { const o = find(`f:${n}`); if (!o) return null; at[n] = mid(o) }
  return at as Stance
}
/** Pull one dot somewhere. The others follow, because the limbs keep their length. */
function pull(s: Scene, joint: Joint, to: Pt, size: number): Record<string, Patch> {
  const at = standing(s.get)
  if (!at) return {}
  at[joint] = to
  for (let i = 0; i < 24; i++) for (const [a, b] of [...BONES, SPINE]) {
    const [p, q] = [at[a], at[b]]
    const long = Math.hypot(JOINTS[a][0] - JOINTS[b][0], JOINTS[a][1] - JOINTS[b][1]) * size
    const now = dist(p, q) || 0.01
    const k = (now - long) / now
    const [ka, kb] = a === joint ? [0, 1] : b === joint ? [1, 0] : [0.5, 0.5]
    at[a] = { x: p.x + (q.x - p.x) * k * ka, y: p.y + (q.y - p.y) * k * ka }
    at[b] = { x: q.x - (q.x - p.x) * k * kb, y: q.y - (q.y - p.y) * k * kb }
  }
  return stance(at, s.get)
}

/** The still part of a level. The page is a real canvas, so visitors can draw all over it. */
export function furnish(depth: number, w: number, h: number): Obj[] {
  const all: Obj[] = []
  const level = depth % LEVELS.length
  const { head, sub } = LEVELS[level]
  const put = (o: object) => { const z = `a${'0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz'[all.length]}`; all.push({ ...DEFAULTS, ...o, z, seed: 11 + all.length * 7 } as Obj) }
  const add = (id: string, type: Obj['type'], x: number, y: number, ow: number, oh: number, more: Partial<Obj> = {}) => put({ id, type, x, y, w: ow, h: oh, ...more })
  const [l, r, t, b] = [-w / 2, w / 2, -h / 2, h / 2]
  const wide = roomy(w)
  const ink = inkOf(level)
  // A column on the left, or the strip above the form.
  const cw = wide ? Math.min(520, w / 2 - 262) : w - 40
  const cx = wide ? Math.max(l + 56, stageOf(w, h).x - cw / 2) : l + 20
  const top = wide ? t + Math.max(34, h * 0.075) + Math.max(0, h - 800) * 0.3 : t + 64
  if (head) {
    add('head', 'text', cx, top, cw, wide ? 44 : 28, { text: head, size: wide ? Math.min(34, cw / 13.6) : 21, align: 'left', wrap: true, stroke: ink })
    if (wide) add('sub', 'text', cx, top + 48, cw, 50, { text: sub, size: 18, align: 'left', wrap: true, stroke: ink, font: 'plain' })
  }
  const y = top + (wide ? 116 : 34)
  const room = wide ? b - 78 - y : -205 - y
  switch (level) {
    case 0:
      if (wide) add('note', 'note', r - 230, t + 50, 140, 140, { fill: 'red', stroke: 'none', rough: 0, text: 'draw here while you wait', size: 21, angle: 0.06 })
      else add('note', 'text', r - 110, t + 22, 100, 50, { text: 'draw here while you wait', size: 15, align: 'left', wrap: true, stroke: 'red' })
      break
    case 1: {
      const cells = [['Day', 'Tea', 'Coffee'], ['Mon', '14', '22'], ['Tue', '18', '17'], ['Wed', '26', '12'], ['Thu', '21', '19'], ['Fri', '32', '28']]
      const tall = Math.min(270, room - 226)
      const ch = wide ? Math.max(110, tall) : room
      put(draw.chart('bars', cx, y, 'numbers', wide ? 'Cups a day' : '', 'bar', { w: Math.min(cw, 480), h: ch, size: wide ? 14 : 11, stroke: ink }))
      // On a phone the table is out of sight, and the chart still reads from it.
      put(draw.table('numbers', cx, wide ? y + ch + 20 : t - 600, cells, [86, 92, 92], { size: 16, fill: 'yellow', stroke: ink }))
      if (wide && h > 640) put(draw.chart('share', r - 60 - doorOf(w, h).w, top, 'numbers', 'All week', 'area', { w: doorOf(w, h).w, h: Math.min(230, doorOf(w, h).y - top - 24), size: 13, stroke: ink, stack: true }))
      break
    }
    case 2: {
      const items = ['Sketch the idea', 'Ask around', 'Build the first one', 'Try it with friends', 'Celebrate']
      put(draw.list('todo', cx, y, wide ? items : items.slice(0, 3), 2, Math.min(cw, wide ? 300 : 210)))
      if (!wide) all.at(-1)!.size = 15
      break
    }
    case 3: {
      const [colW, colH] = wide ? [Math.min(200, cw / 2 - 12), Math.min(380, room)] : [cw / 2 - 8, room]
      for (const [i, name] of ['to do', 'done'].entries()) {
        const x = cx + i * (colW + (wide ? 24 : 16))
        add(`col${i}`, 'rect', x, y, colW, colH, { stroke: ink, width: 2 })
        if (wide) add(`name${i}`, 'text', x + 16, y + 12, 100, 28, { text: name, size: 21, align: 'left' })
      }
      const [nw, nh] = wide ? [colW - 32, Math.min(76, (colH - 70) / 3 - 10)] : [colW - 20, Math.min(40, colH / 2 - 10)]
      const notes = ['Pick a name', 'Draw the map', 'Say hello']
      notes.slice(0, wide ? 3 : 2).forEach((text, i) => add(`n${i}`, 'note', cx + (wide ? 16 : 10), y + (wide ? 50 : 8) + i * (nh + (wide ? 12 : 6)), nw, nh, { text, size: wide ? 19 : 15, stroke: 'none', rough: 0, fillStyle: 'solid', fill: ['yellow', 'blue.soft', 'green.soft'][i] }))
      break
    }
    case 4: {
      add('moon', 'ellipse', wide ? r - 150 : r - 82, t + (wide ? 56 : 24), wide ? 92 : 46, wide ? 92 : 46, { stroke: NIGHT, fill: 'yellow', fillStyle: 'solid', width: 2 })
      const [sw, sh] = wide ? [cw, Math.min(430, room)] : [cw, room]
      const k = wide ? 1 : 0.55
      const place = (id: string, type: Obj['type'], u: number, v: number, ow: number, oh: number, fill: string) =>
        add(id, type, cx + u * (sw - ow * k), y + v * (sh - oh * k), ow * k, oh * k, { text: id, fill, fillStyle: 'solid', stroke: NIGHT, size: 22 * k, width: 2.2 })
      const list: Parameters<typeof place>[] = wide
        ? [['idea', 'ellipse', 0.02, 0.05, 120, 92, '#5a3fb0'], ['sketch', 'rect', 0.95, 0.2, 128, 80, '#2f6fd6'], ['build', 'diamond', 0.85, 0.95, 148, 128, '#c2453f'], ['share', 'rect', 0.05, 0.78, 118, 78, '#1f8a70']]
        : [['idea', 'ellipse', 0, 0, 120, 92, '#5a3fb0'], ['sketch', 'rect', 0.5, 1, 128, 80, '#2f6fd6'], ['share', 'rect', 1, 0.3, 118, 78, '#1f8a70']]
      for (const p of list) place(...p)
      list.forEach(([from], i) => { if (wide || i < list.length - 1) add(`l${i}`, 'link', 0, 0, 0, 0, { from: { id: from, u: 0.5, v: 0.5 }, to: { id: list[(i + 1) % list.length][0], u: 0.5, v: 0.5 }, stroke: 'yellow', width: 2.6, bend: wide ? [i % 2 ? 26 : 0, i % 2 ? 0 : i ? 26 : -26] : [0, 0] }) })
      break
    }
    case 5: {
      // A module tree, as it looks from the inside.
      const tree: [number, string, string, number][] = [[0, 'Studio', 'blue', -1], [1, 'Website', 'orange', 0], [2, 'Front page', 'yellow', 1], [2, 'Shop', 'yellow', 1], [1, 'App', 'teal', 0], [2, 'First steps', 'green', 4], [3, 'A tiny idea', 'pink', 5]]
      const rows = wide ? tree : tree.slice(0, 3)
      const gap = Math.min(58, room / rows.length)
      const [step, bw, bh] = [Math.min(46, (cw - 150) / 3), wide ? 148 : 112, gap - (wide ? 14 : 7)]
      for (const [i, [deep, text, hue]] of rows.entries()) add(`t${i}`, 'rect', cx + deep * step, y + i * gap, bw, bh, { text, size: wide ? 18 : 14, fill: `${hue}.soft`, fillStyle: 'solid', stroke: hue === 'yellow' ? 'orange' : hue, width: 2 })
      for (const [i, [, , , up]] of rows.entries()) if (up >= 0) add(`u${i}`, 'link', 0, 0, 0, 0, { from: { id: `t${up}`, u: 0.12, v: 0.5 }, to: { id: `t${i}`, u: 0.5, v: 0.5 }, bend: [-(16 + step * 0.4), 8], headB: 'none', width: 2 })
      break
    }
  }
  const f = spotOf(w, h)
  for (const [a, c] of BONES) add(`f:${a}-${c}`, 'link', f.x + JOINTS[a][0] * f.s, f.y + JOINTS[a][1] * f.s, (JOINTS[c][0] - JOINTS[a][0]) * f.s, (JOINTS[c][1] - JOINTS[a][1]) * f.s, { stroke: ink, width: 4.5 * f.s, headB: 'none', group: FIGURE.id, rough: 0.6 })
  for (const n of NAMES) {
    const d = (n === 'head' ? 40 : 13) * (n === 'head' ? f.s : Math.max(0.85, f.s))
    add(`f:${n}`, 'ellipse', f.x + JOINTS[n][0] * f.s - d / 2, f.y + JOINTS[n][1] * f.s - d / 2, d, d, { stroke: n === 'head' ? ink : 'blue', fill: n === 'head' ? 'yellow' : 'paper', fillStyle: 'solid', width: n === 'head' ? 2.6 : 2.2, group: FIGURE.id, rough: 0.5 })
  }
  const next = holeId(depth + 1)
  add(`p:${next}`, 'module', 0, 0, 0, 0, { module: next, ...doorOf(w, h) })
  return all
}

// ── Taking part ──────────────────────────────────────────────────────────────

const reachOf = (touch: boolean) => (touch ? 24 : 15)
const jointAt = (s: Scene, p: Pt, touch: boolean): Joint | null => {
  const at = standing(s.get)
  if (!at) return null
  const near = (n: Joint) => dist(at[n], p) - (n === 'head' ? 14 : 0)
  const best = NAMES.reduce((x, n) => (near(n) < near(x) ? n : x))
  return near(best) <= reachOf(touch) ? best : null
}
/** Things a visitor can push around. */
const loose = (o: Obj) => ['rect', 'ellipse', 'diamond', 'note'].includes(o.type) && o.fill !== 'none' && !!o.text
const KINDS = ['bar', 'line', 'area', 'pie'] as const

/** What pressing here does, if it isn't drawing: a way to drag, or `cell` to write in a table or tick an item. */
export function press(s: Scene, a: Act, p: Pt, o: Obj | null, touch: boolean): ((p: Pt) => Record<string, Patch>) | 'cell' | 'done' | null {
  const joint = jointAt(s, p, touch)
  const inside = (q: Pt) => ({ x: Math.max(-a.w / 2 + 12, Math.min(a.w / 2 - 12, q.x)), y: Math.max(-a.h / 2 + 12, Math.min(a.h / 2 - 12, q.y)) })
  if (joint) { a.posed = true; const size = spotOf(a.w, a.h).s; return (q) => pull(s, joint, inside(q), size) }
  if (!o) return null
  if (isGrid(o)) return 'cell'
  if (o.type === 'chart') { s.patch({ [o.id]: { chart: KINDS[(KINDS.indexOf(o.chart as 'bar') + 1) % KINDS.length] } }); return 'done' }
  if (!loose(o)) return null
  const [dx, dy] = [o.x - p.x, o.y - p.y]
  return (q) => { const at = inside(q); return { [o.id]: { x: at.x + dx, y: at.y + dy } } }
}
/** How the pointer looks over it. */
export const hint = (s: Scene, p: Pt, o: Obj | null): string | null =>
  jointAt(s, p, false) ? 'grab' : !o ? null : o.type === 'chart' ? 'pointer' : o.type === 'list' ? 'pointer' : o.type === 'table' ? 'text' : loose(o) ? 'grab' : null

const OTHERS = [{ id: 'a', name: 'Quiet Otter', color: '#1d6fd8', guest: true }, { id: 'b', name: 'Brisk Heron', color: '#c23b72', guest: true }]
/** Two others on the level about working together. */
export function company(s: Scene, depth: number) {
  if (depth % LEVELS.length === 3) OTHERS.forEach((user, client) => s.peers.set(client, { client, user, cursor: null, sel: [], at: 0 }))
}
const HEART = Array.from({ length: 40 }, (_, i): Pt => { const a = (i / 39) * Math.PI * 2; return { x: 16 * Math.sin(a) ** 3, y: -(13 * Math.cos(a) - 5 * Math.cos(2 * a) - 2 * Math.cos(3 * a) - Math.cos(4 * a)) } })

/** What moves by itself, moment by moment. It stands still while a visitor is doing something. */
export function liven(s: Scene, now: number, a: Act, busy: boolean) {
  if (busy) { a.moving = false; return }
  const here = Math.max(0, (now - a.since) / 1000)
  const live: Record<string, Patch> = {}
  // The figure waves at the start of each phrase, until someone poses it.
  const at = a.posed ? null : standing((id) => s.saved(id))
  const k = here % LASTS
  const wave = ease((k - 0.2) / 0.35) * (1 - ease((k - 2.7) / 0.5))
  if (at && wave > 0) {
    const { s: size } = spotOf(a.w, a.h)
    const to = (n: Joint, x: number, y: number) => { at[n] = { x: mix(at[n].x, at.neck.x + x * size, wave), y: mix(at[n].y, at.neck.y + y * size, wave) } }
    to('elbowR', 31, -7)
    to('handR', 47 + Math.sin(here * 9) * 12, -40 + Math.abs(Math.sin(here * 9)) * 3)
    const all = stance(at, s.saved)
    for (const id of ['f:elbowR', 'f:handR', 'f:neck-elbowR', 'f:elbowR-handR']) live[id] = all[id]
  }
  const [one, two] = [s.peers.get(0), s.peers.get(1)]
  const note = s.saved('n1')
  const [from, to] = [s.saved('col0'), s.saved('col1')]
  if (one && two && note && from && to) {
    // One takes a note over to the other side and, a while later, back.
    const t = here % 14
    const over = ease((t - 1.6) / 1.7) * (1 - ease((t - 8) / 1.7))
    const step = { x: (to.x - from.x) * over, y: Math.sin(over * Math.PI) * -18 }
    const held = (t > 1.3 && t < 3.6) || (t > 7.7 && t < 10)
    if (over) live[note.id] = { x: note.x + step.x, y: note.y + step.y }
    const grip = { x: note.x + step.x + note.w * 0.7, y: note.y + step.y + note.h * 0.62 }
    const away = { x: Math.sin(here * 0.9) * 26, y: 54 + Math.cos(here * 0.7) * 16 }
    const near = held ? 1 : Math.max(ease((t - 0.4) / 0.9) * (1 - ease((t - 3.6) / 0.8)), ease((t - 6.8) / 0.9) * (1 - ease((t - 10) / 0.8)))
    s.peers.set(0, { ...one, cursor: { x: grip.x + away.x * (1 - near), y: grip.y + away.y * (1 - near) }, sel: held ? [note.id] : [] })
    s.peers.set(1, { ...two, cursor: heartTip(a, here).at } satisfies Peer)
  }
  if (Object.keys(live).length || a.moving) s.live(Object.keys(live).length ? live : null)
  a.moving = Object.keys(live).length > 0
}
/** The other one draws a heart, over and over. */
function heartTip(a: Act, here: number) {
  const wide = roomy(a.w)
  const door = doorOf(a.w, a.h)
  const [cx, cy, k] = wide ? [door.x + door.w / 2 - 10, (-a.h / 2 + door.y) / 2, Math.min(4.6, a.h / 170)] : [a.w / 2 - 62, -a.h / 2 + 84, 1]
  const t = here % 9
  const share = Math.max(0, Math.min(1, (t - 0.8) / 2.6))
  const pts = HEART.map((p) => ({ x: cx + p.x * k, y: cy + p.y * k }))
  const i = Math.round(share * (pts.length - 1))
  const rest = ease((t - 3.6) / 1.2)
  const at = { x: pts[i].x + rest * 34, y: pts[i].y + rest * 40 + Math.sin(here) * 5 * rest }
  return { at, pts: pts.slice(0, i + 1), ink: 1 - ease((t - 7.4) / 1.1) }
}

// ── Moving things ────────────────────────────────────────────────────────────

const noise = (n: number) => { const x = Math.sin(n * 127.1) * 43758.5453; return (x - Math.floor(x)) * 2 - 1 }
const loop = (v: number, span: number) => ((v % span) + span) % span
const mix = (a: number, b: number, k: number) => a + (b - a) * k
const ease = (k: number) => { const c = Math.max(0, Math.min(1, k)); return c * c * (3 - 2 * c) }
type P = [number, number]
type Ink = { fill?: string | null; stroke?: string | null; width?: number; wild?: number }

/** Draws like a flip book: every line is redrawn slightly differently a few times a second. */
class Pen {
  g: CanvasRenderingContext2D
  t: number
  private boil: number
  private n = 0
  constructor(g: CanvasRenderingContext2D, now: number, calm: boolean) {
    this.g = g
    this.t = calm ? 0.4 : now / 1000
    this.boil = calm ? 0 : Math.floor(now / 170) % 4
  }
  private shake(pts: P[], wild: number) {
    return pts.map(([x, y]): P => { this.n += 2; return [x + noise(this.n + this.boil * 91.7) * wild, y + noise(this.n + 1 + this.boil * 91.7) * wild] })
  }
  private ink({ fill = null, stroke = 'ink', width = 2.4 }: Ink) {
    const g = this.g
    if (fill) { g.fillStyle = paint(fill); g.fill() }
    if (stroke) { g.strokeStyle = paint(stroke); g.lineWidth = width; g.stroke() }
  }
  /** A flowing line through the points. */
  curve(pts: P[], ink: Ink = {}) {
    if (pts.length < 2) return
    const g = this.g
    const q = this.shake(pts, ink.wild ?? 0.6)
    g.beginPath()
    g.moveTo(...q[0])
    for (let i = 1; i < q.length - 1; i++) g.quadraticCurveTo(...q[i], (q[i][0] + q[i + 1][0]) / 2, (q[i][1] + q[i + 1][1]) / 2)
    g.lineTo(...q.at(-1)!)
    this.ink(ink)
  }
  /** A closed shape with soft corners. */
  loop(pts: P[], ink: Ink = {}) {
    const g = this.g
    const q = this.shake(pts, ink.wild ?? 0.4)
    g.beginPath()
    q.forEach((b, i) => {
      const [a, c] = [q.at(i - 1)!, q[(i + 1) % q.length]]
      // Rounded near each corner only, so the shape keeps its size.
      const from: P = [mix(b[0], a[0], 0.4), mix(b[1], a[1], 0.4)]
      i ? g.lineTo(...from) : g.moveTo(...from)
      g.quadraticCurveTo(...b, mix(b[0], c[0], 0.4), mix(b[1], c[1], 0.4))
    })
    g.closePath()
    this.ink(ink)
  }
  oval(x: number, y: number, rx: number, ry: number, ink: Ink = {}) {
    this.n++
    this.g.beginPath()
    this.g.ellipse(x, y, rx, ry, noise(this.n + this.boil * 91.7) * 0.06, 0, 7)
    this.ink(ink)
  }
  /** A closed shape with straight sides. */
  shape(pts: P[], ink: Ink = {}) {
    const g = this.g
    g.beginPath()
    this.shake(pts, ink.wild ?? 0.9).forEach((p, i) => (i ? g.lineTo(...p) : g.moveTo(...p)))
    g.closePath()
    this.ink(ink)
  }
  dot(x: number, y: number, r: number, c = 'ink') { this.g.fillStyle = paint(c); this.g.beginPath(); this.g.arc(x, y, r, 0, 7); this.g.fill() }
  at(x: number, y: number, turn: number, scale: number, fn: () => void) { this.g.save(); this.g.translate(x, y); this.g.rotate(turn); this.g.scale(scale, scale); fn(); this.g.restore() }
}

export type Act = {
  depth: number
  w: number
  h: number
  /** When the visitor got here. */
  since: number
  /** Someone took hold of the figure, so it stays the way they left it. */
  posed: boolean
  moving: boolean
  /** How full the sprint shows, on its way to how full it is. */
  share: number
}

/** The moving part of each level. */
const SCENES: ((p: Pen, w: number, h: number, pointer: Pt) => void)[] = [
  // The logo, for ever: every rift opens onto another.
  (p, w, h) => {
    const at = stageOf(w, h)
    torn ??= new Path2D(TORN)
    const step = p.t * 0.28
    p.at(at.x, at.y, (step * Math.PI) / 2, at.s, () => {
      for (let i = 0; i < 6; i++) {
        const k = i - (step % 1)
        const n = i + Math.floor(step)
        p.g.globalAlpha = ease(k + 1)
        p.g.fillStyle = paint(n % 3 === 2 ? 'red' : 'blue')
        for (const half of [0, Math.PI]) p.at(0, 0, half - (k * Math.PI) / 2 - (step * Math.PI) / 2, 3.5 * 0.45 ** k, () => p.g.fill(torn!))
      }
    })
  },
  // The next three have enough going on in front.
  () => {},
  () => {},
  () => {},
  // Stars that join up around the pointer.
  (p, w, h, pointer) => {
    const reach = roomy(w) ? 210 : 130
    const many = roomy(w) ? 84 : 40
    const stars = Array.from({ length: many }, (_, i): P => [
      (noise(i * 3 + 1) * w) / 2 + Math.sin(p.t * 0.3 + i) * 5,
      (noise(i * 5 + 2) * h) / 2 + Math.cos(p.t * 0.26 + i * 2) * 5,
    ])
    const lit = stars.filter(([x, y]) => Math.hypot(x - pointer.x, y - pointer.y) < reach)
    lit.forEach((a, i) => {
      p.g.globalAlpha = 1 - Math.hypot(a[0] - pointer.x, a[1] - pointer.y) / reach
      for (const b of lit.slice(i + 1)) if (Math.hypot(a[0] - b[0], a[1] - b[1]) < reach * 0.72) p.curve([a, b], { stroke: NIGHT, width: 1.5 })
    })
    stars.forEach(([x, y], i) => {
      p.g.globalAlpha = 0.55 + Math.sin(p.t * 1.4 + i * 1.7) * 0.4
      const k = 2 + (i % 4)
      if (i % 5) p.dot(x, y, k * 0.6, NIGHT)
      else { p.curve([[x - k * 2, y], [x + k * 2, y]], { stroke: 'yellow', width: 1.8 }); p.curve([[x, y - k * 2], [x, y + k * 2]], { stroke: 'yellow', width: 1.8 }) }
    })
  },
  // Frame after frame rushing past.
  (p, w, h) => {
    for (let i = 0; i < 9; i++) {
      const k = loop(i / 9 + p.t * 0.07, 1)
      const size = 0.34 * Math.exp(k * 1.9)
      p.g.globalAlpha = Math.min(1, k * 4) * 0.75
      const [x, y] = [(w / 2) * size, (h / 2) * size]
      p.at(0, 0, Math.sin(p.t * 0.25 + k * 2.2) * 0.13, 1, () => p.shape([[-x, -y], [x, -y], [x, y], [-x, y]], { stroke: i % 3 ? 'blue' : 'red', width: 1 + k * 2.6, wild: 1.6 }))
    }
  },
]
let torn: Path2D | null = null

/** Small line drawings for the background, each in a 40 by 40 box. */
const DOODLES = [
  'M8 32l3-9L28 6l6 6-17 17zM25 9l6 6M11 23l6 6', // pencil
  'M11 28a7 7 0 0 1 0-14 10 10 0 0 1 18-2 8 8 0 0 1 1 16z', // cloud
  'M15 27c0-4-6-6-6-13a11 11 0 0 1 22 0c0 7-6 9-6 13zM15 31h10M17 35h6', // bulb
  'M4 19L36 5 25 35l-7-11zM18 24L36 5', // paper plane
  'M8 14h20v11a8 8 0 0 1-8 8h-4a8 8 0 0 1-8-8zM28 17c8-2 8 10 0 9M14 9c-2-3 2-3 0-6M21 9c-2-3 2-3 0-6', // cup
  'M20 5l4.5 10 11 1-8 7.5 2.5 11L20 29l-10 5.5 2.5-11L4.5 16l11-1z', // star
  'M20 33C2 21 5 8 13 8c4 0 7 4 7 6 0-2 3-6 7-6 8 0 11 13-7 25z', // heart
  'M6 8h28v24H6zM6 14h28M20 20h9v7h-9z', // module
  'M6 30C10 12 22 8 33 13M26 7l8 6-7 7', // arrow
  'M20 5a15 15 0 1 0 0 30c5 0 2-5 4-7 3-3 11 1 11-8A15 15 0 0 0 20 5zM13 16v1M20 12v1M28 16v1M12 24v1', // palette
  'M7 20a6 6 0 0 1 12 0 6 6 0 0 1-12 0zM21 20h13M29 20v5M33 20v4', // key
  'M20 4c8 6 9 16 5 24H15c-4-8-3-18 5-24zM15 20l-6 8v5l7-5M25 20l6 8v5l-7-5M20 14v3M18 32v4M22 32v4', // rocket
  'M4 25c4-6 8-6 11 0s7 6 11 0 7-6 10-2M4 16c4-6 8-6 11 0s7 6 11 0 7-6 10-2', // waves
  'M20 6v9M20 25v9M6 20h9M25 20h9M10 10l6 6M24 24l6 6M30 10l-6 6M16 24l-6 6', // spark
  'M12 30a5 4 0 1 1-1-5V8l19-4v21a5 4 0 1 1-1-3M11 14l19-4', // music
  'M6 11c5-3 10-3 14 0 4-3 9-3 14 0v21c-5-3-10-3-14 0-4-3-9-3-14 0zM20 11v21', // book
  'M20 34V18M20 24c-9 0-11-5-11-11 8 0 11 4 11 11zM20 19c0-7 3-11 11-12 0 7-3 12-11 12z', // sprout
  'M6 9h28v18H19l-8 7v-7H6zM12 16h16M12 21h9', // speech
  'M20 5l14 8v15l-14 8-14-8V13zM6 13l14 8 14-8M20 21v15', // box
  'M31 25A14 14 0 1 1 17 7a11 11 0 0 0 14 18z', // moon
  'M5 12h5l3-4h12l3 4h7v20H5zM13 21a7 7 0 1 0 14 0 7 7 0 1 0-14 0z', // camera
  'M8 28l10-10M6 34h9l-9-9zM20 6l14 14M20 6c6-4 18 8 14 14L24 26 14 16z', // brush
  'M20 20c0-3 5-3 5 1s-8 6-10 0 3-12 10-11 11 9 8 15-12 9-18 5', // spiral
  'M12 8h16v5c0 5-5 6-6 7 1 1 6 2 6 7v5H12v-5c0-5 5-6 6-7-1-1-6-2-6-7z', // hourglass
  'M13 34V12M13 12c-5-2-5-8 0-8s5 6 0 8zM27 34V20M27 20c-5-2-5-8 0-8s5 6 0 8zM8 34h24', // pins
  'M7 33L20 7l13 26zM14 24h12', // triangle
]
let shapes: Path2D[] | null = null
type Mark = { x: number; y: number; turn: number; size: number; kind: number }

/** A loose grid of doodles, none beside its own kind, clear of the big things. */
function scatter(depth: number, w: number, h: number): Mark[] {
  const level = depth % LEVELS.length
  const step = roomy(w) ? 66 : 56
  const stage = stageOf(w, h)
  const [cols, rows] = [Math.ceil(w / step) + 1, Math.ceil(h / step) + 1]
  const marks: Mark[] = []
  for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) {
    const n = r * 53 + c * 7 + level * 311
    const x = (c - (cols - 1) / 2 + (r % 2 ? 0.25 : -0.25)) * step + noise(n) * 13
    const y = (r - (rows - 1) / 2) * step + noise(n + 0.5) * 15
    if (!level && Math.hypot(x - stage.x, y - stage.y) < 175 * stage.s) continue
    // Where there is something to read, the background keeps quiet.
    if (level && level < 5 && x < (roomy(w) ? -190 : w) && y < (roomy(w) ? h : -190)) continue
    marks.push({ x, y, turn: noise(n + 0.2) * 0.5, size: 0.8 + noise(n + 0.8) * 0.14, kind: (r * 11 + c * 5 + level * 3) % DOODLES.length })
  }
  return marks
}
const scattered = new Map<string, Mark[]>()

/** Everything behind the objects. Doodles near the pointer wake up and take on some ink. */
export function scenery(g: CanvasRenderingContext2D, now: number, pointer: Pt, a: Act, calm: boolean) {
  const p = new Pen(g, now, calm)
  const { w, h } = a
  const level = a.depth % LEVELS.length
  const ink = inkOf(level)
  shapes ??= DOODLES.map((d) => new Path2D(d))
  const key = `${level} ${w} ${h}`
  let marks = scattered.get(key)
  if (!marks) scattered.set(key, marks = scatter(level, w, h))
  g.save()
  g.lineCap = g.lineJoin = 'round'
  const shown = calm ? 1 : ease((now - a.since) / 500 + (a.depth ? 0.3 : 1))
  const base = (theme().dark || level === 4 ? 0.2 : 0.17) * shown
  for (const [i, m] of marks.entries()) {
    let { x, y, size } = m
    let glow = 0
    if (level === 5 && !calm) {
      // Falling: the doodles drift outwards, growing as they pass.
      const k = loop(i / marks.length + p.t * 0.04, 1)
      const far = Math.hypot(w, h) * 0.5 * (0.24 + k * 0.95)
      const way = i * 2.39996
      x = Math.cos(way) * far
      y = Math.sin(way) * far
      size *= 0.6 + k * 0.9
    }
    if (!calm) glow = ease(1 - Math.hypot(x - pointer.x, y - pointer.y) / 130)
    p.at(x, y, m.turn + Math.sin(p.t * 5 + m.kind) * 0.16 * glow, size * (1 + glow * 0.18), () => {
      g.translate(-20, -20)
      g.globalAlpha = base + glow * 0.6 * shown
      g.lineWidth = 1.9
      g.strokeStyle = paint(glow > 0.35 ? ['blue', 'red', 'orange', 'teal'][m.kind % 4] : ink)
      g.stroke(shapes![m.kind])
    })
  }
  g.globalAlpha = 1
  SCENES[level](p, w, h, pointer)
  g.restore()
}
/** The sprint behind the checklist: a bar for each item over the days, and how much of it is done. */
function sprint(p: Pen, a: Act, todo: Obj, calm: boolean) {
  const { w, h } = a
  const wide = roomy(w)
  const rows = lines(todo, 'r')
  const done = rows.map((r) => r.track[2])
  const full = done.filter(Boolean).length / (rows.length || 1)
  a.share = calm ? full : mix(a.share, full, 0.08)
  const door = doorOf(w, h)
  const [x, y, r] = wide ? [door.x + door.w / 2, (-h / 2 + door.y) / 2, Math.min(74, (door.y + h / 2) / 2 - 34)] : [w / 2 - 74, todo.y + todo.h / 2, 38]
  const arc = (to: number) => Array.from({ length: 33 }, (_, i): P => { const k = (i / 32) * to * Math.PI * 2 - Math.PI / 2; return [x + Math.cos(k) * r, y + Math.sin(k) * r] })
  p.g.globalAlpha = 0.16
  p.curve(arc(1), { width: r / 5 })
  p.g.globalAlpha = 1
  if (a.share > 0.01) p.curve(arc(a.share), { stroke: full === 1 ? 'green' : 'teal', width: r / 5 })
  const g = p.g
  g.fillStyle = paint('ink')
  g.textAlign = 'center'
  g.textBaseline = 'middle'
  g.font = `${r * 0.42}px ${FONTS.doodle}`
  g.fillText(full === 1 ? 'all done!' : `${done.filter(Boolean).length} of ${rows.length}`, x, y)
  if (full === 1) for (let i = 0; i < 12; i++) {
    const [k, far] = [(i / 12) * Math.PI * 2 + p.t * 0.2, r * 1.34 + Math.sin(p.t * 5 + i * 2) * 5]
    p.curve([[x + Math.cos(k) * far, y + Math.sin(k) * far], [x + Math.cos(k) * (far + 11), y + Math.sin(k) * (far + 11)]], { stroke: ['red', 'orange', 'blue'][i % 3], width: 3 })
  }
  const [top, step] = [todo.y + todo.h + 58, 25]
  if (!wide || top + rows.length * step > h / 2 - 20) return
  const day = Math.min(76, (w / 2 - 262) / 5)
  g.font = `16px ${FONTS.doodle}`
  for (const [i, name] of ['Mon', 'Tue', 'Wed', 'Thu', 'Fri'].entries()) {
    g.fillText(name, todo.x + (i + 0.5) * day, top - 20)
    if (i) { g.globalAlpha = 0.3; p.curve([[todo.x + i * day, top - 6], [todo.x + i * day, top + rows.length * step]], { width: 1.2 }); g.globalAlpha = 1 }
  }
  done.forEach((d, i) => {
    const [from, long] = [[0, 0.9], [0.5, 1.5], [1.4, 1.9], [3, 1.4], [4.3, 0.65]][i] ?? [0, 1]
    const [l, t] = [todo.x + from * day, top + i * step + 3]
    p.loop([[l, t], [l + long * day, t], [l + long * day, t + 16], [l, t + 16]], { fill: d ? 'teal' : 'paper', width: 1.9 })
  })
}

const LASTS = 5.6
/** What goes in front: what the figure has to say, an arrow to the card, and a level's own moving parts. */
export function usher(g: CanvasRenderingContext2D, s0: Scene, now: number, a: Act, calm: boolean) {
  const p = new Pen(g, now, calm)
  const { w, h } = a
  const door = doorOf(w, h)
  const wide = roomy(w)
  const level = LEVELS[a.depth % LEVELS.length]
  const ink = inkOf(a.depth % LEVELS.length)
  const here = calm ? 3 : Math.max(0, (now - a.since) / 1000)
  const s = here % LASTS
  const words = level.says[Math.floor(here / LASTS) % level.says.length]
  const at = spotOf(w, h)
  const unit = at.s
  g.save()
  g.lineCap = g.lineJoin = 'round'

  const size = wide ? 29 * unit : 19
  g.font = `${size}px ${FONTS.doodle}`
  g.textAlign = 'left'
  g.textBaseline = 'middle'
  const long = g.measureText(words).width
  const todo = s0.get('todo')
  if (todo) sprint(p, a, todo, calm)
  if (s0.peers.size && !calm) { const heart = heartTip(a, here); g.globalAlpha = heart.ink; p.curve(heart.pts.map((q): P => [q.x, q.y]), { stroke: 'red', width: wide ? 4 : 2.6, wild: 0.3 }); g.globalAlpha = 1 }
  g.textAlign = 'left'
  g.textBaseline = 'middle'
  g.font = `${size}px ${FONTS.doodle}`
  const [x, y] = wide ? [Math.min(at.x + 78 * unit, w / 2 - 14 - long), at.y - 78 * unit] : [Math.max(-w / 2 + 14, door.x - 14 - long), door.y - 18]
  const wrote = Math.min(1, Math.max(0, (s - 0.3) / 0.9))
  g.globalAlpha = calm ? 1 : 1 - ease((s - LASTS + 0.5) / 0.45)
  g.save()
  g.beginPath()
  g.rect(x - 8, y - size, (long + 16) * wrote, size * 2)
  g.clip()
  g.strokeStyle = ground(level.ground)
  g.lineWidth = 10
  g.strokeText(words, x, y)
  g.fillStyle = paint(ink)
  g.fillText(words, x, y)
  g.restore()
  const drew = ease((s - 1.3) / 0.5)
  if (wide && drew) {
    const [from, bend, to]: P[] = [[x + long * 0.6, y - 24 * unit], [door.x + door.w * 0.84, y - 34 * unit], [door.x + door.w * 0.8, door.y + door.h + 20]]
    p.curve(Array.from({ length: 9 }, (_, i): P => { const k = (i / 8) * drew; return [(1 - k) ** 2 * from[0] + 2 * k * (1 - k) * bend[0] + k * k * to[0], (1 - k) ** 2 * from[1] + 2 * k * (1 - k) * bend[1] + k * k * to[1]] }), { stroke: 'red', width: 3.4 })
    if (drew === 1) for (const turn of [-0.6, 0.6]) {
      const back = Math.atan2(bend[1] - to[1], bend[0] - to[0]) + turn
      p.curve([to, [to[0] + Math.cos(back) * 15, to[1] + Math.sin(back) * 15]], { stroke: 'red', width: 3.4 })
    }
  }
  g.globalAlpha = 1
  g.restore()
}
