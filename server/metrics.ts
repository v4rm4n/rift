import { monitorEventLoopDelay } from 'node:perf_hooks'
import { controls } from './controls.ts'
import { pool } from './db.ts'

/** Light, in-memory health numbers: one bucket per minute for the last hour. */
type Minute = { at: number; requests: number; errors: number; ms: number[]; messages: number; online: number }

const minutes: Minute[] = []
const recentErrors: { at: number; where: string; message: string; n: number }[] = []
const loop = monitorEventLoopDelay({ resolution: 20 })
loop.enable()
let online = () => 0

const current = (): Minute => {
  const at = Math.floor(Date.now() / 60_000) * 60_000
  let m = minutes.at(-1)
  if (m?.at !== at) {
    m = { at, requests: 0, errors: 0, ms: [], messages: 0, online: online() }
    minutes.push(m)
    if (minutes.length > 60) minutes.shift()
  }
  return m
}

export const metrics = {
  watchOnline(fn: () => number) {
    online = fn
    setInterval(() => { const m = current(); m.online = Math.max(m.online, fn()) }, 10_000).unref()
  },
  request(ms: number, failed: boolean) {
    const m = current()
    m.requests++
    if (failed) m.errors++
    if (m.ms.length < 2000) m.ms.push(ms)
  },
  message() { current().messages++ },
  error(where: string, e: unknown) {
    const message = e instanceof Error ? e.message : String(e)
    const i = recentErrors.findIndex((x) => x.where === where && x.message === message)
    const n = i < 0 ? 1 : recentErrors.splice(i, 1)[0].n + 1
    recentErrors.unshift({ at: Date.now(), where, message, n })
    recentErrors.length = Math.min(recentErrors.length, 20)
  },
  snapshot() {
    current()
    const all = minutes.flatMap((m) => m.ms).sort((a, b) => a - b)
    const q = (p: number) => all[Math.min(all.length - 1, Math.floor(all.length * p))] ?? 0
    const now = Math.floor(Date.now() / 60_000) * 60_000
    const by = new Map(minutes.map((m) => [m.at, m]))
    const out = {
      uptime: process.uptime(),
      memory: process.memoryUsage().rss,
      loopDelay: loop.mean / 1e6 - 20 > 0 ? loop.mean / 1e6 - 20 : 0,
      p50: q(0.5),
      p95: q(0.95),
      errors: recentErrors,
      minutes: Array.from({ length: 60 }, (_, i) => {
        const at = now - (59 - i) * 60_000
        const m = by.get(at)
        return { at, requests: m?.requests ?? 0, errors: m?.errors ?? 0, messages: m?.messages ?? 0, online: m?.online ?? 0 }
      }),
    }
    loop.reset()
    return out
  },
}

/**
 * The activity log that the admin sees. It stays small however busy Rift gets:
 *
 *  - Everything is counted, per day and kind, for the charts. That is all they need.
 *  - Lines are for reading. The same person doing the same thing again within ten minutes is one
 *    line with a count, and a burst of more than a few hundred lines at once is summed up by kind.
 *  - It is written every few seconds at most, not on every request.
 */
const IMPORTANT = /^(user-|password-|invite-|sign-in-failed)/
const COUNTS = ['sign-in', 'edit', 'module', 'guest']
const [EVERY, TOGETHER, BURST] = [5000, 10 * 60_000, 200]
type Line = { kind: string; subject: string | null; moduleId: string | null; detail: string | null; n: number }

let lines = new Map<string, Line>()
let counts = new Map<string, number>()
let actives = new Set<string>()
let seen = new Set<string>()
let timer: NodeJS.Timeout | null = null
/** Lines written lately, which may still get a higher count. */
const recent = new Map<string, { id: number; at: number }>()

/** Never fails or holds up the caller. */
export function log(kind: string, subject: string | null, moduleId: string | null = null, detail: string | null = null) {
  counts.set(kind, (counts.get(kind) ?? 0) + 1)
  if (subject) {
    seen.add(subject)
    if (COUNTS.includes(kind)) actives.add(subject)
  }
  if (controls().log === 'all' || IMPORTANT.test(kind)) {
    let line: Line = { kind, subject, moduleId, detail, n: 0 }
    let key = JSON.stringify([kind, subject, detail])
    if (!lines.has(key) && lines.size >= BURST) { line = { ...line, subject: null, moduleId: null, detail: null }; key = JSON.stringify([kind, null, null]) }
    if (!lines.has(key)) lines.set(key, line)
    lines.get(key)!.n++
  }
  timer ??= setTimeout(() => void flushLog(), EVERY)
  timer.unref()
}

let writing = Promise.resolve()
/** Write down what is waiting. */
export function flushLog(): Promise<void> {
  if (timer) clearTimeout(timer)
  timer = null
  const [l, c, a, s] = [lines, counts, actives, seen]
  lines = new Map(); counts = new Map(); actives = new Set(); seen = new Set()
  writing = writing.then(async () => {
    if (!c.size) return
    await pool.query(`INSERT INTO day_count SELECT current_date, * FROM unnest($1::text[], $2::int[]) ON CONFLICT (day, kind) DO UPDATE SET n = day_count.n + EXCLUDED.n`, [[...c.keys()], [...c.values()]])
    if (a.size) await pool.query('INSERT INTO active SELECT current_date, unnest($1::text[]) ON CONFLICT DO NOTHING', [[...a]])
    if (s.size) await pool.query('INSERT INTO seen SELECT unnest($1::text[]), now() ON CONFLICT (subject) DO UPDATE SET at = now()', [[...s]])
    const old = Date.now() - TOGETHER
    for (const [k, r] of recent) if (r.at < old) recent.delete(k)
    for (const [key, x] of l) {
      const was = recent.get(key)
      if (was && (await pool.query('UPDATE event SET n = n + $2, at = now() WHERE id = $1', [was.id, x.n])).rowCount) continue
      const { rows: [made] } = await pool.query('INSERT INTO event(kind, subject, module_id, detail, n) VALUES ($1, $2, $3, $4, $5) RETURNING id', [x.kind, x.subject, x.moduleId, x.detail, x.n])
      recent.set(key, { id: made.id, at: Date.now() })
    }
  }).catch((e) => report('activity log', e))
  return writing
}

const said = new Map<string, { at: number; more: number }>()
/** Put an error in the server's own log. The same one again within a minute is only counted. */
export function report(where: string, e: unknown) {
  metrics.error(where, e)
  const key = `${where} ${e instanceof Error ? e.message : e}`
  const was = said.get(key)
  if (was && Date.now() - was.at < 60_000) { was.more++; return }
  if (said.size > 500) said.clear()
  said.set(key, { at: Date.now(), more: 0 })
  console.error(where, was?.more ? `(${was.more} more like this since the last one)` : '', e)
}
