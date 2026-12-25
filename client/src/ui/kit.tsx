import { AnimatePresence, m } from 'motion/react'
import { useEffect, useLayoutEffect, useRef, useState, type ButtonHTMLAttributes, type ReactNode } from 'react'
import { useStore } from '../lib/store.ts'
import { drop, notes } from '../lib/notes.ts'
import { Icon, type IconName } from './icons.tsx'

export const spring = { type: 'spring', stiffness: 520, damping: 38, mass: 0.7 } as const
type BtnProps = ButtonHTMLAttributes<HTMLButtonElement>

/** An icon button with a tooltip that also names its shortcut. */
export function IconButton({ icon, label, keys, on, size, className = '', ...rest }: BtnProps & { icon: IconName; label: string; keys?: string; on?: boolean; size?: number }) {
  return (
    <button type="button" className={`ib ${on ? 'on' : ''} ${className}`} aria-label={label} aria-pressed={on} data-tip={keys ? `${label}  ${keys}` : label} {...rest}>
      <Icon name={icon} size={size} />
    </button>
  )
}
export function Button({ kind = 'plain', icon, children, className = '', ...rest }: BtnProps & { kind?: 'plain' | 'main' | 'danger' | 'quiet'; icon?: IconName }) {
  return (
    <button type="button" className={`btn ${kind} ${className}`} {...rest}>
      {icon && <Icon name={icon} size={17} />}
      {children}
    </button>
  )
}

export function Panel({ children, className = '', from = 'left', label }: { children: ReactNode; className?: string; from?: 'left' | 'right' | 'bottom' | 'top'; label?: string }) {
  const off = { left: { x: -18 }, right: { x: 18 }, bottom: { y: 18 }, top: { y: -14 } }[from]
  return (
    <m.section className={`panel ${className}`} aria-label={label} initial={{ opacity: 0, ...off }} animate={{ opacity: 1, x: 0, y: 0 }} exit={{ opacity: 0, ...off, transition: { duration: 0.13 } }} transition={spring}>
      {children}
    </m.section>
  )
}

export function Switch({ on, onChange, label, disabled }: { on: boolean; onChange: (v: boolean) => void; label: string; disabled?: boolean }) {
  return <button type="button" role="switch" aria-checked={on} aria-label={label} disabled={disabled} className={`switch ${on ? 'on' : ''}`} onClick={() => onChange(!on)}><i /></button>
}

export function Segments<T extends string | number>({ value, options, onChange, label }: { value: T | null; options: { value: T; label: string; icon?: IconName; show?: ReactNode }[]; onChange: (v: T) => void; label: string }) {
  return (
    <div className="seg" role="group" aria-label={label}>
      {options.map((o) => (
        <button type="button" key={o.value} className={value === o.value ? 'on' : ''} aria-pressed={value === o.value} aria-label={o.label} data-tip={o.icon || o.show ? o.label : undefined} onClick={() => onChange(o.value)}>
          {o.icon ? <Icon name={o.icon} size={17} /> : o.show ?? o.label}
        </button>
      ))}
    </div>
  )
}

export function Avatar({ name, color, size = 28, guest, faint }: { name: string; color: string; size?: number; guest?: boolean; faint?: boolean }) {
  const letters = name.split(/\s+/).map((w) => w[0]).slice(0, 2).join('').toUpperCase()
  return <span className={`avatar ${guest ? 'guest' : ''} ${faint ? 'faint' : ''}`} style={{ background: color, width: size, height: size, fontSize: size * 0.42 }} data-tip={guest ? `${name}, guest` : name} role="img" aria-label={name}>{letters}</span>
}

export function Card({ title, note, children, action }: { title: string; note?: ReactNode; children?: ReactNode; action?: ReactNode }) {
  return <section className="card"><header><div><h2>{title}</h2>{note && <p>{note}</p>}</div>{action}</header>{children}</section>
}

/** In the demo, in place of something that only a full Rift can do. */
export const NeedsServer = ({ title, children }: { title: string; children: ReactNode }) => (
  <Card title={title} note={children} action={<span className="badge needs"><Icon name="globe" size={13} />Needs a server</span>} />
)

export type MenuItem = { label: string; icon?: IconName; keys?: string; danger?: boolean; run: () => void } | 'line' | null | false | '' | undefined
/** A pop-up list. Arrow keys move, Enter picks, Escape closes. */
export function Menu({ at, items, close }: { at: { x: number; y: number }; items: MenuItem[]; close: () => void }) {
  const ref = useRef<HTMLDivElement>(null)
  const [pos, setPos] = useState(at)
  useLayoutEffect(() => {
    const el = ref.current!
    setPos({ x: Math.max(8, Math.min(at.x, (el.closest('.space')?.clientWidth ?? innerWidth) - el.offsetWidth - 8)), y: Math.max(8, Math.min(at.y, innerHeight - el.offsetHeight - 8)) })
    el.querySelector('button')?.focus()
  }, [at.x, at.y])
  useEffect(() => {
    const away = (e: Event) => { if (!ref.current?.contains(e.target as Node)) close() }
    addEventListener('pointerdown', away, true)
    addEventListener('wheel', away, true)
    return () => { removeEventListener('pointerdown', away, true); removeEventListener('wheel', away, true) }
  }, [close])
  const key = (e: React.KeyboardEvent) => {
    const all = [...ref.current!.querySelectorAll('button')]
    const i = all.indexOf(document.activeElement as HTMLButtonElement)
    if (e.key === 'Escape') close()
    else if (e.key === 'ArrowDown') all[(i + 1) % all.length]?.focus()
    else if (e.key === 'ArrowUp') all[(i - 1 + all.length) % all.length]?.focus()
    else return
    e.preventDefault()
    e.stopPropagation()
  }
  return (
    <m.div ref={ref} role="menu" className="panel menu" style={{ left: pos.x, top: pos.y }} initial={{ opacity: 0, scale: 0.94 }} animate={{ opacity: 1, scale: 1 }} transition={spring} onKeyDown={key} onContextMenu={(e) => e.preventDefault()}>
      {items.map((it, i) => !it ? null : it === 'line' ? <hr key={i} /> : (
        <button type="button" role="menuitem" key={i} className={it.danger ? 'danger' : ''} onClick={() => { close(); it.run() }}>
          <span className="mi">{it.icon && <Icon name={it.icon} size={17} />}</span>{it.label}{it.keys && <kbd>{it.keys}</kbd>}
        </button>
      ))}
    </m.div>
  )
}

export function Dialog({ title, close, children, className = '' }: { title: string; close: () => void; children: ReactNode; className?: string }) {
  const ref = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const before = document.activeElement as HTMLElement | null
    const el = ref.current!
    ;(el.querySelector<HTMLElement>('[data-first]') ?? el).focus()
    // Leaving a field with Enter must not hand the keys to the canvas behind.
    const stay = () => queueMicrotask(() => { if (el.isConnected && document.activeElement === document.body) el.focus() })
    el.addEventListener('focusout', stay)
    return () => { el.removeEventListener('focusout', stay); before?.focus?.() }
  }, [])
  const key = (e: React.KeyboardEvent) => {
    if (e.key === 'Escape') { e.stopPropagation(); close(); return }
    if (e.key !== 'Tab') return
    const all = [...ref.current!.querySelectorAll<HTMLElement>('button:not(:disabled), input, select, textarea, a[href]')]
    const [first, last] = [all[0], all.at(-1)]
    if (e.shiftKey && (document.activeElement === first || document.activeElement === ref.current)) { e.preventDefault(); last?.focus() }
    else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first?.focus() }
  }
  return (
    <m.div className="veil" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} transition={{ duration: 0.14 }} onPointerDown={(e) => { if (e.target === e.currentTarget) close() }}>
      <m.div ref={ref} tabIndex={-1} role="dialog" aria-modal aria-label={title} className={`panel dialog ${className}`} initial={{ y: 16, scale: 0.97 }} animate={{ y: 0, scale: 1 }} exit={{ y: 10, scale: 0.98 }} transition={spring} onKeyDown={key}>
        <h2>{title}</h2>
        {children}
      </m.div>
    </m.div>
  )
}

/** For names: the first click picks all of it, so that typing replaces it. The next one puts the cursor somewhere. */
export function pickAll(e: React.MouseEvent<HTMLInputElement>) {
  const el = e.currentTarget
  if (el.readOnly || document.activeElement === el) return
  e.preventDefault()
  el.focus()
  el.select()
}

/** Toasts and yes/no questions, mounted once. */
export function Overlays() {
  const { toasts, jobs, ask } = useStore(notes, (v) => v)
  const [text, setText] = useState('')
  // Set before the question shows, so that what is suggested is there to be picked and typed over.
  const [was, setWas] = useState(ask)
  if (was !== ask) { setWas(ask); setText(ask?.input?.value ?? '') }
  return (
    <>
      <div className="toasts" role="status">
        <AnimatePresence>
          {jobs.map((j) => (
            <m.div key={j.id} layout className="panel toast job" initial={{ opacity: 0, y: 16 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0 }} transition={spring}>
              <span>{j.text}</span><small>{j.part < 1 ? `${Math.floor(j.part * 100)}%` : 'Saving'}</small>
              {j.stop && j.part < 1 && <IconButton icon="close" label="Stop" size={14} onClick={j.stop} />}
              <i style={{ scale: `${j.part} 1` }} />
            </m.div>
          ))}
          {toasts.map((t) => (
            <m.div key={t.id} layout className={`panel toast ${t.bad ? 'bad' : ''}`} initial={{ opacity: 0, y: 18, scale: 0.96 }} animate={{ opacity: 1, y: 0, scale: 1 }} exit={{ opacity: 0, scale: 0.95 }} transition={spring}>
              <span>{t.text}</span>
              {t.action && <Button kind="main" onClick={() => { drop(t.id); t.action!.run() }}>{t.action.label}</Button>}
              <IconButton icon="close" label="Dismiss" size={15} onClick={() => drop(t.id)} />
            </m.div>
          ))}
        </AnimatePresence>
      </div>
      <AnimatePresence>
        {ask && (
          <Dialog title={ask.title} close={() => ask.done(null)}>
            <form onSubmit={(e) => { e.preventDefault(); if (!ask.input || ask.input.optional || text.trim()) ask.done(text.trim()) }}>
              {ask.body && <p>{ask.body}</p>}
              {ask.input && <label className="field">{ask.input.label}<input data-first value={text} maxLength={200} onFocus={(e) => e.target.select()} onChange={(e) => setText(e.target.value)} /></label>}
              <div className="row end">
                <Button kind="quiet" onClick={() => ask.done(null)}>Cancel</Button>
                {ask.other && <Button kind="danger" onClick={() => ask.done('other')}>{ask.other}</Button>}
                <Button kind={ask.danger ? 'danger' : 'main'} type="submit" {...(ask.input ? {} : { 'data-first': true })}>{ask.yes}</Button>
              </div>
            </form>
          </Dialog>
        )}
      </AnimatePresence>
    </>
  )
}

/** Time in words that fit a list. */
export function ago(at: number): string {
  const s = (Date.now() - at) / 1000
  if (s < 60) return 'just now'
  if (s < 3600) return `${Math.floor(s / 60)} min ago`
  if (s < 86400) return `${Math.floor(s / 3600)} h ago`
  if (s < 86400 * 7) return `${Math.floor(s / 86400)} d ago`
  return new Date(at).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' })
}
