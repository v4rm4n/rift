import { AnimatePresence, m } from 'motion/react'
import { useEffect, useRef, useState } from 'react'
import type { Whereabouts } from '../../../shared/model.ts'
import type { Board } from '../engine/board.ts'
import { api } from '../lib/api.ts'
import { follow, space } from '../lib/session.ts'
import { useStore } from '../lib/store.ts'
import { mod, world } from '../lib/world.ts'
import { Icon } from './icons.tsx'
import { Avatar, spring } from './kit.tsx'

type Row = Whereabouts & { here: boolean }
const SHOWN = 3

/** Everyone around, as one small stack. It opens into a list that leads to each person's cursor. */
export function People({ board }: { board: Board }) {
  useStore(board.ui, (v) => v.tick)
  const me = useStore(world, (v) => v.me)!
  const at = useStore(space, (v) => v.at)
  const [open, setOpen] = useState(false)
  const [away, setAway] = useState<Whereabouts[]>([])
  const ref = useRef<HTMLSpanElement>(null)

  // People in this module are known live. Those elsewhere are looked up now and then.
  useEffect(() => {
    let off = false
    const look = () => { if (!document.hidden) void api.get<Whereabouts[]>('/here').then((l) => { if (!off) setAway(l) }).catch(() => {}) }
    const soon = setTimeout(look, 400)
    const again = setInterval(look, open ? 3000 : 20_000)
    return () => { off = true; clearTimeout(soon); clearInterval(again) }
  }, [open, at])
  useEffect(() => {
    if (!open) return
    const out = (e: PointerEvent) => { if (!ref.current?.contains(e.target as Node)) setOpen(false) }
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); setOpen(false) } }
    addEventListener('pointerdown', out, true)
    addEventListener('keydown', key, true)
    return () => { removeEventListener('pointerdown', out, true); removeEventListener('keydown', key, true) }
  }, [open])

  const rows = new Map<string, Row>()
  for (const p of board.scene.peers.values()) if (p.user.id !== me.id) rows.set(p.user.id, { ...p.user, module: at, here: true })
  for (const p of away) if (!rows.has(p.id) && p.module !== at) rows.set(p.id, { ...p, here: false })
  const all = [...rows.values()]
  const more = all.length - SHOWN

  return (
    <span className="faces" ref={ref}>
      <button type="button" className={`stack ${open ? 'on' : ''}`} disabled={!all.length} aria-expanded={open} aria-label={all.length ? `${all.length} ${all.length === 1 ? 'person' : 'people'} around` : 'Only you'} onClick={() => setOpen(!open)}>
        {all.slice(0, SHOWN).map((p) => <Avatar key={p.id} name={p.name} color={p.color} guest={p.guest} faint={!p.here} />)}
        {more > 0 && <span className="more">+{more}</span>}
        <Avatar name={me.guest ? `${me.name} (you)` : me.name} color={me.color} guest={me.guest} />
      </button>
      <AnimatePresence>
        {open && all.length > 0 && (
          <m.div className="panel around" role="group" aria-label="People around" initial={{ opacity: 0, y: -8, scale: 0.96 }} animate={{ opacity: 1, y: 0, scale: 1 }} exit={{ opacity: 0, y: -6, transition: { duration: 0.1 } }} transition={spring}>
            {all.map((p) => (
              <button type="button" key={p.id} onClick={() => { setOpen(false); void follow(p.id, p.module) }}>
                <Avatar name={p.name} color={p.color} guest={p.guest} faint={!p.here} />
                <span className="grow">{p.name}<small>{p.here ? 'here, go to their cursor' : `in ${mod(p.module)?.title ?? 'another module'}`}</small></span>
                <Icon name={p.here ? 'select' : 'right'} size={16} />
              </button>
            ))}
          </m.div>
        )}
      </AnimatePresence>
    </span>
  )
}
