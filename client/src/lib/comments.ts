import type { Obj, Thread } from '../../../shared/model.ts'
import { api } from './api.ts'
import { oops, say } from './notes.ts'
import { Store } from './store.ts'
import { look, savePrefs } from './look.ts'
import { mod, world } from './world.ts'

/** What a conversation is about: an object on the canvas, or a whole module. */
export type Topic = { module: string; object: string | null }

/** Conversations on the open canvas. */
export const talk = new Store({
  /** The canvas they were loaded for. */
  at: '',
  threads: [] as Thread[],
  /** The one being read, or the start of a new one. */
  open: null as null | { thread: string } | { about: Topic },
  /** A conversation to open as soon as it has loaded, from a link. */
  want: null as string | null,
})
/** Half-written comments, kept while they are out of sight. */
export const drafts = new Map<string, string>()

const isHome = (id: string) => id === world.get().me?.home
export const canComment = (module: string) => isHome(module) || (mod(module)?.rank ?? 0) >= 2

/** A module's card stands for the module itself, so its comments are there wherever the card is. */
export const topicOf = (o: Obj, at: string): Topic => (o.module ? { module: o.module, object: null } : { module: at, object: o.id })
/** The object on this canvas that a conversation hangs on. Null when it is about the open module as a whole. */
export const anchorOf = (t: Topic, at: string) => t.object ?? (t.module === at ? null : `p:${t.module}`)
export const sameTopic = (a: Topic, b: Topic) => a.module === b.module && a.object === b.object

/** Counts up whenever somebody said something, for lists that hold more than the open canvas. */
export const heard = new Store({ n: 0 })

let turn = 0
export async function loadComments(at: string) {
  if (!at) return
  const mine = ++turn
  if (talk.get().at !== at) talk.set({ at, threads: [], open: null })
  const threads = await api.get<Thread[]>(`/modules/${at}/comments`).catch(() => null)
  if (mine !== turn || !threads) return
  talk.set((v) => ({ threads, open: v.open && 'thread' in v.open && !threads.some((t) => t.id === (v.open as { thread: string }).thread) ? null : v.open }))
}
/** Someone commented in a module: refresh if it shows on this canvas. */
export function commentsChanged(module: string) {
  heard.set((v) => ({ n: v.n + 1 }))
  const { at } = talk.get()
  if (module === at || (mod(module) && (mod(module)!.parentId ?? world.get().me?.home) === at)) void loadComments(at)
}

const run = async (what: Promise<unknown>) => {
  try { await what } catch (e) { oops(e); return false }
  await loadComments(talk.get().at)
  return true
}
export async function startThread(t: Topic, text: string) {
  try {
    const { id } = await api.post(`/modules/${t.module}/comments`, { text, object: t.object })
    await loadComments(talk.get().at)
    return id as string
  } catch (e) { oops(e); return null }
}
export const reply = (t: Thread, text: string) => run(api.post(`/modules/${t.module}/comments`, { text, thread: t.id }))
export const reword = (id: string, text: string) => run(api.patch(`/comments/${id}`, { text }))
export const erase = (id: string) => run(api.del(`/comments/${id}`))
/** Put conversations out of your own sight, or back. Others keep seeing them. */
export async function hide(ids: string[], hidden: boolean) {
  const { open } = talk.get()
  if (!(await run(api.put('/comments/hidden', { ids, hidden })))) return
  if (hidden && open && 'thread' in open && ids.includes(open.thread)) talk.set({ open: null })
  if (hidden) say('Hidden for you. It stays in the Comments list, under Hidden.', { action: { label: 'Undo', run: () => void hide(ids, false) } })
}
/** All bubbles on the canvas, on every canvas, until switched back. */
export function toggleBubbles() {
  const bubbles = !look.get().bubbles
  savePrefs({ bubbles })
  if (!bubbles) { talk.set({ open: null }); say('Comments are hidden for you.', { action: { label: 'Show', run: toggleBubbles } }) }
}
export async function resolve(t: Thread, resolved: boolean) {
  if (!(await run(api.patch(`/comments/${t.id}`, { resolved }))) || !resolved) return
  talk.set({ open: null })
  say('Resolved.', { action: { label: 'Undo', run: () => void resolve(t, false) } })
}
