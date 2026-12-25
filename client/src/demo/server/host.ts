import './globals.ts'
import type { ToHost, ToPage } from '../wire.ts'
import type { Call, Reply } from './fastify.ts'

/**
 * Rift's own server, running in a worker next to the page. The code in `/server` is used as it
 * is; `vite.demo.config.ts` swaps out what it needs from Node, the network and PostgreSQL.
 */
const tell = (m: ToPage, move: Transferable[] = []) => postMessage(m, { transfer: move })

/** One page is one connection. It looks to the server like a `ws` socket. */
class Socket {
  readyState = 1
  id: number
  #on: Record<string, ((...a: any[]) => void)[]> = {}
  constructor(id: number) { this.id = id }
  on(what: string, run: (...a: any[]) => void) { (this.#on[what] ??= []).push(run) }
  emit(what: string, ...a: unknown[]) { for (const run of this.#on[what] ?? []) run(...a) }
  send(data: Uint8Array) { if (this.readyState === 1) tell({ t: 'said', id: this.id, data: data.slice() }) }
  /** The connection can't go away without the page. */
  ping() { this.emit('pong') }
  end() { this.close(4401, 'Refused') }
  terminate() { this.close(1006, '') }
  close(code = 1000, reason = '') {
    if (this.readyState !== 1) return
    this.readyState = 3
    sockets.delete(this.id)
    tell({ t: 'closed', id: this.id, code, reason })
    this.emit('close', code, reason)
  }
}
const sockets = new Map<number, Socket>()

/** Two servers can't share one database, so a second tab waits until the first one has let go. */
async function start() {
  await new Promise<void>((mine) => void navigator.locks.request('rift-demo', () => { mine(); return new Promise(() => {}) }))
  const { build } = await import('../../../../server/app.ts')
  const { hub, upgrade } = await import('../../../../server/docs.ts')
  const { flushLog } = await import('../../../../server/metrics.ts')
  const { save } = await import('./pg.ts')
  const { refused } = await import('./refused.ts')
  // Saving costs little here, and a tab can be closed at any time.
  Object.assign(hub.configuration, { debounce: 250, maxDebounce: 1000 })
  const app = await build() as unknown as { answer(c: Call): Promise<Reply> }

  addEventListener('message', async ({ data: m }: MessageEvent<ToHost>) => {
    if (m.t === 'ask') {
      const no = refused(m.call.method, m.call.url.split('?')[0])
      const r = no ? { status: 403, headers: { 'content-type': 'application/json' }, body: new TextEncoder().encode(JSON.stringify({ error: no })) } : await app.answer(m.call)
      // What the database handed out can be a view of its own memory, so a copy goes to the page.
      const body = r.body ? r.body.slice() : null
      tell({ t: 'answer', id: m.id, reply: { ...r, body } }, body ? [body.buffer] : [])
    } else if (m.t === 'open') {
      const s = new Socket(m.id)
      sockets.set(m.id, s)
      await upgrade({ url: '/sync', headers: {} } as any, s as any, null as any)
      tell({ t: 'opened', id: m.id })
    } else if (m.t === 'say') sockets.get(m.id)?.emit('message', m.data)
    else if (m.t === 'close') sockets.get(m.id)?.close(m.code)
    else if (m.t === 'save') {
      hub.flushPendingStores()
      await new Promise((r) => setTimeout(r, 50))
      await flushLog()
      await save()
      tell({ t: 'saved' })
    }
  })
  tell({ t: 'ready' })
}
start().catch((e) => { console.error(e); tell({ t: 'failed', why: String(e?.message ?? e) }) })
