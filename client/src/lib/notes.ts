import { Store } from './store.ts'

/** Short messages and questions, shown over whatever screen is open. */
export type Toast = { id: number; text: string; bad: boolean; action?: { label: string; run: () => void } }
export type Ask = { title: string; body: string; yes: string; other?: string; danger: boolean; input?: { label: string; value: string; optional?: boolean }; done: (v: string | null) => void }
/** Something that takes a while. `part` runs from 0 to 1. */
export type Job = { id: number; text: string; part: number; stop?: () => void }
export const notes = new Store({ toasts: [] as Toast[], jobs: [] as Job[], ask: null as Ask | null })

let n = 0
export function say(text: string, more: { bad?: boolean; /** It takes a moment to read and decide. */ slow?: boolean; action?: Toast['action'] } = {}) {
  const id = ++n
  notes.set((v) => ({ toasts: [...v.toasts.slice(-3), { id, text, bad: !!more.bad, action: more.action }] }))
  setTimeout(() => drop(id), more.slow ? 14_000 : more.action || more.bad ? 7000 : 3800)
}
/** Show that something is going on, until `done`. */
export function working(text: string) {
  const id = ++n
  const put = (more: Partial<Job>) => notes.set((v) => ({ jobs: v.jobs.map((j) => (j.id === id ? { ...j, ...more } : j)) }))
  notes.set((v) => ({ jobs: [...v.jobs, { id, text, part: 0 }] }))
  return { at: (part: number) => put({ part }), stop: (stop: () => void) => put({ stop }), done: () => notes.set((v) => ({ jobs: v.jobs.filter((j) => j.id !== id) })) }
}
export const drop = (id: number) => notes.set((v) => ({ toasts: v.toasts.filter((t) => t.id !== id) }))
export const oops = (e: unknown) => say(e instanceof Error ? e.message : String(e), { bad: true })

/** Resolves to null when cancelled, 'other' for the second choice, otherwise to what was typed ('' without an input). */
export const ask = (q: { title: string; body?: string; yes: string; other?: string; danger?: boolean; input?: Ask['input'] }) =>
  new Promise<string | null>((done) => notes.set({
    ask: { body: '', danger: false, ...q, done: (v) => { notes.set({ ask: null }); done(v) } },
  }))
