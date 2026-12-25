import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react'
import { Icon, type IconName } from './icons.tsx'
import { Avatar } from './kit.tsx'

export type Choice = { id: string; label: string; hint?: string; color?: string; icon?: IconName }
const fold = (s: string) => s.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase()
export const byName = <T,>(name: (t: T) => string) => (a: T, b: T) => name(a).localeCompare(name(b), undefined, { numeric: true, sensitivity: 'base' })
/** Every word typed has to be in the name or the hint. Names that start with it come first, the rest is alphabetical. */
export function sifted<C extends { label: string; hint?: string }>(all: C[], typed: string): C[] {
  const words = fold(typed).split(/\s+/).filter(Boolean)
  const list = [...all].sort(byName((c) => c.label))
  if (!words.length) return list
  const rank = (c: C) => { const l = fold(c.label); return l.startsWith(words[0]) ? 0 : words.every((w) => l.includes(w)) ? 1 : 2 }
  return list.filter((c) => { const t = fold(`${c.label} ${c.hint ?? ''}`); return words.every((w) => t.includes(w)) }).sort((a, b) => rank(a) - rank(b))
}

const MOST = 150
/**
 * Pick one of many. Nothing typed gives the whole list by alphabet, and typing narrows it down.
 * `fixed` choices, such as "Nobody", stay on top. The list floats above everything, so nothing cuts it off.
 */
export function Picker({ label, named, value, items, fixed = [], onPick, onOpen, placeholder = 'Type to find', empty = 'Nobody by that name.', className = '', first, open: always, close }: {
  label: string
  /** Shows the label above the field. */
  named?: boolean
  value: string; items: Choice[]; fixed?: Choice[]; onPick: (id: string) => void; onOpen?: () => void
  placeholder?: string; empty?: string; className?: string
  /** The field a dialog starts in. */
  first?: boolean
  /** Opens at once, and tells when it is done. */
  open?: boolean; close?: () => void
}) {
  const id = useId()
  const [open, setOpen] = useState(false)
  const [typed, setTyped] = useState('')
  const [at, setAt] = useState(0)
  const box = useRef<HTMLSpanElement>(null)
  const field = useRef<HTMLInputElement>(null)
  const pop = useRef<HTMLDivElement>(null)
  const now = [...fixed, ...items].find((c) => c.id === value)
  const hits = open ? [...(typed.trim() ? sifted(fixed, typed) : fixed), ...sifted(items, typed)] : []
  const shown = hits.slice(0, MOST)
  const i = Math.max(0, Math.min(at, shown.length - 1))

  const start = () => {
    if (open) return
    onOpen?.()
    setTyped('')
    setAt(Math.max(0, now ? [...fixed, ...sifted(items, '')].findIndex((c) => c.id === now.id) : 0))
    setOpen(true)
  }
  const stop = () => { setOpen(false); setTyped(''); close?.() }
  const take = (c: Choice) => { stop(); field.current?.blur(); if (c.id !== value) onPick(c.id) }

  useEffect(() => { if (always) field.current?.focus() }, [])
  useLayoutEffect(() => {
    if (!open) return
    const p = pop.current!
    const put = () => {
      const r = box.current!.getBoundingClientRect()
      const [below, above] = [innerHeight - r.bottom - 12, r.top - 12]
      const up = below < 200 && above > below
      const width = Math.min(Math.max(r.width, 230), innerWidth - 16)
      p.style.cssText = `width:${width}px;left:${Math.max(8, Math.min(r.left, innerWidth - width - 8))}px;max-height:${Math.min(300, up ? above : below)}px;${up ? `bottom:${innerHeight - r.top + 4}px` : `top:${r.bottom + 4}px`}`
    }
    p.showPopover?.()
    put()
    // A dialog may still be gliding into place.
    const again = setTimeout(put, 280)
    addEventListener('scroll', put, true)
    addEventListener('resize', put)
    return () => { clearTimeout(again); removeEventListener('scroll', put, true); removeEventListener('resize', put) }
  }, [open])
  useEffect(() => { pop.current?.querySelector('.on')?.scrollIntoView({ block: 'nearest' }) }, [i, open])

  const key = (e: React.KeyboardEvent) => {
    if (e.key === 'Escape') {
      if (!open) return
      // Only the list closes, not what it is in.
      e.nativeEvent.stopImmediatePropagation()
      e.stopPropagation()
      stop()
      if (!always) return
      field.current?.blur()
    } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      if (!open) start()
      else setAt((i + (e.key === 'ArrowDown' ? 1 : -1) + shown.length) % Math.max(1, shown.length))
    } else if (e.key === 'Enter' && open) { if (shown[i]) take(shown[i]) } else return
    e.preventDefault()
  }
  const input = (
    <span ref={box} className={`picker ${open ? 'open' : ''} ${className}`}>
      <input ref={field} role="combobox" aria-label={label} aria-expanded={open} aria-controls={id} aria-autocomplete="list" aria-activedescendant={open && shown[i] ? `${id}-${i}` : undefined} autoComplete="off" spellCheck={false}
        data-first={first || undefined} value={open ? typed : now?.label ?? ''} placeholder={open && now ? now.label : placeholder}
        onFocus={start} onClick={start} onBlur={() => { if (open) stop() }} onKeyDown={key} onChange={(e) => { if (!open) start(); setTyped(e.target.value); setAt(0) }} />
      <Icon name="down" size={11} />
      {open && (
        <div ref={pop} popover="manual" id={id} role="listbox" aria-label={label} className="panel choices" onPointerDown={(e) => e.preventDefault()} onMouseDown={(e) => e.preventDefault()}>
          {shown.map((c, n) => (
            <div role="option" id={`${id}-${n}`} aria-selected={c.id === value} key={c.id} className={`${n === i ? 'on' : ''} ${n === fixed.length && !typed && n ? 'apart' : ''}`} onPointerMove={() => { if (n !== i) setAt(n) }} onClick={() => take(c)}>
              {c.color ? <Avatar name={c.label} color={c.color} size={20} /> : c.icon && <Icon name={c.icon} size={15} />}
              <span>{c.label}</span>{c.hint && <small>{c.hint}</small>}
            </div>
          ))}
          {hits.length > MOST && <p className="hint">and {hits.length - MOST} more. Type to narrow it down.</p>}
          {!hits.length && <p className="hint">{empty}</p>}
        </div>
      )}
    </span>
  )
  return named ? <div className={`field ${className}`}><span aria-hidden>{label}</span>{input}</div> : input
}
