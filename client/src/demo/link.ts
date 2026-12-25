import type { Call, Reply } from './server/fastify.ts'
import type { ToHost, ToPage } from './wire.ts'

/** The page's side of the server in the worker. `fetch` and `WebSocket` lead there, so the app doesn't notice. */
let worker: Worker
let count = 0
const asked = new Map<number, (r: Reply) => void>()
const lines = new Map<number, Line>()
let saved: (() => void) | null = null
const tell = (m: ToHost) => worker.postMessage(m)
/** The browser may ask for a file before the server is up. */
let up = () => {}
const isUp = new Promise<void>((r) => { up = r })

export function startServer(): Promise<void> {
  worker = new Worker(new URL('./server/host.ts', import.meta.url), { type: 'module', name: 'Rift server' })
  return new Promise((ready, fail) => {
    worker.onerror = (e) => fail(new Error(e.message || 'The worker didn’t start.'))
    worker.onmessage = ({ data: m }: MessageEvent<ToPage>) => {
      if (m.t === 'ready') { up(); ready() }
      else if (m.t === 'failed') fail(new Error(m.why))
      else if (m.t === 'saved') saved?.()
      else if (m.t === 'answer') { asked.get(m.id)?.(m.reply); asked.delete(m.id) }
      else if (m.t === 'opened') lines.get(m.id)?.opened()
      else if (m.t === 'said') lines.get(m.id)?.dispatchEvent(new MessageEvent('message', { data: m.data }))
      else lines.get(m.id)?.closed(m.code, m.reason)
    }
  })
}
export const stopServer = () => worker.terminate()
/** Everything drawn so far is in this browser's storage once this is done. */
export const saveAll = () => new Promise<void>((done) => { saved = done; tell({ t: 'save' }) })

export async function ask(call: Call): Promise<Reply> {
  await isUp
  return new Promise((done) => {
    asked.set(++count, done)
    tell({ t: 'ask', id: count, call })
  })
}

class Line extends EventTarget {
  binaryType = 'arraybuffer'
  readyState = 0
  #id = ++count
  constructor() { super(); lines.set(this.#id, this); tell({ t: 'open', id: this.#id }) }
  opened() { this.readyState = 1; this.dispatchEvent(new Event('open')) }
  closed(code: number, reason: string) {
    if (this.readyState === 3) return
    this.readyState = 3
    lines.delete(this.#id)
    this.dispatchEvent(new CloseEvent('close', { code, reason }))
  }
  send(data: Uint8Array) { tell({ t: 'say', id: this.#id, data }) }
  close(code = 1000) { tell({ t: 'close', id: this.#id, code }) }
}

export function takeOver() {
  const { fetch, WebSocket } = window
  window.fetch = async (to, init) => {
    const url = new URL(to instanceof Request ? to.url : to, location.origin)
    if (url.origin !== location.origin || !url.pathname.startsWith('/api/')) return fetch(to, init)
    const r = new Request(to instanceof Request ? to : url, init)
    const body = init?.body ? new Uint8Array(await r.arrayBuffer()) : null
    const reply = await ask({ method: r.method, url: url.pathname + url.search, headers: Object.fromEntries(r.headers), body })
    return new Response(reply.body as BodyInit | null, { status: reply.status, headers: reply.headers })
  }
  window.WebSocket = new Proxy(WebSocket, {
    construct: (real, [url, ...more]) => (new URL(url).pathname === '/sync' ? new Line() : new real(url, ...more)),
  })
}

/** For what the browser fetches by itself, see `files.js`. */
export async function catchFiles() {
  const sw = navigator.serviceWorker
  if (!sw) return
  sw.addEventListener('message', (e: MessageEvent<Call>) => { void ask(e.data).then((r) => e.ports[0].postMessage(r)) })
  const at = await sw.register(`${import.meta.env.BASE_URL}files.js`)
  if (sw.controller) return
  // After a forced reload the page starts without it, although it is there.
  const caught = new Promise((r) => { sw.addEventListener('controllerchange', r, { once: true }) })
  at.active?.postMessage('')
  await Promise.race([caught, new Promise((r) => setTimeout(r, 3000))])
}
