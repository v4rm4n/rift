import { useEffect } from 'react'
import { LESSONS } from '../learn/lessons.ts'
import { go } from '../lib/nav.ts'
import { oops } from '../lib/notes.ts'
import { discard, practice, stop, tick } from '../lib/practice.ts'
import { space } from '../lib/session.ts'
import { useStore } from '../lib/store.ts'
import { Icon } from './icons.tsx'
import { Button, IconButton, Panel } from './kit.tsx'

/** One step of a lesson at a time, below its practice canvas. It only watches; nothing is held back until a step is done. */
export default function Coach({ id }: { id: string }) {
  const lesson = LESSONS.find((l) => l.id === id)
  const run = useStore(practice, (v) => v.runs[id])
  useEffect(() => {
    if (!lesson) return
    let on = true
    let timer: ReturnType<typeof setTimeout>
    const look = async () => {
      const { board: b, at } = space.get()
      const now = practice.get().runs[id]
      if (!now || !b) return
      const did = (n: number) => practice.get().runs[id]?.done.includes(n) ?? false
      if (!b.diving && b.scene.synced && b.scene.id === at) {
        for (const [n, step] of lesson.steps.entries()) {
          if (did(n)) continue
          if (await Promise.resolve(step.done({ b, s: b.scene, at, root: now.module, did })).catch(() => false)) tick(id, n, lesson.steps.length)
          if (!on) return
        }
      }
      if (practice.get().runs[id]?.done.length !== lesson.steps.length) timer = setTimeout(look, 500)
    }
    void look()
    return () => { on = false; clearTimeout(timer) }
  }, [id])
  if (!lesson || !run) return null
  const left = lesson.steps.findIndex((_, n) => !run.done.includes(n))
  const leave = (how: () => unknown) => () => { go('/settings/learn'); void how() }
  return (
    <Panel from="bottom" className="coach" label="Lesson">
      <header>
        <Icon name="learn" size={18} /><h2>{lesson.title}</h2>
        <span className="dots" role="img" aria-label={`${run.done.length} of ${lesson.steps.length} done`}>{lesson.steps.map((_, n) => <i key={n} className={run.done.includes(n) ? 'done' : n === left ? 'now' : ''} />)}</span>
        <IconButton icon="close" label="Stop this lesson" size={14} onClick={() => stop(id)} />
      </header>
      <p key={left} aria-live="polite">{left < 0 ? <><b>That’s it.</b> {lesson.more}</> : lesson.steps[left].say}</p>
      {left < 0 && (
        <div className="row tight">
          <Button kind="main" onClick={leave(() => discard(id).catch(oops))}>Delete practice and go on</Button>
          <Button onClick={leave(() => stop(id))}>Keep it</Button>
        </div>
      )}
    </Panel>
  )
}
