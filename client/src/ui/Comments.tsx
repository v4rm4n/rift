import { AnimatePresence, m } from 'motion/react'
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { Obj, Thread } from '../../../shared/model.ts'
import type { Board } from '../engine/board.ts'
import type { Box } from '../engine/geom.ts'
import { anchorOf, canComment, drafts, erase, heard, hide, reply, resolve, reword, sameTopic, startThread, talk, toggleBubbles, type Topic } from '../lib/comments.ts'
import { api } from '../lib/api.ts'
import { look } from '../lib/look.ts'
import { breadth, space } from '../lib/session.ts'
import { useStore } from '../lib/store.ts'
import { mod, world } from '../lib/world.ts'
import { labelOf } from './GroupsPanel.tsx'
import { Icon } from './icons.tsx'
import { Avatar, Button, IconButton, Panel, Segments, spring } from './kit.tsx'

function ago(at: number) {
  const s = (Date.now() - at) / 1000
  if (s < 60) return 'just now'
  if (s < 3600) return `${Math.floor(s / 60)} min ago`
  if (s < 86_400) return `${Math.floor(s / 3600)} h ago`
  return new Date(at).toLocaleDateString(undefined, { day: 'numeric', month: 'short', ...(s > 300 * 86_400 ? { year: 'numeric' } : {}) })
}
const keyOf = (o: { thread: string } | { about: Topic }) => ('thread' in o ? o.thread : `${o.about.module}/${o.about.object}`)

/** A box to write in that grows with the text. Enter sends, Shift Enter starts a new line. */
export function Write({ id, label, send, focus, value = '', cancel }: { id: string; label: string; send: (text: string) => Promise<unknown>; focus?: boolean; value?: string; cancel?: () => void }) {
  const [text, setText] = useState(drafts.get(id) ?? value)
  const [busy, setBusy] = useState(false)
  const ref = useRef<HTMLTextAreaElement>(null)
  useLayoutEffect(() => { const el = ref.current!; el.style.height = 'auto'; el.style.height = `${Math.min(150, el.scrollHeight + 3)}px` }, [text])
  useEffect(() => { if (focus) ref.current?.focus({ preventScroll: true }) }, [focus])
  const set = (v: string) => { setText(v); if (v.trim() && v !== value) drafts.set(id, v); else drafts.delete(id) }
  const go = async () => {
    if (!text.trim() || busy) return
    setBusy(true)
    drafts.delete(id)
    if (await send(text.trim())) setText('')
    else drafts.set(id, text)
    setBusy(false)
  }
  return (
    <form className="write" onSubmit={(e) => { e.preventDefault(); void go() }}>
      <textarea ref={ref} rows={1} maxLength={4000} aria-label={label} placeholder={label} value={text} onChange={(e) => set(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); void go() }
          else if (e.key === 'Escape' && cancel) { e.preventDefault(); e.stopPropagation(); drafts.delete(id); cancel() }
        }} />
      <IconButton icon="send" label="Send" type="submit" disabled={!text.trim() || busy} />
    </form>
  )
}

/** One conversation, with everything that can be done to it. */
export function Talk({ thread, focus }: { thread: Thread; focus?: boolean }) {
  const me = useStore(world, (v) => v.me)!
  const [editing, setEditing] = useState<string | null>(null)
  const end = useRef<HTMLUListElement>(null)
  useEffect(() => { end.current?.scrollTo({ top: end.current.scrollHeight }) }, [thread.comments.length])
  const mine = canComment(thread.module)
  const upkeep = thread.module === me.home || (mod(thread.module)?.rank ?? 0) >= 3
  return (
    <>
      <ul className="said" ref={end}>
        {thread.comments.map((c, i) => {
          const own = c.by.id === me.id
          const alone = i > 0 || thread.comments.every((x) => x.by.id === me.id)
          return (
            <li key={c.id}>
              <Avatar name={c.by.name} color={c.by.color} guest={c.by.guest} size={26} />
              <div>
                <header>
                  <b>{c.by.name}</b><small>{ago(c.at)}{c.edited && ', edited'}</small>
                  {own && mine && editing !== c.id && <IconButton icon="pencil" label="Edit" size={14} onClick={() => setEditing(c.id)} />}
                  {(upkeep || (own && alone)) && <IconButton icon="trash" label={i ? 'Delete' : 'Delete the conversation'} size={14} onClick={() => void erase(c.id)} />}
                </header>
                {editing === c.id
                  ? <Write id={`edit ${c.id}`} label="Edit your comment" value={c.text} focus cancel={() => setEditing(null)} send={async (t) => { const ok = await reword(c.id, t); if (ok) setEditing(null); return ok }} />
                  : <p>{c.text}</p>}
              </div>
            </li>
          )
        })}
      </ul>
      {thread.resolved && <p className="hint">Resolved by {thread.resolved.by}, {ago(thread.resolved.at)}.</p>}
      {mine && <Write id={thread.id} label={thread.resolved ? 'Reply to reopen' : 'Reply'} focus={focus} send={(t) => reply(thread, t)} />}
    </>
  )
}
export const Settle = ({ thread }: { thread: Thread }) => canComment(thread.module) && (
  <Button kind="quiet" icon={thread.resolved ? 'undo' : 'check'} onClick={() => void resolve(thread, !thread.resolved)}>{thread.resolved ? 'Reopen' : 'Resolve'}</Button>
)

const Hide = ({ thread: { id, hidden } }: { thread: Thread }) => (
  <IconButton icon={hidden ? 'eye' : 'eyeOff'} label={hidden ? 'Show again' : 'Hide for me'} size={16} onClick={() => void hide([id], !hidden)} />
)

/** Conversations whose object is really there, with that object. */
function placed(board: Board, at: string, threads: Thread[]): { thread: Thread; on: Obj }[] {
  return threads.flatMap((thread) => {
    const id = anchorOf(thread, at)
    const on = id && board.scene.get(id)
    return on ? [{ thread, on }] : []
  })
}

/** Conversations from anywhere, kept up to date while they are on screen. Null until they are there. */
export function useThreads(path: string): Thread[] | null {
  const { n } = useStore(heard, (v) => v)
  const { threads: here } = useStore(talk, (v) => v)
  const [got, setGot] = useState<{ path: string; threads: Thread[] } | null>(null)
  useEffect(() => {
    let on = true
    void api.get<Thread[]>(path).then((threads) => { if (on) setGot({ path, threads }) }).catch(() => {})
    return () => { on = false }
  }, [path, n, here])
  return got?.path === path ? got.threads : null
}
/** What is being said about one thing, right where one is reading about it. */
export function TalkAbout({ topic, label }: { topic: Topic; label: string }) {
  const threads = useThreads(`/modules/${topic.module}/comments`)?.filter((t) => sameTopic(t, topic) && !t.resolved && !t.hidden)
  const can = canComment(topic.module)
  if (!threads || (!can && !threads.length)) return null
  return (
    <section className="about">
      <h3>{label}</h3>
      {threads.map((t) => <div className="whole" key={t.id}><Talk thread={t} /><Settle thread={t} /></div>)}
      {can && !threads.length && <Write key={`${topic.module}/${topic.object}`} id={`${topic.module}/${topic.object}`} label="Write a comment" send={(text) => startThread(topic, text)} />}
    </section>
  )
}

/** Put a card beside an object, on whichever side has room, and clear of the panels. */
export function putBeside(el: HTMLElement, box: Box, gap: number) {
  const [w, h] = [el.offsetWidth, el.offsetHeight]
  const wide = breadth() > 860
  const panel = wide && document.querySelector('.style, .side.right')
  const from = wide && document.querySelector('.side:not(.right)')
  const edge = panel ? panel.getBoundingClientRect().left : breadth()
  const start = from ? from.getBoundingClientRect().right : 0
  const right = box.x + box.w + gap
  const left = box.x - w - 14
  const beside = right + w < edge - 10 || left > start + 10
  const x = !beside ? Math.min(box.x, edge - w - 10) : right + w < edge - 10 ? right : left
  const y = beside ? box.y - 24 : box.y + box.h + 12
  el.style.left = `${Math.round(Math.max(start + 10, x))}px`
  el.style.top = `${Math.round(Math.max(66, Math.min(y, innerHeight - h - 74)))}px`
}

/** Bubbles pinned to commented objects, and the conversation that is open. They follow the drawing frame by frame. */
export function Pins({ board }: { board: Board }) {
  const { threads, open, at } = useStore(talk, (v) => v)
  useStore(board.ui, (v) => v.tick)
  const bubbles = useStore(look, (v) => v.bubbles)
  const layer = useRef<HTMLDivElement>(null)
  const card = useRef<HTMLDivElement>(null)

  const thread = open && 'thread' in open ? threads.find((t) => t.id === open.thread) : undefined
  const topic: Topic | undefined = thread ?? (open && 'about' in open ? open.about : undefined)
  const anchor = topic && anchorOf(topic, at)
  const pins = at === board.scene.id ? placed(board, at, threads).filter(({ thread: t }) => (bubbles && !t.resolved && !t.hidden) || t === thread) : []

  // Runs after every frame the canvas draws, so nothing happens while nothing moves.
  const place = () => {
    const el = layer.current
    if (!el) return
    el.style.visibility = board.diving ? 'hidden' : 'visible'
    if (board.diving) return
    const nth = new Map<string, number>()
    for (const pin of el.querySelectorAll<HTMLElement>('[data-on]')) {
      const id = pin.dataset.on!
      const n = nth.get(id) ?? 0
      nth.set(id, n + 1)
      const b = board.screenBox(id)
      const shown = b && b.x + b.w > -40 && b.y > -40 && b.x < breadth() + 40 && b.y < innerHeight + 40
      pin.style.display = shown ? '' : 'none'
      if (!shown) continue
      pin.style.opacity = board.scene.presence(board.scene.get(id) ?? board.scene.drawn(id)!) < 0.5 ? '.3' : ''
      pin.style.translate = `${Math.round(b.x + b.w - 10 + n * 20)}px ${Math.round(b.y - 24)}px`
    }
    const box = anchor && board.screenBox(anchor)
    if (!card.current || !box) return
    putBeside(card.current, box, 10 + 20 * Math.max(1, nth.get(anchor) ?? 1))
  }
  useLayoutEffect(() => { board.frames.add(place); place(); return () => { board.frames.delete(place) } })
  // The card grows while one works in it, and has to stay clear of the toolbar.
  const now = useRef(place)
  now.current = place
  const shown = thread?.id ?? !!topic
  useEffect(() => {
    if (!card.current) return
    const grows = new ResizeObserver(() => now.current())
    grows.observe(card.current)
    return () => grows.disconnect()
  }, [shown])

  const close = () => talk.set({ open: null })
  useEffect(() => {
    if (!anchor) return
    const out = (e: PointerEvent) => { const t = e.target as Element; if (!card.current?.contains(t) && !t.closest('.pin, .cardbar, .toasts, .menu, .talks')) close() }
    const key = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || (e.target as Element).closest?.('.said, [role=dialog], [role=menu]')) return
      e.preventDefault()
      e.stopPropagation() // Escape would also leave the module
      close()
    }
    addEventListener('pointerdown', out, true)
    addEventListener('keydown', key, true)
    return () => { removeEventListener('pointerdown', out, true); removeEventListener('keydown', key, true) }
  }, [anchor])
  // The page itself must not zoom when the wheel turns over a bubble.
  useEffect(() => {
    const el = layer.current!
    const wheel = (e: WheelEvent) => { if ((e.target as Element).closest('.pin')) board.wheel(e) }
    el.addEventListener('wheel', wheel, { passive: false })
    return () => el.removeEventListener('wheel', wheel)
  }, [board])

  const on = anchor ? board.scene.get(anchor) : undefined
  return (
    <div ref={layer}>
      <div className="pins">{pins.map(({ thread: t, on: o }) => {
        const { by } = t.comments[0]
        return (
          <button type="button" key={t.id} data-on={o.id} className={`pin ${t === thread ? 'on' : ''}`} style={{ background: by.color }}
            aria-label={`Comment on ${labelOf(o)} by ${by.name}`} data-tip={`${by.name}: ${t.comments[0].text.replace(/\s+/g, ' ').slice(0, 60)}`}
            onClick={() => talk.set({ open: t === thread ? null : { thread: t.id } })}>
            {t.comments.length > 1 ? t.comments.length : by.name[0].toUpperCase()}
          </button>
        )
      })}</div>
      <div className="pins cards"><AnimatePresence>
        {open && topic && on && (
          <m.div key="talk" ref={card} className="panel talk" role="group" aria-label="Conversation" initial={{ opacity: 0, scale: 0.96 }} animate={{ opacity: 1, scale: 1 }} exit={{ opacity: 0, transition: { duration: 0.08 } }} transition={spring}>
            <header><b>{labelOf(on)}</b>{thread && <><Settle thread={thread} /><Hide thread={thread} /></>}<IconButton icon="close" label="Close" size={15} onClick={close} /></header>
            {thread
              ? <Talk key={thread.id} thread={thread} focus />
              : <Write key={keyOf(open)} id={keyOf(open)} label="Write a comment" focus send={async (t) => { const id = await startThread(topic, t); const now = talk.get().open; if (id && now && 'about' in now) talk.set({ open: { thread: id } }); return id }} />}
          </m.div>
        )}
      </AnimatePresence></div>
    </div>
  )
}

/** Every conversation on this canvas in one list. */
export function CommentsPanel({ board, close }: { board: Board; close: () => void }) {
  const { threads, open } = useStore(talk, (v) => v)
  const { at, home } = useStore(space, (v) => v)
  useStore(board.ui, (v) => v.tick)
  const [done, setDone] = useState<'open' | 'done' | 'hidden'>('open')
  const bubbles = useStore(look, (v) => v.bubbles)
  const about: Topic = { module: at, object: null }
  const all = [
    ...threads.filter((t) => sameTopic(t, about)).map((thread) => ({ thread, on: null as Obj | null })),
    ...placed(board, at, threads),
  ]
  const kind = (t: Thread) => (t.hidden ? 'hidden' : t.resolved ? 'done' : 'open')
  const rows = all.filter(({ thread }) => kind(thread) === done).sort((a, b) => b.thread.comments.at(-1)!.at - a.thread.comments.at(-1)!.at)
  const now = open && 'thread' in open ? open.thread : null
  // Follow a link to a resolved conversation.
  const linked = threads.find((t) => t.id === now)
  useEffect(() => { if (linked) setDone(kind(linked)) }, [linked?.id])
  return (
    <Panel className="side right talks" from="right" label="Comments">
      <header><h2>Comments</h2><IconButton icon={bubbles ? 'eye' : 'eyeOff'} label={bubbles ? 'Hide all on the canvas' : 'Show them on the canvas'} keys="Shift C" on={!bubbles} size={17} onClick={toggleBubbles} /><IconButton icon="close" label="Close" size={16} onClick={close} /></header>
      <Segments label="Which comments" value={done} onChange={setDone} options={[{ value: 'open', label: 'Open' }, { value: 'done', label: 'Resolved' }, { value: 'hidden', label: 'Hidden' }]} />
      {!bubbles && <p className="hint">Comments are off your canvas. You can still read them here.</p>}
      {done === 'hidden' && rows.length > 1 && <Button kind="quiet" icon="eye" onClick={() => void hide(rows.map((r) => r.thread.id), false)}>Show all {rows.length} again</Button>}
      {!rows.length && <p className="hint">{done === 'done' ? 'Nothing has been resolved yet.' : done === 'hidden' ? 'You haven’t hidden any. Hiding one keeps it off your canvas, and you stop hearing about it. Others still see it.' : 'Select anything on the canvas and press C to comment on it.'}</p>}
      <ul className="list">
        {rows.map(({ thread: t, on }) => {
          const first = t.comments[0]
          const wide = !on && now === t.id
          return (
            <li key={t.id} className={now === t.id ? 'on' : ''}>
              <Hide thread={t} />
              <button type="button" className="gist" aria-expanded={on ? undefined : wide} onClick={() => {
                if (!on) return talk.set({ open: wide ? null : { thread: t.id } })
                talk.set({ open: { thread: t.id } })
                board.reveal(on.id)
              }}>
                <Avatar name={first.by.name} color={first.by.color} guest={first.by.guest} size={26} />
                <span><small>{on ? labelOf(on) : 'This module'} · {ago(t.comments.at(-1)!.at)}</small>{!wide && <span className="words">{first.text}</span>}</span>
                {t.comments.length > 1 && <span className="badge"><Icon name="comment" size={13} />{t.comments.length}</span>}
              </button>
              {wide && <div className="whole"><Talk thread={t} /><div className="row tight"><Settle thread={t} /></div></div>}
            </li>
          )
        })}
      </ul>
      {!home && done === 'open' && canComment(at) && <Write id={`${at}/new`} label="Comment on this whole module" send={(t) => startThread(about, t)} />}
    </Panel>
  )
}

/** Opens the list and says how many conversations are waiting. */
export function CommentsButton({ board, on, onClick }: { board: Board; on: boolean; onClick: () => void }) {
  const { threads, at } = useStore(talk, (v) => v)
  useStore(board.ui, (v) => v.tick)
  const bubbles = useStore(look, (v) => v.bubbles)
  const n = threads.filter((t) => !t.resolved && !t.hidden && (!anchorOf(t, at) || board.scene.get(anchorOf(t, at)!))).length
  return <span className="count"><IconButton icon="comment" label={!bubbles ? 'Comments, hidden' : n ? `Comments, ${n} open` : 'Comments'} on={on} onClick={onClick} />{n > 0 && bubbles && <i aria-hidden>{n > 99 ? '99+' : n}</i>}</span>
}
