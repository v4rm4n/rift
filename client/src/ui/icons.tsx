import rough from 'roughjs'
import { memo } from 'react'

/** Every icon is a plain path run once through the same doodle engine as the canvas. */
const PATHS = {
  select: 'M5 3.5L19 11L12.6 13L9.6 19.5Z',
  hand: 'M8 12.5V6.2M8 11V5a1.5 1.5 0 0 1 3 0v5M11 9.5V3.9a1.5 1.5 0 0 1 3 0V10M14 10V5.2a1.5 1.5 0 0 1 3 0V14c0 4-2 6.5-5.5 6.5S6.8 18.5 5 15L3.8 12.6a1.4 1.4 0 0 1 2.4-1.3L8 13.5',
  rect: 'M4 6H20V18H4Z',
  ellipse: 'M12 4.5C17 4.5 20.5 8 20.5 12S17 19.5 12 19.5S3.5 16 3.5 12S7 4.5 12 4.5',
  diamond: 'M12 3L21 12L12 21L3 12Z',
  link: 'M4 19C6 10 11 7 19 6.5M13.5 3.5L19.5 6.5L15.5 11.5',
  line: 'M4.5 19.5L19.5 4.5',
  pencil: 'M4 20L5.5 14.8L16.5 3.8L20.2 7.5L9.2 18.5ZM14 6.3L17.7 10',
  laser: 'M4 20L11 13M9.2 11.2L12.8 14.8M16 3V6.5M21 8H17.5M19.5 4.5L17 7M14 7.5L13 5M16.5 10L19 11.5',
  spot: 'M12 7.6C14.6 7.6 16.4 9.4 16.4 12C16.4 14.6 14.6 16.4 12 16.4C9.4 16.4 7.6 14.6 7.6 12C7.6 9.4 9.4 7.6 12 7.6M12 2.5V3.6M12 20.4V21.5M2.5 12H3.6M20.4 12H21.5M5.3 5.3L6 6M18 18L18.7 18.7M5.3 18.7L6 18M18 6L18.7 5.3',
  text: 'M5 7V4.5H19V7M12 4.5V19.5M9 19.5H15',
  note: 'M4.5 4.5H19.5V14L14 19.5H4.5ZM19.5 14H14V19.5',
  image: 'M3.5 5H20.5V19H3.5ZM4 17L9 11.5L13 15.5L15.5 13L20 17.5M15.5 9.2A1.2 1.2 0 1 0 15.6 9.2',
  eraser: 'M8.5 19.5L3.8 14.8L13.8 4.8L20 11L11.5 19.5ZM9 9.6L15.2 15.8M11.5 19.5H20',
  module: 'M3 5H21V20H3ZM8 9.5H16V15.5H8Z',
  tree: 'M4 3.5H10V7.5H4ZM14 9.5H20V13.5H14ZM14 17H20V21H14ZM7 7.5V19H14M7 11.5H14',
  arrange: 'M3.5 9H9.5V15H3.5ZM14.5 4H20.5V9.5H14.5ZM14.5 14.5H20.5V20H14.5ZM9.5 12H12M12 6.8V17.2M12 6.8H14.5M12 17.2H14.5',
  groups: 'M12 3.5L21 8L12 12.5L3 8ZM3 12.3L12 16.8L21 12.3M3 16.3L12 20.8L21 16.3',
  clock: 'M12 3.5C17 3.5 20.5 7 20.5 12S17 20.5 12 20.5S3.5 17 3.5 12S7 3.5 12 3.5M12 7.5V12.5L15.5 14.5',
  share: 'M15 8.5A3 3 0 1 0 9 8.5A3 3 0 1 0 15 8.5M4.5 20C5 15.5 8 14 12 14M17.5 14V21M14 17.5H21',
  settings: 'M4 7H11M16 7H20M4 17H7M12 17H20M13.5 4.8A2.2 2.2 0 1 0 13.6 4.8M9.5 14.8A2.2 2.2 0 1 0 9.6 14.8',
  eye: 'M2.5 12C5.5 7 8.5 5.5 12 5.5S18.5 7 21.5 12C18.5 17 15.5 18.5 12 18.5S5.5 17 2.5 12M12 9.3A2.7 2.7 0 1 0 12.1 9.3',
  eyeOff: 'M2.5 12C5.5 7 8.5 5.5 12 5.5S18.5 7 21.5 12C18.5 17 15.5 18.5 12 18.5S5.5 17 2.5 12M4 20L20 4',
  lock: 'M5.5 11H18.5V20.5H5.5ZM8 11V8C8 3 16 3 16 8V11',
  unlock: 'M5.5 11H18.5V20.5H5.5ZM8 11V8C8 3 15 3 16 6.5',
  fade: 'M12 3.5C17 3.5 20.5 7 20.5 12S17 20.5 12 20.5S3.5 17 3.5 12S7 3.5 12 3.5M12 3.5V20.5M8.5 6V18M5.8 8.5V15.5',
  undo: 'M8.5 4.5L4 9L8.5 13.5M4 9H14C22 9 21 19 14 19H9',
  redo: 'M15.5 4.5L20 9L15.5 13.5M20 9H10C2 9 3 19 10 19H15',
  plus: 'M12 5V19M5 12H19',
  minus: 'M5 12H19',
  close: 'M6 6L18 18M18 6L6 18',
  check: 'M4.5 12.5L10 18L19.5 6.5',
  right: 'M9 5L16 12L9 19',
  down: 'M5 9L12 16L19 9',
  left: 'M15 5L8 12L15 19',
  chain: 'M9.5 14.5L14.5 9.5M8.5 10.5L5.5 13.5C2 17 7 22 10.5 18.5L13.5 15.5M10.5 8.5L13.5 5.5C17 2 22 7 18.5 10.5L15.5 13.5',
  up: 'M5 15L12 8L19 15',
  out: 'M14 4.5H19.5V10M19.5 4.5L11 13M17 14V19.5H4.5V7H10',
  trash: 'M4 6.5H20M9 6.5V4H15V6.5M6 6.5L7 20.5H17L18 6.5M10 10.5V16.5M14 10.5V16.5',
  copy: 'M8.5 8.5H20V20H8.5ZM5.5 15.5H4V4H15.5V5.5',
  front: 'M8 8H20.5V20.5H8ZM4.5 13V4.5H13M10 12L16 12M10 15.5H14',
  back: 'M4 4H15V15H4ZM18.5 11V19.5H10',
  focus: 'M4 8.5V4H8.5M15.5 4H20V8.5M20 15.5V20H15.5M8.5 20H4V15.5M12 9A3 3 0 1 0 12.1 9',
  fit: 'M4 9V4H9M15 4H20V9M20 15V20H15M9 20H4V15',
  camera: 'M3.5 7.5H8L9.5 5H14.5L16 7.5H20.5V19H3.5ZM12 9.8A3.3 3.3 0 1 0 12.1 9.8',
  sync: 'M19.5 10C18 6 15 4.5 12 4.5C8.5 4.5 6 6.5 5 9M4.5 4.5V9.5H9.5M4.5 14C6 18 9 19.5 12 19.5C15.5 19.5 18 17.5 19 15M19.5 19.5V14.5H14.5',
  merge: 'M6 4V12C6 16 9 17 12 17H18M14.5 13.5L18.5 17L14.5 20.5M6 12V20',
  comment: 'M4 4.5H20V16H12L7.5 20.5V16H4ZM8 8.8H16M8 12H13',
  send: 'M3.5 11.5L20.5 4L15 20.5L11.3 13.2ZM11.3 13.2L20.5 4',
  bell: 'M6 16.5C7.5 14.5 6.5 11 7.5 8.5C9 4.5 15 4.5 16.5 8.5C17.5 11 16.5 14.5 18 16.5ZM10 19.5C11 21 13 21 14 19.5',
  globe: 'M12 3.5C17 3.5 20.5 7 20.5 12S17 20.5 12 20.5S3.5 17 3.5 12S7 3.5 12 3.5M3.8 12H20.2M12 3.5C8 8 8 16 12 20.5C16 16 16 8 12 3.5',
  user: 'M15.5 8A3.5 3.5 0 1 0 8.5 8A3.5 3.5 0 1 0 15.5 8M4.5 20.5C5 12.5 19 12.5 19.5 20.5',
  users: 'M12 8.5A3 3 0 1 0 6 8.5A3 3 0 1 0 12 8.5M2.5 19.5C3 13 15 13 15.5 19.5M15 5.8C18.5 5 19.5 10.5 16 11.5M17.5 14C20 14.5 21.2 16.5 21.5 19.5',
  table: 'M3.5 5H20.5V19H3.5ZM3.5 9.8H20.5M3.5 14.4H20.5M9.2 5V19M14.8 5V19',
  checklist: 'M4 5H8V9H4ZM4 15H8V19H4ZM11.5 7H20M11.5 17H20M5 6.8L6 7.8L8.6 4.4',
  task: 'M12 3.5C17 3.5 20.5 7 20.5 12S17 20.5 12 20.5S3.5 17 3.5 12S7 3.5 12 3.5M8 12.3L11 15.3L16.3 9.2',
  learn: 'M12 6.5C9.5 4.5 6 4.3 3.5 5V18.5C6 17.8 9.5 18 12 20C14.5 18 18 17.8 20.5 18.5V5C18 4.3 14.5 4.5 12 6.5V20',
  plan: 'M4 5.5H20V20H4ZM4 10H20M8.5 3V7M15.5 3V7M8 15L10.8 17.4L16 12.8',
  grow: 'M13.5 4.5H19.5V10.5M19.5 4.5L13 11M10.5 19.5H4.5V13.5M4.5 19.5L11 13',
  magnet: 'M5 4H9.5V12C9.5 15.5 14.5 15.5 14.5 12V4H19V12C19 22 5 22 5 12ZM5 8H9.5M14.5 8H19',
  frame: 'M7 3.5V20.5M17 3.5V20.5M3.5 7H20.5M3.5 17H20.5',
  advanced: 'M4 4.5H10.5V10.5H4ZM4 14H10.5V20H4ZM14 14H20.5V20H14ZM17.2 4V11M13.7 7.5H20.7',
  chartLine: 'M4 4V20H20.5M7 15.5L11 10.5L14.5 13L19.5 6',
  chartArea: 'M4 4V20H20.5M4 14.5L9.5 8.5L14 12L20 6V20M9 13.5V20M14 14.5V20',
  chartPie: 'M12 3.5C17 3.5 20.5 7 20.5 12S17 20.5 12 20.5S3.5 17 3.5 12S7 3.5 12 3.5M12 3.5V12L19 16.5',
  chartDots: 'M4 4V20H20.5M9 15.5H9.1M12 10.5H12.1M15.5 13H15.6M18.5 7H18.6',
  chart: 'M4 4V20H20.5M8 16V12M12 16V7M16 16V10',
  palette: 'M12 3.5C6 3.5 3 8 3.5 12.5C4 17.5 8 20.5 12 20.5C14.5 20.5 13 17.5 14 16.3C15.5 14.5 20.5 17 20.5 11.5C20.5 7 17 3.5 12 3.5M8 10.5H8.1M12 7.5H12.1M16 10H16.1',
  dots: 'M5.5 12H5.6M12 12H12.1M18.5 12H18.6',
  search: 'M16.5 10.5A6 6 0 1 0 4.5 10.5A6 6 0 1 0 16.5 10.5M15 15L20 20',
  help: 'M8.5 8.5C8.5 3.5 16 4 15.5 8.5C15.2 11.5 12 11.5 12 14.5M12 18.8H12.1',
  signout: 'M13 4.5H5V19.5H13M10 12H20.5M16.5 8L20.5 12L16.5 16',
  alignLeft: 'M4 6H20M4 12H14M4 18H17',
  alignCenter: 'M4 6H20M7 12H17M5.5 18H18.5',
  alignRight: 'M4 6H20M10 12H20M7 18H20',
  curve: 'M4 18C9 18 8 6 20 6',
  elbow: 'M4 18H12V6H20',
  sharp: 'M4 20V5H19',
  round: 'M4 20V13C4 8 7 5 12 5H19',
  doc: 'M5.5 3.5H14.5L19 8V20.5H5.5ZM14.5 3.5V8H19M8.5 12H16M8.5 15H16M8.5 18H13',
  book: 'M5 4.5C5 3.8 5.5 3.5 6.5 3.5H19V17H6.5C5.5 17 5 17.8 5 18.7ZM5 18.7C5 20 5.5 20.5 6.5 20.5H19V17M8.5 7.5H15.5M8.5 10.5H13',
  heading: 'M6 4.5V19.5M18 4.5V19.5M6 12H18',
  bullets: 'M4.5 6H4.6M4.5 12H4.6M4.5 18H4.6M9 6H20M9 12H20M9 18H20',
  numbers: 'M4 4.5L5.5 3.8V9M3.8 14.5C4 13 7 13 6.8 15C6.7 16.5 4 17.5 3.8 19.5H7M11 6H20M11 12H20M11 18H20',
  quote: 'M5 4.5V19.5M10 7H20M10 12H20M10 17H16',
  code: 'M8.5 6.5L3 12L8.5 17.5M15.5 6.5L21 12L15.5 17.5',
  divider: 'M3.5 12H20.5M8 6.5H16M8 17.5H16',
  columns: 'M4 4.5H10.5V19.5H4ZM13.5 4.5H20V19.5H13.5Z',
  columns3: 'M3.5 4.5H7.5V19.5H3.5ZM10 4.5H14V19.5H10ZM16.5 4.5H20.5V19.5H16.5Z',
  grip: 'M9 6H9.1M15 6H15.1M9 12H9.1M15 12H15.1M9 18H9.1M15 18H15.1',
  bold: 'M7 4.5V19.5H13C18.5 19.5 18.5 11.5 13 11.5H7M7 4.5H12C16.5 4.5 16.5 11.5 12 11.5',
  italic: 'M10 4.5H17M7 19.5H14M14 4.5L10.5 19.5',
  strike: 'M17 7.5C15.5 3.5 7.5 3.5 7.5 8C7.5 10.5 10 11.5 12 12M4 12H20M12 12C15 13 17 14 16.5 16.5C16 20.5 8 20.5 6.5 16',
  split: 'M3.5 4.5H20.5V19.5H3.5ZM12.5 4.5V19.5M15 8.5H18M15 12H18',
  markdown: 'M3 6H21V18H3ZM6 15V9.5L8.8 12.8L11.5 9.5V15M16.5 9V15M14.3 12.8L16.5 15L18.7 12.8',
  write: 'M4 20L5.5 14.8L16.5 3.8L20.2 7.5L9.2 18.5ZM13 20H20',
  play: 'M7.5 4.5L19 12L7.5 19.5Z',
  pause: 'M8 5V19M16 5V19',
  volume: 'M4 9.5H7.5L12.5 5V19L7.5 14.5H4ZM16 9C17.8 10.8 17.8 13.2 16 15M18.5 6.5C22 10 22 14 18.5 17.5',
  mute: 'M4 9.5H7.5L12.5 5V19L7.5 14.5H4ZM16 9.5L21 14.5M21 9.5L16 14.5',
  loop: 'M4.5 11V9.5C4.5 7.5 6 6.5 7.5 6.5H19M15.5 3.5L19 6.5L15.5 9.5M19.5 13V14.5C19.5 16.5 18 17.5 16.5 17.5H5M8.5 14.5L5 17.5L8.5 20.5',
  floating: 'M20.5 11V5H3.5V18H10M13 13.5H21V19.5H13Z',
  full: 'M9 4H4V9M15 4H20V9M20 15V20H15M4 15V20H9',
  crop: 'M7 3V17H21M3 7H17V21',
  star: 'M12 3.5L14.5 9L20.5 9.6L16 13.6L17.4 19.5L12 16.4L6.6 19.5L8 13.6L3.5 9.6L9.5 9Z',
  film: 'M3.5 5H20.5V19H3.5ZM8 5V19M16 5V19M3.5 9.7H8M3.5 14.3H8M16 9.7H20.5M16 14.3H20.5',
  branch: 'M7 8.5C3.8 8.5 3.8 3.5 7 3.5S10.2 8.5 7 8.5V15.5C3.8 15.5 3.8 20.5 7 20.5S10.2 15.5 7 15.5M17 9.5C13.8 9.5 13.8 4.5 17 4.5S20.2 9.5 17 9.5C17 13 13 13.5 7 13.5',
  request: 'M7 8.5C3.8 8.5 3.8 3.5 7 3.5S10.2 8.5 7 8.5V15.5C3.8 15.5 3.8 20.5 7 20.5S10.2 15.5 7 15.5M7 8.5C8 12 11 13 14.5 13M17 15.5C13.8 15.5 13.8 10.5 17 10.5S20.2 15.5 17 15.5',
  download: 'M12 4V15M7 10.5L12 15.5L17 10.5M4.5 19.5H19.5',
  upload: 'M12 16V5M7 9.5L12 4.5L17 9.5M4.5 19.5H19.5',
} as const
export type IconName = keyof typeof PATHS

const gen = rough.generator()
const cache = new Map<string, string>()
function doodle(name: IconName): string {
  let d = cache.get(name)
  if (!d) {
    let seed = 7
    for (const c of name) seed = seed * 31 + c.charCodeAt(0)
    const shape = gen.path(PATHS[name], { roughness: 0.55, bowing: 1.1, seed: Math.abs(seed % 1e6) + 1, disableMultiStroke: true, preserveVertices: true })
    d = shape.sets.map((s) => gen.opsToPath(s, 1)).join('')
    cache.set(name, d)
  }
  return d
}

export const Icon = memo(function Icon({ name, size = 20 }: { name: IconName; size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={name === 'dots' || name === 'grip' ? 3.2 : 1.75} strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <path d={doodle(name)} />
    </svg>
  )
})

/** One half of a module torn corner to corner, with room in the middle for the next one. Turn it half way for the other half. */
export const TORN = 'M-29 -20Q-29 -29 -20 -29H15Q21 -29 17.5 -25.5L8 -16H-10Q-16 -16 -16 -10V8L-25.5 17.5Q-29 21 -29 15Z'
/** The same half with nothing inside. */
export const TORN_CORE = 'M-29 -20Q-29 -29 -20 -29H15Q21 -29 17.5 -25.5L-25.5 17.5Q-29 21 -29 15Z'

/** A module torn open, and in the rift the same thing again, a quarter turn on. Small sizes go one level less deep. */
export function Logo({ size = 28 }: { size?: number }) {
  const deep = size >= 40
  const both = (d: string) => <><path d={d} /><path d={d} transform="rotate(180)" /></>
  return (
    <svg width={size} height={size} viewBox="-30 -30 60 60" aria-hidden>
      <g fill="var(--blue)">{both(TORN)}</g>
      {deep && <g fill="var(--blue)" transform="rotate(90) scale(0.45)">{both(TORN)}</g>}
      <g fill="var(--red)" transform={deep ? 'scale(0.2)' : 'rotate(90) scale(0.45)'}>{both(TORN_CORE)}</g>
    </svg>
  )
}
