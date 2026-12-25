import { useEffect, useRef, useState, type ReactNode } from 'react'
import { Icon, type IconName } from './icons.tsx'
import { Dialog } from './kit.tsx'

export type Hit = { key: string; icon: IconName; label: string; hint?: string; run: () => void }

/** A box to type in with a list under it. Arrow keys move, Enter picks. */
export function Finder<H extends Hit>({ title, placeholder, icon = 'search', value = '', hits: find, empty, close, over, children }: {
  title: string; placeholder: string; icon?: IconName; value?: string; hits: (q: string) => H[]; empty: string; close: () => void
  /** Told which one is about to be picked. */
  over?: (h: H | undefined) => void
  children?: ReactNode
}) {
  const [q, setQ] = useState(value)
  const [i, setI] = useState(0)
  const list = useRef<HTMLDivElement>(null)
  const hits = find(q)
  const at = Math.max(0, Math.min(i, hits.length - 1))
  const now = hits[at]
  useEffect(() => { over?.(now) }, [now?.key])
  useEffect(() => { list.current?.children[at]?.scrollIntoView({ block: 'nearest' }) }, [at])
  const run = (h: H) => { close(); h.run() }
  return (
    <Dialog title={title} close={close} className="quick">
      <label className="search"><Icon name={icon} size={18} />
        <input data-first value={q} placeholder={placeholder} aria-label={placeholder} onFocus={(e) => e.target.select()} onChange={(e) => { setQ(e.target.value); setI(0) }} onKeyDown={(e) => {
          if (e.key === 'ArrowDown') setI((at + 1) % Math.max(1, hits.length))
          else if (e.key === 'ArrowUp') setI((at - 1 + hits.length) % Math.max(1, hits.length))
          else if (e.key === 'Enter' && now) run(now)
          else return
          e.preventDefault()
        }} />
      </label>
      <div ref={list} className="hits" role="listbox">
        {hits.map((h, n) => (
          <button type="button" role="option" aria-selected={n === at} key={h.key} className={n === at ? 'on' : ''} onPointerMove={() => setI(n)} onClick={() => run(h)}>
            <Icon name={h.icon} size={17} /><span>{h.label}</span>{h.hint && <small>{h.hint}</small>}
          </button>
        ))}
        {!hits.length && <p className="hint">{empty}</p>}
      </div>
      {children}
    </Dialog>
  )
}
