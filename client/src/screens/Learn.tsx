import { useRef } from 'react'
import { ABOUT_SPRINTS, NUTSHELL } from '../../../shared/model.ts'
import { LESSONS, type Lesson } from '../learn/lessons.ts'
import { addTemplate, TEMPLATES } from '../learn/templates.ts'
import { oops } from '../lib/notes.ts'
import { begin, discard, practice } from '../lib/practice.ts'
import { useStore } from '../lib/store.ts'
import { mod, world } from '../lib/world.ts'
import { Icon } from '../ui/icons.tsx'
import { Button, Card, IconButton } from '../ui/kit.tsx'

/** Short lessons and ready-made modules. Nothing in here ever opens by itself. */
export function Learn() {
  const { gitlab, prefs: { learned } } = useStore(world, (v) => v.me!)
  const { runs } = useStore(practice, (v) => v)
  const busy = useRef(false)
  // A second click while the first is on its way must not make a second copy.
  const does = (fn: () => Promise<unknown>) => () => { if (busy.current) return; busy.current = true; void fn().catch(oops).finally(() => { busy.current = false }) }
  const again = async (l: Lesson) => { await discard(l.id); await begin(l) }
  return (
    <>
      <Card title="What Rift is" note={<>{NUTSHELL} {ABOUT_SPRINTS}</>}>
        <p>Draw anything, turn any part of it into a module, and dive in. Whatever needs doing becomes a task right where it is. Tasks add up to a plan, everyone talks about them in place, and the record keeps what happened.</p>
      </Card>
      <Card title="Lessons" note="Each takes a minute or two and covers one thing, in any order you like. You try it on a practice module that only you can see and that stays off your canvas. The steps use the keyboard, so a computer works best.">
        <ul className="lessons">
          {LESSONS.filter((l) => !l.gitlab || gitlab).map((l) => {
            const run = runs[l.id] && mod(runs[l.id].module) ? runs[l.id] : null
            return (
              <li key={l.id}>
                <Icon name={l.icon} size={24} />
                <div><b>{l.title}{learned.includes(l.id) && <span className="learned" data-tip="You have done this one"><Icon name="check" size={14} /></span>}</b><small>{l.about}</small></div>
                {run && <IconButton icon="undo" label={`Start “${l.title}” over`} size={16} onClick={does(() => again(l))} />}
                <Button aria-label={`${run ? 'Continue' : 'Try'}: ${l.title}`} onClick={does(() => begin(l))}>{run ? 'Continue' : 'Try it'}</Button>
              </li>
            )
          })}
        </ul>
      </Card>
      <Card title="Templates" note="Modules to start from. Each is added as a copy of your own, to change as you please. On any canvas they are also behind X.">
        <ul className="lessons">
          {TEMPLATES.map((t) => (
            <li key={t.id}><Icon name={t.icon} size={24} /><div><b>{t.title}</b><small>{t.about}</small></div><Button aria-label={`Add: ${t.title}`} onClick={does(() => addTemplate(t))}>Add</Button></li>
          ))}
        </ul>
      </Card>
    </>
  )
}
