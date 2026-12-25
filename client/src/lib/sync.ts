import { HocuspocusProvider, HocuspocusProviderWebsocket } from '@hocuspocus/provider'
import * as Y from 'yjs'
import type { Feed } from '../../../shared/model.ts'
import { commentsChanged, talk } from './comments.ts'
import { loadGit } from './git.ts'
import { loadPlans, loadTasks } from './tasks.ts'
import { loadTree, touchPreview, world } from './world.ts'

/** One socket carries every open module plus this person's feed. */
let socket: HocuspocusProviderWebsocket | null = null
let feed: HocuspocusProvider | null = null

let soon: ReturnType<typeof setTimeout> | undefined
export type FeedEvents = { notice: () => void; bye: () => void }

export function connect(events: FeedEvents) {
  if (socket) return
  socket = new HocuspocusProviderWebsocket({
    url: `${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/sync`,
    delay: 600,
    minDelay: 300, // must be below delay, or the library gives up silently
    maxDelay: 8000,
    onStatus: ({ status }) => world.set({ link: status }),
  })
  let first = true
  feed = openDoc(`feed:${world.get().me!.id}`, new Y.Doc(), {
    stateless(payload) {
      const m = JSON.parse(payload) as Feed
      if (m.t === 'tree') void loadTree().then(() => Promise.all([loadTasks(), loadPlans(), loadGit()])).catch(() => {})
      else if (m.t === 'touch') touchPreview(m.id)
      else if (m.t === 'comments') commentsChanged(m.id)
      else if (m.t === 'tasks') { void loadTasks(m.id); clearTimeout(soon); soon = setTimeout(() => { void loadPlans(); void loadGit() }, 150) }
      else if (m.t === 'notice') events.notice()
      else events.bye()
    },
    synced() {
      // Catch up on whatever happened while the connection was down.
      void loadTasks()
      void loadPlans()
      void loadGit()
      if (!first) { void loadTree().catch(() => {}); commentsChanged(talk.get().at); events.notice() }
      first = false
    },
  })
}

export function openDoc(name: string, document: Y.Doc, on: { synced?: () => void; closed?: () => void; denied?: () => void; stateless?: (p: string) => void }) {
  const p = new HocuspocusProvider({
    websocketProvider: socket!,
    name,
    document,
    onSynced: ({ state }) => { if (state) on.synced?.() },
    onStateless: ({ payload }) => on.stateless?.(payload),
    onAuthenticationFailed: () => on.denied?.(),
  })
  // Fires when the server closes this one document, e.g. because access changed.
  p.on('close', () => { if (world.get().link === 'connected') on.closed?.() })
  p.attach()
  return p
}

export function disconnect() {
  feed?.destroy()
  socket?.destroy()
  feed = socket = null
}
