import { mix, theme } from './theme.ts'
import { toScreen, type Cam, type Pt } from './geom.ts'

/** Milliseconds a point glows. Only points drawn with the button down leave a trail; hovering just moves the dot. */
const LIFE = [260, 1500, 1500]
const RADIUS = 4.6

type Spot = { x: number; y: number; at: number; kind: number }
type Spark = { x: number; y: number; vx: number; vy: number; at: number; ms: number; size: number; hue: number; spin: number }
type Trail = { color: string; /** When the laser was put away. */ ended: number; spots: Spot[]; sparks: Spark[]; rings: { x: number; y: number; at: number }[] }

/**
 * Laser pointers, one per person: a dot that follows the pointer and, while the
 * button is down, a ribbon of light that thins out as it ages. Each press is a ribbon of its own,
 * sparks thrown off by quick moves, and a ripple wherever someone presses.
 * Nothing of it is ever saved.
 */
export class Laser {
  private trails = new Map<number, Trail>()

  /** Add world points as x, y, kind. `spread` plays a batch that came over the network back over that many ms. */
  add(who: number, color: string, pts: number[], spread: number) {
    const now = performance.now()
    let t = this.trails.get(who)
    if (!t) this.trails.set(who, (t = { color, ended: 0, spots: [], sparks: [], rings: [] }))
    t.ended = 0
    const n = pts.length / 3
    for (let i = 0; i < n; i++) {
      const [x, y, kind] = [pts[i * 3], pts[i * 3 + 1], pts[i * 3 + 2]]
      const at = now + (spread * (i + 1)) / n
      const last = t.spots.at(-1)
      if (kind === 2) t.rings.push({ x, y, at })
      t.spots.push({ x, y, at, kind: kind in LIFE ? kind : 0 })
      const far = last && kind === 1 ? Math.hypot(x - last.x, y - last.y) : 0
      if ((far && Math.random() < 0.55) || kind === 2) {
        for (let k = kind === 2 ? 9 : 1; k > 0; k--) {
          const [a, v] = [Math.random() * 7, (kind === 2 ? 70 : 24) * (0.4 + Math.random())]
          t.sparks.push({ x, y, vx: Math.cos(a) * v, vy: Math.sin(a) * v, at, ms: 420 + Math.random() * 520, size: 3 + Math.random() * 6, hue: Math.floor(Math.random() * 3), spin: Math.random() * 2 })
        }
      }
    }
    if (t.spots.length > 1500) t.spots.splice(0, t.spots.length - 1500)
    if (t.sparks.length > 160) t.sparks.splice(0, t.sparks.length - 160)
  }
  /** Put away: whatever still glows fades out. */
  end(who: number) { const t = this.trails.get(who); if (t) t.ended ||= performance.now() }
  clear() { this.trails.clear() }
  /** Whether someone's laser is glowing right now. */
  on = (who: number) => { const t = this.trails.get(who); return !!t && !t.ended }

  /** Draw every trail. Returns true while anything still glows. */
  draw(g: CanvasRenderingContext2D, cam: Cam, calm: boolean): boolean {
    if (!this.trails.size) return false
    const now = performance.now()
    const dark = theme().dark
    let busy = false
    g.save()
    if (dark) g.globalCompositeOperation = 'lighter'
    for (const [who, t] of this.trails) {
      // The newest point outlives the trail, so the dot stays while the pointer rests.
      const age = (s: Spot) => (now - s.at) / LIFE[s.kind]
      const tip = t.spots.at(-1)
      const dot = t.ended ? Math.max(0, 1 - (now - t.ended) / 260) : 1
      t.spots = t.spots.filter((s) => age(s) < 1 || (s === tip && dot > 0))
      t.sparks = t.sparks.filter((s) => now - s.at < s.ms)
      t.rings = t.rings.filter((r) => now - r.at < 620)
      if (!t.spots.length && !t.sparks.length && !t.rings.length) { this.trails.delete(who); continue }
      busy ||= t.ended > 0 || t.spots.some((s) => s.kind > 0) || t.sparks.length > 0 || t.rings.length > 0

      const live = t.spots.filter((s) => s.at <= now)
      const pts = live.map((s) => ({ ...toScreen(s, cam), kind: s.kind, r: RADIUS * Math.max(0, 1 - age(s)) ** 0.7 }))
      const head = pts.at(-1)
      const hot = dark ? '#ffffff' : mix('#ffffff', t.color, 0.86)
      for (const [wide, alpha, color] of [[5, 0.09, t.color], [2.9, 0.16, t.color], [1.35, 0.92, t.color], [0.5, 1, hot]] as const) {
        g.globalAlpha = alpha
        g.fillStyle = color
        g.fill(ribbon(pts, wide))
        if (!head) continue
        g.beginPath()
        g.arc(head.x, head.y, 5.2 * wide * dot, 0, 7)
        g.fill()
      }

      if (calm) continue
      for (const r of t.rings) {
        const k = (now - r.at) / 620
        if (k < 0) continue
        const c = toScreen(r, cam)
        g.strokeStyle = t.color
        for (const [lag, size] of [[0, 46], [0.22, 30]]) {
          const q = Math.max(0, k - lag) / (1 - lag)
          g.globalAlpha = 0.75 * (1 - q)
          g.lineWidth = 3 * (1 - q) + 0.4
          g.beginPath()
          g.ellipse(c.x, c.y, 6 + size * (1 - (1 - q) ** 3), (6 + size * (1 - (1 - q) ** 3)) * 0.94, 0.5, 0, 7)
          g.stroke()
        }
      }
      const tints = [t.color, dark ? '#ffffff' : mix('#ffffff', t.color, 0.35), '#ffc800']
      for (const s of t.sparks) {
        const k = (now - s.at) / s.ms
        if (k < 0) continue
        const c = toScreen(s, cam)
        const go = ((1 - (1 - k) ** 2) * s.ms) / 1000
        star(g, c.x + s.vx * go, c.y + s.vy * go + 26 * k * k, s.size * (1 - k), s.spin + k * 2)
        g.globalAlpha = 1 - k * k
        g.fillStyle = tints[s.hue]
        g.fill()
      }
    }
    g.restore()
    return busy
  }
}

/** One closed shape along the points, `wide` times their radius. A press starts a new stroke. */
function ribbon(pts: (Pt & { r: number; kind: number })[], wide: number): Path2D {
  const p = new Path2D()
  for (let i = 0; i < pts.length; i++) {
    const b = pts[i]
    if (!b.kind) continue
    const rb = b.r * wide
    // Everything turns the same way, so overlaps join instead of cancelling out.
    p.moveTo(b.x + rb, b.y)
    p.arc(b.x, b.y, rb, 0, Math.PI * 2, true)
    const a = pts[i - 1]
    if (!a?.kind || b.kind === 2) continue // a new press never reaches back to the last one
    const l = Math.hypot(b.x - a.x, b.y - a.y)
    if (l < 0.5) continue
    const [nx, ny, ra] = [-(b.y - a.y) / l, (b.x - a.x) / l, a.r * wide]
    p.moveTo(a.x + nx * ra, a.y + ny * ra)
    p.lineTo(b.x + nx * rb, b.y + ny * rb)
    p.lineTo(b.x - nx * rb, b.y - ny * rb)
    p.lineTo(a.x - nx * ra, a.y - ny * ra)
    p.closePath()
  }
  return p
}

function star(g: CanvasRenderingContext2D, x: number, y: number, r: number, spin: number) {
  g.beginPath()
  for (let i = 0; i < 8; i++) {
    const [a, d] = [spin + (i * Math.PI) / 4, i % 2 ? r * 0.32 : r]
    g.lineTo(x + Math.cos(a) * d, y + Math.sin(a) * d)
  }
  g.closePath()
}
