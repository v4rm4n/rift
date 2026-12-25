import { cleanLearned } from '../../../shared/model.ts'
import { api } from './api.ts'
import { savePrefs } from './look.ts'
import { go } from './nav.ts'
import { Store } from './store.ts'
import { loadTree, mod, pathTo, setTree, world } from './world.ts'
import type { Lesson } from '../learn/lessons.ts'

/** Practice modules and how far someone is in them. They are ordinary modules, off the canvas; this browser remembers which is which. */
type Run = { module: string; done: number[] }
const KEY = 'rift-practice'
const kept = (): Record<string, Run> => { try { return JSON.parse(localStorage.getItem(KEY) ?? '{}') } catch { return {} } }
export const practice = new Store({ runs: kept() })

function set(lesson: string, run: Run | null) {
  const { [lesson]: _, ...rest } = practice.get().runs
  practice.set({ runs: run ? { ...rest, [lesson]: run } : rest })
  localStorage.setItem(KEY, JSON.stringify(practice.get().runs))
}
/** The lesson a module is for, if it is in a practice module. */
export function lessonAt(runs: Record<string, Run>, at: string): string | null {
  const top = pathTo(at)[0]?.id
  return top ? Object.keys(runs).find((k) => runs[k].module === top) ?? null : null
}

export async function begin(l: Lesson) {
  const there = practice.get().runs[l.id]
  if (there && mod(there.module)) return go(`/m/${there.module}`)
  const { file, packed } = await import('../learn/draw.ts')
  const { id } = await api.post<{ id: string }>('/import', file(l.make(), await packed(l.media)))
  await api.put(`/modules/${id}/shelf`, { off: true })
  set(l.id, { module: id, done: [] })
  await loadTree()
  go(`/m/${id}`)
}
export function tick(lesson: string, step: number, steps: number) {
  const run = practice.get().runs[lesson]
  if (!run || run.done.includes(step)) return
  const done = [...run.done, step]
  set(lesson, { ...run, done })
  const { learned } = world.get().me!.prefs
  if (done.length === steps && !learned.includes(lesson)) savePrefs({ learned: cleanLearned([...learned, lesson]) })
}
/** Put the lesson away and leave the module as any other. */
export const stop = (lesson: string) => set(lesson, null)
/** Delete the practice module for good. It held nothing but the exercise and what was drawn on it. */
export async function discard(lesson: string) {
  const run = practice.get().runs[lesson]
  set(lesson, null)
  if (!run || !mod(run.module)) return
  const inside = new Set([run.module])
  for (const id of inside) for (const t of world.get().tree) if (t.parentId === id) inside.add(t.id)
  await api.post(`/modules/${run.module}/trash`)
  await api.del(`/modules/${run.module}`)
  setTree(world.get().tree.filter((t) => !inside.has(t.id)))
}
