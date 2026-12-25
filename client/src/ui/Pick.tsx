import { useRef, useState, type ReactNode } from 'react'
import { ApiError } from '../lib/api.ts'
import { oops, say } from '../lib/notes.ts'
import { loadTree } from '../lib/world.ts'
import { Icon } from './icons.tsx'
import { Button, Segments } from './kit.tsx'

/**
 * Ticking several rows of a list. Only rows on show count as picked, so an
 * action never reaches something a filter has hidden; the ticks are kept and
 * come back with the rows.
 */
export function usePicks<T>(shown: T[], id: (t: T) => string, can: (t: T) => boolean = () => true, first?: Iterable<string>) {
  const [ids, setIds] = useState<ReadonlySet<string>>(() => new Set(first))
  const [busy, setBusy] = useState(false)
  const last = useRef<string | null>(null)
  const able = shown.filter(can)
  const list = able.filter((t) => ids.has(id(t)))
  const set = (some: T[], on: boolean) => setIds((was) => { const n = new Set(was); for (const t of some) n[on ? 'add' : 'delete'](id(t)); return n })
  return {
    list, busy, total: able.length,
    /** Every tick, also on rows that are filtered out. */
    ids, setIds,
    has: (t: T) => ids.has(id(t)),
    all: (on: boolean) => set(able, on),
    /** Lets go of what is picked. Ticks on hidden rows stay. */
    clear: () => set(list, false),
    /** A row's tick box. Shift-click takes everything since the last tick. */
    box: (t: T, label: string) => (
      <input type="checkbox" aria-label={`Pick ${label}`} checked={ids.has(id(t))} disabled={!can(t) || busy} onChange={(e) => {
        const [a, b] = [able.findIndex((x) => id(x) === last.current), able.indexOf(t)]
        const range = (e.nativeEvent as MouseEvent).shiftKey && a >= 0
        set(range ? able.slice(Math.min(a, b), Math.max(a, b) + 1) : [t], e.target.checked)
        last.current = id(t)
      }} />
    ),
    /** Do something to each, one after the other. Says what happened, then lets go of the ones that worked. */
    async each(some: T[], act: (t: T) => Promise<unknown>, done: (n: number) => string, more: { gone?: boolean; undo?: (done: T[]) => void } = {}) {
      setBusy(true)
      const ok: T[] = []
      const bad: unknown[] = []
      for (const t of some) {
        try { await act(t); ok.push(t) } catch (e) {
          // Deleting something may have taken others in the list along.
          if (more.gone && e instanceof ApiError && e.status === 404) ok.push(t)
          else bad.push(e)
        }
      }
      setBusy(false)
      set(ok, false)
      await loadTree().catch(oops)
      if (ok.length) say(done(ok.length), more.undo && { action: { label: 'Undo', run: () => more.undo!(ok) } })
      if (bad.length === 1) oops(bad[0])
      else if (bad.length) say(`${bad.length} didn’t work: ${(bad[0] as Error).message}`, { bad: true })
    },
  }
}
export type Picks<T> = ReturnType<typeof usePicks<T>>

/** The line above a list: pick all, how many are picked, and what to do with them. */
export function PickBar({ picks, children }: { picks: Picks<any>; children: ReactNode }) {
  const n = picks.list.length
  if (!picks.total) return null
  return (
    <div className={`picks ${n ? 'on' : ''}`} role="group" aria-label="Picked">
      <label data-tip={n ? undefined : 'Shift-click takes a whole stretch'}>
        <input type="checkbox" checked={n === picks.total} ref={(el) => { if (el) el.indeterminate = n > 0 && n < picks.total }} disabled={picks.busy} onChange={() => picks.all(n < picks.total)} />
        {picks.busy ? 'Working…' : n ? `${n} of ${picks.total}` : 'Pick all'}
      </label>
      {n > 0 && !picks.busy && children}
    </div>
  )
}

export const count = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`
/** Names for a question about several things: the first few, then how many more. */
export const names = (list: string[]) => list.slice(0, 5).map((t) => `“${t}”`).join(', ') + (list.length > 5 ? ` and ${list.length - 5} more` : '')

/** Search, and one or two ways to narrow a list down. */
export function Sift<F extends string>({ what, find, setFind, value, onChange, options, children }: {
  what: string; find: string; setFind: (v: string) => void; value?: F; onChange?: (v: F) => void; options?: { value: F; label: string }[]; children?: ReactNode
}) {
  return (
    <div className="row sift">
      <label className="search"><Icon name="search" size={16} /><input placeholder={what} aria-label={what} value={find} onChange={(e) => setFind(e.target.value)} onKeyDown={(e) => { if (e.key === 'Escape' && find) { e.stopPropagation(); setFind('') } }} /></label>
      {options && <Segments label="Show" value={value!} onChange={onChange!} options={options} />}
      {children}
    </div>
  )
}

/** Long lists open in steps, so a thousand rows don't slow the page down. */
export function useSteps<T>(list: T[], step = 100): [T[], ReactNode] {
  const [n, setN] = useState(step)
  return [list.slice(0, n), list.length > n && <Button kind="quiet" className="more" onClick={() => setN(n + step)}>Show {Math.min(step, list.length - n)} more of {list.length - n}</Button>]
}
