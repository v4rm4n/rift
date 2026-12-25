import { useEffect, useState } from 'react'
import type { Out } from '../../../shared/model.ts'
import { askFor, copiable, copyHere, shutOutOf, whoIsOut } from '../lib/reach.ts'
import { useStore } from '../lib/store.ts'
import { world } from '../lib/world.ts'
import { Icon } from './icons.tsx'

/** Beside something one can't open: ask to be let in, or how that is going. */
export function AskFor({ what }: { what: string }) {
  const guest = useStore(world, (v) => !!v.me?.guest)
  const told = useStore(world, (v) => v.shares.asked.find((a) => a.ref === what))
  if (guest) return null
  if (told) return <small className="told">{told.declined ? 'Declined' : 'Asked'}</small>
  return <button type="button" className="ask-for" onClick={() => void askFor(what)}>Ask for access</button>
}

/** Who can't follow a link that is already there, with the way out. */
export function LeftOut({ at, href, near, swap }: { at: string; href: string; near: string; swap: (from: string, to: string) => void }) {
  const [out, setOut] = useState<Out | null>(null)
  useEffect(() => { let on = true; setOut(null); void shutOutOf(at, href).then((o) => { if (on) setOut(o) }); return () => { on = false } }, [at, href])
  if (!out) return null
  return (
    <span className="left-out">
      <Icon name="lock" size={14} /><span>{whoIsOut(out)} can’t open this</span>
      {copiable(href) && <button type="button" onClick={() => void copyHere(at, href, near, swap)}>Put a copy here</button>}
    </span>
  )
}
