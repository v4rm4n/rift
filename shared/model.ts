/**
 * The object model shared by the canvas, the server and the .rift file format.
 *
 * Every object is a flat record. In a live module each one is a Y.Map inside the
 * document's `objects` map, so two people changing different fields never clash.
 */

import { cleanBody, cleanCrop, assetsIn, type Block, type Crop } from './body.ts'

export type ShapeType = 'rect' | 'ellipse' | 'diamond'
export type ObjType = ShapeType | 'draw' | 'link' | 'text' | 'note' | 'image' | 'module' | 'table' | 'chart' | 'list' | 'doc'

export type FillStyle = 'solid' | 'hachure' | 'cross' | 'dots'
export type Dash = 'solid' | 'dashed' | 'dotted'
export type FontName = 'doodle' | 'plain' | 'code'
export type Head = 'none' | 'arrow' | 'triangle' | 'dot' | 'bar'

export const CHARTS = ['bar', 'line', 'area', 'pie', 'scatter'] as const
export type ChartKind = (typeof CHARTS)[number]

/** One row or column of a table: its stacking key, its size (0 fits a row to its text) and whether it stands out.
 * In a checklist every item is a row, and there the last one says it is done. The id of a row never changes. */
export type Track = [at: string, size: number, bold: boolean]
/** The most rows and columns a table can have. */
export const MOST = { r: 500, c: 60 } as const

/** Where a connector end is attached: an object and a 0..1 position inside it. */
export type Anchor = { id: string; u: number; v: number }

export type Obj = {
  id: string
  type: ObjType
  /** Top-left corner. For links this is the start point and x+w, y+h the end point. */
  x: number
  y: number
  w: number
  h: number
  angle: number
  /** Fractional stacking key; higher sorts on top. */
  z: string
  group: string | null
  /** Colour token such as "ink", "red" or "red.soft", a #rrggbb value, or "none". */
  stroke: string
  fill: string
  fillStyle: FillStyle
  width: number
  dash: Dash
  /** 0 is ruler-straight, 1 hand-drawn, 2 wild. */
  rough: number
  round: boolean
  opacity: number
  seed: number

  text: string
  font: FontName
  size: number
  align: 'left' | 'center' | 'right'
  /** Text objects: true when the user fixed the width, so lines wrap. */
  wrap: boolean

  /** Freehand: flat [x, y, pressure, …] in the stroke's own space of pw × ph. */
  pts: number[] | null
  pw: number
  ph: number
  /** Freehand: a boundary, i.e. the outline is closed and can be filled. */
  closed: boolean

  from: Anchor | null
  to: Anchor | null
  headA: Head
  headB: Head
  route: 'curve' | 'elbow'
  /** Offset of the curve's middle from the straight line between its ends. */
  bend: [number, number]

  /** Pictures. For a video, this is the still that stands for it. */
  asset: string | null
  /** The video that a picture stands for. */
  film: string | null
  /** The part of a picture that shows, as [x, y, w, h] in parts of the whole. All of it stays stored. */
  crop: Crop | null

  /** Where it leads, see `cleanHref`. */
  href: string | null

  module: string | null
  /** Modules that were wrapped into this one when it was made, so undo can put them back. */
  holds: string[] | null

  /**
   * Tables, checklists (one column), and charts with numbers of their own. Every row, column and cell is a field
   * of its own, so people can fill in different cells at the same time.
   */
  [track: `r:${string}` | `c:${string}`]: Track | undefined
  [cell: `x:${string}:${string}`]: string | undefined
  /** Tables: keeps its size, and what doesn't fit scrolls. */
  framed: boolean

  chart: ChartKind
  /** The table a chart reads from. Without one it uses its own rows and columns. */
  source: string | null
  /** The line of the table that names the points; the first one unless set, and `-` for none. */
  labels: string | null
  /** Lines of the table left out of a chart. */
  skip: string[] | null
  stack: boolean
  /** Every row is a series, rather than every column. */
  flip: boolean

  /** Riftdocs: what is written in it, never null there. `text` is its title. */
  body: Block[] | null
  /** Riftdocs: where it comes in the Docs view. Empty until somebody moves one. */
  page: string
}

export type Group = {
  id: string
  name: string
  hidden: boolean
  locked: boolean
  faded: boolean
}

export const DEFAULTS: Omit<Obj, 'id' | 'type' | 'z' | 'seed'> = {
  x: 0, y: 0, w: 0, h: 0, angle: 0, group: null,
  stroke: 'ink', fill: 'none', fillStyle: 'hachure', width: 2, dash: 'solid', rough: 1, round: true, opacity: 100,
  text: '', font: 'doodle', size: 22, align: 'center', wrap: false,
  pts: null, pw: 0, ph: 0, closed: false,
  from: null, to: null, headA: 'none', headB: 'arrow', route: 'curve', bend: [0, 0],
  asset: null, film: null, crop: null, href: null, module: null, holds: null,
  framed: false, chart: 'bar', source: null, labels: null, skip: null, stack: false, flip: false,
  body: null, page: '',
}

export const HUES = ['ink', 'red', 'blue', 'yellow', 'orange', 'green', 'teal', 'purple', 'pink', 'brown', 'gray'] as const
export type Hue = (typeof HUES)[number]

/** Roles, compared as numbers. */
export const RANK = { none: 0, spectator: 1, contributor: 2, maintainer: 3, owner: 4 } as const
export type Rank = 0 | 1 | 2 | 3 | 4
export const ROLES = [
  { rank: 1, name: 'Spectator', can: 'Can look around, but not change anything.' },
  { rank: 2, name: 'Contributor', can: 'Can draw, and add modules inside this one.' },
  { rank: 3, name: 'Maintainer', can: 'Can also rename and restyle. Deleting and managing people are extras an owner can add.' },
  { rank: 4, name: 'Owner', can: 'Full say. A module can have several owners, and they can’t remove each other.' },
] as const

/** What someone may do in one module. */
export type Access = {
  rank: Rank
  /** May change the canvas live. Contributors can't while a module reviews changes first. */
  canEdit: boolean
  /** May move the module to the trash and delete it. */
  canDelete: boolean
  /** May invite people, change roles, make links and set privacy. */
  canManage: boolean
  /** May take a snapshot: a personal, linked copy. */
  canSnapshot: boolean
}

const TYPES: ObjType[] = ['rect', 'ellipse', 'diamond', 'draw', 'link', 'text', 'note', 'image', 'module', 'table', 'chart', 'list', 'doc']
const oneOf = <T,>(v: unknown, list: readonly T[], d: T): T => (list.includes(v as T) ? (v as T) : d)
const num = (v: unknown, d: number, lo = -1e7, hi = 1e7) =>
  typeof v === 'number' && Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : d
const str = (v: unknown, d: string, max: number) => (typeof v === 'string' ? v.slice(0, max) : d)
const id = (v: unknown) => (typeof v === 'string' && /^[\w:-]{1,64}$/.test(v) ? v : null)
const colour = (v: unknown, d: string) =>
  typeof v === 'string' && /^(none|#[0-9a-f]{6}|[a-z]+(\.soft)?)$/i.test(v) ? v : d
const anchor = (v: any): Anchor | null => {
  const a = v && id(v.id)
  return a ? { id: a, u: num(v.u, 0.5, 0, 1), v: num(v.v, 0.5, 0, 1) } : null
}

const PLACE = /^(?:\/m\/([\w-]{1,64}))?(?:\/o\/([\w:-]{1,64}))?$/
/** A place in Rift: a module, an object in it, or (without a module) an object in one's own home. */
export type Place = { module: string | null; object: string | null }
export function placeOf(href: string): Place | null {
  const m = href && PLACE.exec(href)
  return m ? { module: m[1] ?? null, object: m[2] ?? null } : null
}
export const hrefTo = (p: Place) => `${p.module ? `/m/${p.module}` : ''}${p.object ? `/o/${p.object}` : ''}`
/** A web or mail address, or a place in Rift such as `/m/<module>/o/<object>`. Nothing else may be opened from a canvas. */
export function cleanHref(v: unknown): string | null {
  if (typeof v !== 'string' || !v || v.length > 2000) return null
  if (placeOf(v)) return v
  const u = URL.parse(v)
  return u && ['http:', 'https:', 'mailto:'].includes(u.protocol) ? u.href : null
}
/** The same link after modules got new ids, as in a copy. */
export function relink(href: string | null, names: Map<string, string>): string | null {
  const p = href ? placeOf(href) : null
  if (!p) return href
  const card = p.object?.startsWith('p:') ? names.get(p.object.slice(2)) : undefined
  return hrefTo({ module: (p.module && names.get(p.module)) ?? p.module, object: card ? `p:${card}` : p.object })
}

/**
 * Turn untrusted data into a valid object, or null when it is beyond saving.
 * Used for .rift files, pasted content and whatever arrives over the wire.
 */
export function clean(raw: any): Obj | null {
  if (!raw || typeof raw !== 'object') return null
  const oid = id(raw.id)
  if (!oid || !TYPES.includes(raw.type)) return null
  const d = DEFAULTS
  const o: Obj = {
    id: oid,
    type: raw.type,
    x: num(raw.x, 0), y: num(raw.y, 0), w: num(raw.w, 0), h: num(raw.h, 0),
    angle: num(raw.angle, 0, -1e3, 1e3),
    z: typeof raw.z === 'string' && /^[0-9A-Za-z]{1,256}$/.test(raw.z) ? raw.z : 'a0',
    group: id(raw.group),
    stroke: colour(raw.stroke, d.stroke), fill: colour(raw.fill, d.fill),
    fillStyle: oneOf(raw.fillStyle, ['solid', 'hachure', 'cross', 'dots'], d.fillStyle),
    width: num(raw.width, d.width, 0.5, 40),
    dash: oneOf(raw.dash, ['solid', 'dashed', 'dotted'], d.dash),
    rough: num(raw.rough, d.rough, 0, 3),
    round: typeof raw.round === 'boolean' ? raw.round : d.round,
    opacity: num(raw.opacity, 100, 0, 100),
    seed: num(raw.seed, 1, 1, 2 ** 31),
    text: str(raw.text, '', 50_000),
    font: oneOf(raw.font, ['doodle', 'plain', 'code'], d.font),
    size: num(raw.size, d.size, 4, 800),
    align: oneOf(raw.align, ['left', 'center', 'right'], d.align),
    wrap: raw.wrap === true,
    pts: null, pw: num(raw.pw, 0), ph: num(raw.ph, 0), closed: raw.closed === true,
    from: anchor(raw.from), to: anchor(raw.to),
    headA: oneOf(raw.headA, ['none', 'arrow', 'triangle', 'dot', 'bar'], 'none'),
    headB: oneOf(raw.headB, ['none', 'arrow', 'triangle', 'dot', 'bar'], DEFAULTS.headB),
    route: oneOf(raw.route, ['curve', 'elbow'], 'curve'),
    bend: Array.isArray(raw.bend) ? [num(raw.bend[0], 0), num(raw.bend[1], 0)] : [0, 0],
    asset: id(raw.asset), film: raw.type === 'image' ? id(raw.film) : null, crop: raw.type === 'image' && !id(raw.film) ? cleanCrop(raw.crop) : null,
    href: cleanHref(raw.href),
    module: id(raw.module),
    holds: Array.isArray(raw.holds) ? raw.holds.map(id).filter(Boolean).slice(0, 500) as string[] : null,
    framed: raw.framed === true,
    chart: oneOf(raw.chart, CHARTS, d.chart), source: id(raw.source), labels: id(raw.labels),
    skip: Array.isArray(raw.skip) && raw.skip.length ? raw.skip.map(id).filter(Boolean).slice(0, MOST.r) as string[] : null,
    stack: raw.stack === true, flip: raw.flip === true,
    body: raw.type === 'doc' ? cleanBody(raw.body) : null,
    page: typeof raw.page === 'string' && /^[0-9A-Za-z]{1,256}$/.test(raw.page) ? raw.page : '',
  }
  if (o.type !== 'link') { o.w = Math.max(1, Math.abs(o.w)); o.h = Math.max(1, Math.abs(o.h)) }
  if (o.type === 'draw') {
    if (!Array.isArray(raw.pts) || raw.pts.length < 3) return null
    o.pts = raw.pts.slice(0, 60_000).map((n: unknown) => num(n, 0))
    if (o.pts!.length % 3) o.pts!.length -= o.pts!.length % 3
  }
  if (o.type === 'module' && !o.module) return null
  if (o.type === 'image' && !o.asset) return null
  if (o.type === 'table' || o.type === 'chart' || o.type === 'list') cleanCells(raw, o)
  if ((o.type === 'table' || o.type === 'list') && !Object.keys(o).some((k) => k.startsWith('c:'))) return null
  return o
}

const TRACK = /^([rc]):\w{1,16}$/
const CELL = /^x:(\w{1,16}):(\w{1,16})$/
function cleanCells(raw: any, o: Obj) {
  const left = { r: MOST.r as number, c: MOST.c as number }
  for (const [k, v] of Object.entries<any>(raw)) {
    const kind = TRACK.exec(k)?.[1] as 'r' | 'c' | undefined
    if (!kind || !Array.isArray(v) || left[kind]-- <= 0) continue
    const at = typeof v[0] === 'string' && /^[0-9A-Za-z]{1,256}$/.test(v[0]) ? v[0] : 'a0'
    o[k as `r:${string}`] = [at, num(v[1], 0, 0, 4000), v[2] === true]
  }
  for (const [k, v] of Object.entries(raw)) {
    const m = CELL.exec(k)
    if (m && typeof v === 'string' && v && `r:${m[1]}` in o && `c:${m[2]}` in o) o[k as `x:${string}:${string}`] = v.slice(0, 4000)
  }
}

export function cleanGroup(raw: any): Group | null {
  const gid = raw && id(raw.id)
  return gid
    ? { id: gid, name: str(raw.name, 'Group', 80), hidden: raw.hidden === true, locked: raw.locked === true, faded: raw.faded === true }
    : null
}

export const KIND: Record<ObjType, string> = { rect: 'Rectangle', ellipse: 'Ellipse', diamond: 'Diamond', draw: 'Drawing', link: 'Connector', text: 'Text', note: 'Note', image: 'Picture', module: 'Module', table: 'Table', chart: 'Chart', list: 'Checklist', doc: 'Riftdoc' }
/** The words an object goes by, if it has any. */
export const ownTitle = (o: Obj, most = 200) => o.text.trim().split('\n')[0].slice(0, most) || (o.type === 'list' ? firstItem(o) : '')
/** What to call an object in a list: its own words, or what it is. */
export const titleOf = (o: Obj, most = 200) => ownTitle(o, most) || (o.film ? 'Video' : '') || (o.type === 'draw' && o.closed ? 'Boundary' : KIND[o.type])
const firstItem = (o: Obj) => {
  const [r] = Object.keys(o).filter((k) => k.startsWith('r:') && cellsAt(o, k.slice(2))!.text).sort((a, b) => (o[a as `r:${string}`]![0] < o[b as `r:${string}`]![0] ? -1 : 1))
  return r ? `Checklist: ${cellsAt(o, r.slice(2))!.text.slice(0, 60)}` : ''
}
/** One item of a checklist, or null when it isn't there. */
export function cellsAt(o: Obj, r: string): { text: string; done: boolean } | null {
  const t = o[`r:${r}`]
  return t ? { text: Object.keys(o).filter((k) => k.startsWith(`x:${r}:`)).map((k) => o[k as `x:${string}:${string}`]).join(' ').trim(), done: t[2] } : null
}

/** Uploads an object shows. */
export const assetsOf = (o: Obj): string[] => (o.asset ? [o.asset, ...(o.film ? [o.film] : [])] : o.body ? assetsIn(o.body) : [])

/** Only the fields that differ from the defaults; keeps documents and files small. */
export function slim(o: Obj): Record<string, unknown> {
  const out: Record<string, unknown> = {}
  for (const [k, v] of Object.entries(o)) {
    const d = (DEFAULTS as any)[k]
    if (v === d || (k === 'bend' && !o.bend[0] && !o.bend[1])) continue
    out[k] = v
  }
  return out
}

const ABC = '0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ'
/** Random id. Uses getRandomValues so it also works on plain-http deployments. */
export function newId(len = 16): string {
  const b = crypto.getRandomValues(new Uint8Array(len))
  let s = ''
  for (const n of b) s += ABC[n % 62]
  return s
}
export const newSeed = () => 1 + Math.floor(Math.random() * 2 ** 30)

/** One module inside a .rift file. */
export type RiftModule = {
  id: string
  title: string
  color: string
  background: string
  private?: boolean
  objects: Record<string, unknown>[]
  groups: Group[]
  modules: RiftModule[]
}
export type RiftFile = {
  type: 'rift'
  version: 1
  root: RiftModule
  /** Pictures and videos by id, as data URLs. */
  assets: Record<string, string>
  /** How many videos were left out because the file would have become too large. */
  left?: number
}

/** How long someone's shares are let in without asking. */
export const TRUST_FOR = ['day', 'week', 'month', 'always'] as const
export type TrustFor = (typeof TRUST_FOR)[number]
export type Shares = {
  /** Modules others want to share with this person, newest first. */
  requests: { module: string; title: string; color: string; objects: number; rank: Rank; by: { id: string; name: string }; at: number }[]
  /** Whose shares arrive without asking. The id is '*' for everyone; no end means always. */
  trust: { id: string; name: string | null; until: number | null }[]
  /** For admins: how many people others would like to have invited. */
  asks: number
  /** People who met a link to one of this person's modules and would like to open it. */
  knocks: Knock[]
  /** What this person asked for in the same way, by the link they met. */
  asked: { ref: string; declined: boolean }[]
}
export type Knock = {
  module: string; title: string; color: string; by: { id: string; name: string }
  /** Where they met the link, unless whoever decides can't open that place. */
  from: string | null
  note: string; at: number
}
/** Who can open a place but not what a link in it leads to: people by name, and whether guests with a public link are among them. */
export type Out = { people: string[]; link: boolean }
/** A conversation about an object, or about a whole module when `object` is null. */
export type Thread = {
  id: string
  module: string
  object: string | null
  resolved: { at: number; by: string } | null
  /** This person doesn't want to see it. Nobody else notices. */
  hidden: boolean
  /** What the object is called, where conversations from many canvases are listed. */
  title?: string
  /** Oldest first; never empty. */
  comments: { id: string; by: Identity; text: string; at: number; edited: boolean }[]
}
/** What Rift is, in the words it uses for itself. */
export const NUTSHELL = 'A 2D Multiplayer Modular Layer Canvas with Sprints.'
/**
 * Rift Sprints is the whole way of working: tasks, the plan they add up to, the talk about
 * them and the record of it all. A task holds when and where: its date, and its module and
 * place on the canvas. A plan groups tasks of a module and of all that is nested in it, and
 * a module can have several, so the same drawing can be planned more than once. A sprint is
 * a plan being carried out from one day to another. Tasks work without a plan, too.
 */
export const SPRINTS = 'Rift Sprints'
export const ABOUT_SPRINTS = 'Rift Sprints are a modern general purpose workflow for individuals and teams.'
export const PLAN = 'Plan'
export const TASK = 'task'
export type TaskState = 'todo' | 'doing' | 'done'
export const STATES: { value: TaskState; label: string }[] = [{ value: 'todo', label: 'Not started' }, { value: 'doing', label: 'In progress' }, { value: 'done', label: 'Done' }]
/** Dates are days without a time, as `YYYY-MM-DD`: a day means that day wherever the person is. */
export type Day = string
export const isDay = (v: unknown): v is Day => typeof v === 'string' && /^20\d\d-\d\d-\d\d$/.test(v) && !Number.isNaN(Date.parse(v)) && new Date(v).toISOString().startsWith(v)
export const plusDays = (d: Day, n: number): Day => new Date(Date.parse(d) + n * 86_400_000).toISOString().slice(0, 10)
export const daysBetween = (a: Day, b: Day) => Math.round((Date.parse(b) - Date.parse(a)) / 86_400_000)

/** Something on a canvas that somebody has to finish. */
export type Task = {
  id: string
  /** What branches and merge requests call it, as in rift-142. */
  n: number
  /** What is going on in GitLab for it, the oldest first. */
  git: GitWork[]
  module: string
  /** Null for a whole module, and for a step that isn't anything on the canvas itself. */
  object: string | null
  /** An item of a checklist. */
  row: string | null
  /** The plan it is in, and the sprint of that plan which is running now. */
  plan: string | null
  sprint: string | null
  /** The task this is a step of. */
  parent: string | null
  /** Empty for somebody's part of a task that was split. */
  title: string
  state: TaskState
  who: { id: string; name: string; color: string } | null
  /** Whoever has it can't open it any more. */
  lost: boolean
  /** The person who made it a task. */
  by: string
  due: Day | null
  at: number
  doneAt: number | null
  /** Linked tasks that come first, and those that are simply related. */
  waits: { id: string; done: boolean }[]
  links: string[]
  /** Comments in open conversations about it. */
  said: number
  following: boolean
  /** One's own queue: not taken in yet, and where it was dragged to. */
  fresh: boolean
  place: number | null
}
export type TaskFilter = {
  /** A person's id, or one of the words for all, one's own, nobody's, and followed. */
  who: 'any' | 'me' | 'none' | 'follow' | (string & {})
  state: 'open' | 'any' | TaskState
  when: 'any' | 'late' | 'today' | 'week' | 'later' | 'none' | 'range'
  from: Day | null
  to: Day | null
  /** With everything nested in it. */
  module: string | null
  /** A plan's id, or `none` for tasks outside of any. */
  plan: string | null
  waiting: boolean
}
export const NO_FILTER: TaskFilter = { who: 'any', state: 'open', when: 'any', from: null, to: null, module: null, plan: null, waiting: false }
export type TaskView = { id: string; name: string; filter: TaskFilter }
export type Sprint = {
  id: string; n: number; name: string; from: Day; to: Day; ended: number | null
  /** How it ended. While it runs, its tasks tell. */
  done: number | null; all: number | null
}
/** A named group of tasks, and every time it was carried out, the latest first. */
export type Plan = { id: string; module: string; name: string; by: string; sprints: Sprint[] }
export type TaskPast = {
  /** The first date it had, when that isn't the date it has now. */
  first: Day | null
  by: string | null
  log: TaskEntry[]
}
/** One line of the record. `was` and `now` hold a state, a date, a title, or the name of a person; for linked tasks, a task's id, and for plans, a plan's. */
export type TaskEntry = {
  id: number; at: number; by: string | null; note: string | null; was: string | null; now: string | null
  what: 'made' | 'title' | 'state' | 'who' | 'back' | 'due' | 'wait' | 'unwait' | 'link' | 'unlink' | 'split' | 'lost' | 'found' | 'gone' | 'again' | 'dropped' | 'plan' | 'branch' | 'pushed' | 'merged'
}
/** A GitLab project that counts in a module, and the module it was connected to. */
export type GitProject = { id: string; module: string; name: string; path: string; url: string }
export type GitConnection = GitProject & {
  by: string
  /** GitLab tells Rift when something happens. Otherwise Rift asks every minute. */
  live: boolean
  heardAt: number | null; syncedAt: number | null
  /** The last day of the access token. */
  until: Day | null
  notes: boolean
  problem: string | null
}
/** What Settings shows about GitLab. While it is off an admin also sees why: no key, one that is too short, or an address that isn't one. */
export type GitPage = { on: boolean; why: 'none' | 'short' | 'address' | null; links: (GitConnection & { /** Connected by whoever is looking. */ mine: boolean })[] }
export type GitReview = { username: string; name: string; said: 'waiting' | 'seen' | 'changes' | 'approved'; since: number; /** This is the person looking. */ me: boolean }
/** A branch, or the merge request it became. */
export type GitWork = {
  id: string; link: string; branch: string; iid: number | null; title: string; url: string; into: string | null
  state: 'branch' | 'draft' | 'open' | 'merged' | 'closed'
  /** There are commits on it. */
  worked: boolean
  pipeline: 'running' | 'failed' | 'passed' | null; pipelineUrl: string | null
  author: { username: string; name: string } | null
  reviews: GitReview[]
  mergedAt: number | null
}
/** The task numbers in some words, such as a branch or a commit message. */
export const keysIn = (...some: unknown[]): number[] => [...new Set(some.flatMap((s) => (typeof s === 'string' ? [...s.matchAll(/(?<!\w)rift-(\d{1,9})(?!\d|\.\d)/gi)].map((m) => +m[1]) : [])))].slice(0, 200)
export const branchName = (n: number, title: string) =>
  `rift-${n}-${title.normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, 40)}`.replace(/-+/g, '-').replace(/-$/, '')

/** Something taken out of the record, waiting in the trash. No module: it was in one's home. */
export type Binned = { id: string; name: string; module: string | null; color: string; by: string; at: number }
/** How a period was planned and how it turned out. */
export type PlanRecord = {
  tasks: {
    id: string; module: string; title: string
    /** The first date it had in that period, and who had it then. No date: done without having been planned. */
    due: Day | null
    who: { id: string; name: string } | null
    /** Now. */
    now: { state: TaskState; due: Day | null; who: { id: string; name: string } | null; doneAt: number | null; gone: boolean }
    /** In a sprint: what was merged for it in GitLab. */
    merged?: GitWork[]
    /** Nothing more will happen to it. */
    over: boolean
  }[]
  log: (TaskEntry & { task: string; title: string; module: string })[]
}

/** Where someone is right now. */
export type Whereabouts = { id: string; name: string; color: string; guest: boolean; module: string }

/** A module as the signed-in person sees it in the tree. */
export type TreeModule = Access & {
  id: string
  parentId: string | null
  title: string
  color: string
  /** Someone else's, but it sits in a space you own, so you can send it back to them. */
  canDetach: boolean
  /** Private: of the people above it, only owners can see it. */
  private: boolean
  /** Private modules: their card and its connectors on the parent's canvas. */
  place: Record<string, unknown>[] | null
  /** Snapshots: the module this was taken from. Null when that is gone or out of reach. */
  origin: string | null
  snapshot: boolean
  /** Top level only: kept off this person's own canvas. */
  off: boolean
  /** Top level, when someone else's: who owns it. */
  owner: string | null
  /** Contributions waiting for someone who can merge them. */
  waiting: number
  /** Open to anyone holding its link (directly, not through a parent). */
  linked: boolean
  objects: number
  /** Someone else can see it too. */
  shared: boolean
  updatedAt: number
}

export type Identity = { id: string; name: string; color: string; guest: boolean }

export type Prefs = {
  theme: string
  material: 'acrylic' | 'solid'
  motion: 'full' | 'calm'
  grid: 'dots' | 'lines' | 'none'
  /** Comment bubbles on the canvas. */
  bubbles: boolean
  /** Things line up with each other while being moved. */
  snap: boolean
  /** Where they are, as `Europe/Paris`. Follows the browser. */
  zone: string
  /** Lessons done under Settings, Learn. */
  learned: string[]
}
export const DEFAULT_PREFS: Prefs = { theme: 'paper', material: 'acrylic', motion: 'full', grid: 'dots', bubbles: true, snap: true, zone: '', learned: [] }
export const cleanLearned = (v: unknown): string[] => (Array.isArray(v) ? [...new Set(v.filter((x): x is string => typeof x === 'string' && /^[a-z]{1,20}$/.test(x)))].slice(0, 60) : [])

export type Me = Identity & { email: string | null; admin: boolean; home: string | null; prefs: Prefs; /** Has a password, rather than only signing in with Google. */ password: boolean; /** Signed in with a temporary password, and has to choose one first. */ renew: boolean; /** Where Rift has teams, the one they are in. */ team?: { id: string; name: string; lead: boolean } | null; /** Where Rift works with GitLab: its address, and who they are there. */ gitlab?: { url: string; username: string | null } }

/** What can be limited. Sizes are in bytes. */
export type LimitKey = 'storage' | 'modules' | 'links' | 'picture' | 'video'
export const PICTURE_MAX = 25_000_000
export const VIDEO_MAX = 2_000_000_000
/** Null: no limit. */
export type Limits = Record<LimitKey, number | null>
/** Where nobody has set anything. They suit a small server: 2 processors, 4 GB of memory, 40 GB of disk. */
export const USUAL_LIMITS: Limits = { storage: 2e9, picture: 10e6, video: 50e6, modules: null, links: null }
export type Used = { bytes: number; modules: number; links: number }
export const sayBytes = (n: number) => {
  const [size, unit] = n >= 1e9 ? [n / 1e9, 'GB'] : n >= 1e6 ? [n / 1e6, 'MB'] : [n / 1e3, 'KB']
  return `${size < 10 && n >= 1e6 ? +size.toFixed(1) : Math.round(size)} ${unit}`
}

/** Someone asked to join who has no account yet. `sentAt` and `problem` are both empty when no email was tried. */
/** Someone a member would like to have here, for an admin to invite. */
export type InviteAsk = {
  id: string; email: string; note: string; at: number; by: { id: string; name: string }
  /** `lapsed`: the invite went out, but was cancelled or ran out. */
  state: 'open' | 'invited' | 'joined' | 'declined' | 'lapsed'
}
/** `for`: who asked for it, when it wasn't the admin's own idea. */
export type Invite = { id: string; email: string; admin: boolean; by: string | null; for: string | null; link: string; at: number; until: number; sentAt: number | null; problem: string | null }

/** A Riftdoc as the Docs view lists it. */
export type DocPage = { module: string; object: string; title: string; words: string; page: string; made: number }

export type FocusGroup = { id: string; name: string; modules: string[] }

/** Messages pushed to each person over their feed channel. */
export type Feed = { t: 'tree' } | { t: 'touch'; id: string; at: number } | { t: 'comments'; id: string } | { t: 'tasks'; id: string } | { t: 'notice' } | { t: 'bye' }

export type Notice = { id: number; text: string; module: string | null; link: string | null }

/** One object that differs between a snapshot and its original. */
export type Change = {
  id: string
  /** `conflict`: both sides changed it, so a person has to choose. */
  kind: 'added' | 'changed' | 'removed' | 'conflict'
  /** How the side that is receiving the changes has it now; null when it isn't there. */
  ours: Obj | null
  /** How the incoming side has it; null when it was removed there. */
  theirs: Obj | null
}
export type ChangeSet = {
  /** Module receiving the changes. */
  into: string
  title: string
  background: string
  changes: Change[]
  /** Titles of whole modules that would be added. */
  modules: { id: string; title: string }[]
}
/** What to do with a change, by `module/object`. Unlisted changes are taken; unlisted conflicts are left alone. */
export type Choices = Record<string, 'ours' | 'theirs' | 'both'>

export type Timeline = {
  versions: { id: string; name: string; auto: boolean; by: string | null; at: number }[]
  origin: { id: string; title: string } | null
  /** Snapshots: changes to bring in, and changes to offer. */
  incoming: number
  outgoing: number
  proposals: { id: string; by: string; note: string; at: number; mine: boolean }[]
}
