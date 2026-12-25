import { breadth } from '../lib/session.ts'
import { AnimatePresence, m } from 'motion/react'
import { useEffect, useLayoutEffect, useRef } from 'react'
import type { Obj, Task } from '../../../shared/model.ts'
import type { Board } from '../engine/board.ts'
import { gridOf, placed } from '../engine/table.ts'
import { talk } from '../lib/comments.ts'
import { git, ownProjects } from '../lib/git.ts'
import { useStore } from '../lib/store.ts'
import { toggleLink } from '../lib/plans.ts'
import { called, chosenAt, inPlan, plan, planOf, share, stepsOf, sumOf, task, tiesOf, wholeModule } from '../lib/tasks.ts'
import { world } from '../lib/world.ts'
import { putBeside } from './Comments.tsx'
import { GitChip, ProjectChip } from './Git.tsx'
import { Avatar, spring } from './kit.tsx'
import { Due, Ring } from './PlanBits.tsx'
import { TaskCard } from './TaskCard.tsx'

type Mark = { key: string; t?: Task; sum?: { done: number; all: number } }
/** One thing can be a task in several plans, side by side. */
type Pin = { key: string; on: Obj; row: string | null; marks: Mark[]; /** A module that is connected to GitLab. */ connected?: string }
/** What of the plan shows on this canvas: things that are tasks, and modules with work in them. */
function pinned(board: Board, tasks: Task[]): Pin[] {
  const at = board.scene.id
  const which = chosenAt(at)
  const out = new Map<string, Pin>()
  const cards = new Map<string, Task[]>()
  for (const t of tasks) {
    if (t.parent || !inPlan(t, which)) continue
    if (wholeModule(t)) cards.set(t.module, [...(cards.get(t.module) ?? []), t])
    else if (t.module === at && t.object) {
      const on = board.scene.get(t.object)
      if (!on) continue
      const key = `${on.id} ${t.row ?? ''}`
      if (!out.has(key)) out.set(key, { key, on, row: t.row, marks: [] })
      out.get(key)!.marks.push({ key: t.id, t })
    }
  }
  for (const on of board.scene.cards()) {
    const [own, sum] = [cards.get(on.module!) ?? [], sumOf(on.module!, which)]
    // With one task the mark says both how it stands and what is inside.
    if (own.length === 1 || (!own.length && sum)) out.set(on.id, { key: on.id, on, row: null, marks: [{ key: on.id, t: own[0], sum }] })
    else if (own.length) out.set(on.id, { key: on.id, on, row: null, marks: own.map((t) => ({ key: t.id, t })) })
    if (ownProjects(on.module!).length) out.set(on.id, { ...(out.get(on.id) ?? { key: on.id, on, row: null, marks: [] }), connected: on.module! })
  }
  return [...out.values()]
}

/** Marks under things that are in the plan, and the open card. They follow the drawing frame by frame. */
export default function TaskPins({ board }: { board: Board }) {
  const { tasks, open, full, linking } = useStore(plan, (v) => v)
  useStore(world, (v) => v.tree)
  useStore(git, (v) => v.projects)
  useStore(board.ui, (v) => v.tick)
  const said = useStore(talk, (v) => v.open)
  const layer = useRef<HTMLDivElement>(null)
  const card = useRef<HTMLDivElement>(null)
  const at = board.scene.id
  const pins = pinned(board, tasks)
  const t = full || linking ? undefined : task(open)
  const from = task(linking?.id)
  const tied = new Set(from ? tiesOf(from).map((w) => w.id) : [])
  const spot = t && (t.object ?? task(t.parent)?.object)
  const anchor = !t ? null : t.module === at ? spot ?? null : wholeModule(t) || (t.parent && !spot) ? board.scene.get(`p:${t.module}`)?.id ?? null : null
  const here = !!t && (t.module === at || !!anchor)

  const place = () => {
    const el = layer.current
    if (!el) return
    el.style.visibility = board.diving ? 'hidden' : 'visible'
    if (board.diving) return
    for (const pin of el.querySelectorAll<HTMLElement>('[data-on]')) {
      const o = board.scene.drawn(pin.dataset.on!) ?? board.scene.get(pin.dataset.on!)
      const b = o && board.screenBox(o.id)
      const shown = o && b && b.x + b.w > -40 && b.y > -40 && b.x < breadth() + 40 && b.y + b.h < innerHeight + 40 && Math.max(b.w, b.h) > 26
      pin.style.display = shown ? '' : 'none'
      if (!shown) continue
      pin.classList.toggle('bare', b.w < 90)
      pin.style.opacity = board.scene.presence(o) < 0.5 ? '.3' : ''
      let [x, y] = [b.x, b.y + b.h + 5]
      if (pin.dataset.row) {
        // An item of a checklist has its mark at the end of the line.
        const i = gridOf(o).rows.findIndex((r) => r.id === pin.dataset.row)
        const p = i < 0 ? null : placed(o, 'r', i)
        if (p) [x, y] = [b.x + b.w + 6, b.y + (p.pos + p.size / 2) * board.cam.z - 12]
      }
      pin.style.translate = `${Math.round(x)}px ${Math.round(y)}px`
    }
    const c = card.current
    if (!c) return
    const box = anchor && board.screenBox(anchor)
    if (box) putBeside(c, box, 14)
    else { c.style.left = `${Math.max(10, breadth() - c.offsetWidth - 12)}px`; c.style.top = '70px' }
  }
  useLayoutEffect(() => { board.frames.add(place); place(); return () => { board.frames.delete(place) } })
  // The card grows while one works in it, and has to stay clear of the toolbar.
  const now = useRef(place)
  now.current = place
  const shown = here && t?.id
  useEffect(() => {
    if (!card.current) return
    const grows = new ResizeObserver(() => now.current())
    grows.observe(card.current)
    return () => grows.disconnect()
  }, [shown])

  // One card at a time: a conversation puts this away, and the other way round.
  useEffect(() => { if (open && !full) talk.set({ open: null }) }, [open, full])
  useEffect(() => { if (said && !plan.get().full) plan.set({ open: null }) }, [said])
  const close = () => plan.set({ open: null })
  useEffect(() => {
    if (!here) return
    const out = (e: PointerEvent) => { const el = e.target as Element; if (!card.current?.contains(el) && !el.closest('.mark, .cardbar, .toasts, .menu, .veil, .plan')) close() }
    const key = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || (e.target as Element).closest?.('[role=dialog], [role=menu]')) return
      e.preventDefault()
      e.stopPropagation() // Escape would also leave the module
      const field = (e.target as Element).closest<HTMLElement>('.about textarea')
      if (field) field.blur()
      else close()
    }
    addEventListener('pointerdown', out, true)
    addEventListener('keydown', key, true)
    return () => { removeEventListener('pointerdown', out, true); removeEventListener('keydown', key, true) }
  }, [here])
  useEffect(() => {
    const el = layer.current!
    const wheel = (e: WheelEvent) => { if ((e.target as Element).closest('.mark')) board.wheel(e) }
    el.addEventListener('wheel', wheel, { passive: false })
    return () => el.removeEventListener('wheel', wheel)
  }, [board])

  return (
    <div ref={layer}>
      <div className="pins">{pins.map((pin) => <div key={pin.key} className="marks" data-on={pin.on.id} data-row={pin.row ?? undefined}>{pin.marks.map(({ key, t: x, sum }) => {
        const inside = sum && <span className="tally">{sum.done} of {sum.all}</span>
        const steps = x ? stepsOf(x) : []
        const at = x ? (sum && !steps.length && x.state !== 'done' ? sum.done / sum.all : share(x)) : sum!.done / sum!.all
        const body = <><Ring at={at} size={17} />{x?.who && <Avatar name={x.who.name} color={x.who.color} size={18} faint={x.lost} />}{x && <Due t={x} />}{x && <GitChip t={x} />}{steps.length > 0 && !sum && <span className="tally">{steps.filter((s) => s.state === 'done').length} of {steps.length}</span>}{inside}</>
        return x
          ? <button type="button" key={key} className={`mark ${x.state} ${from ? (x === from ? 'source' : tied.has(x.id) ? 'tied' : '') : x.id === open ? 'on' : ''}`} aria-pressed={from && x !== from ? tied.has(x.id) : undefined} aria-label={`Plan: ${called(x)}`} data-tip={planOf(x.plan)?.name} onClick={() => (from ? void toggleLink(x) : plan.set({ open: x.id === open ? null : x.id }))}>{body}</button>
          : <span key={key} className="mark only" data-tip={`${sum!.done} of ${sum!.all} done in here`}>{body}</span>
      })}{pin.connected && <span className="mark only project"><ProjectChip module={pin.connected} /></span>}</div>)}</div>
      <div className="pins cards"><AnimatePresence>
        {here && t && (
          <m.div key="task" ref={card} className="panel talk" role="group" aria-label={called(t)} initial={{ opacity: 0, scale: 0.96 }} animate={{ opacity: 1, scale: 1 }} exit={{ opacity: 0, transition: { duration: 0.08 } }} transition={spring}>
            <TaskCard t={t} close={close} />
          </m.div>
        )}
      </AnimatePresence></div>
    </div>
  )
}
