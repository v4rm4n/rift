import { Buffer } from 'buffer/index.js'

/**
 * Stands in for the parts of Node, and of a few packages, that the server imports.
 * What is missing here belongs to features that are off in the demo.
 */
const missing = (what: string) => (): never => { throw new Error(`${what} needs a server.`) }

// node:crypto. Only sign-in, guests, invites and GitLab hash or encrypt anything, and none of them runs here.
export const randomBytes = (n: number) => Buffer.from(crypto.getRandomValues(new Uint8Array(n)))
export const createHash = () => { const h = { update: () => h, digest: () => Buffer.alloc(32) }; return h }
export const createHmac = missing('Signing')
export const createCipheriv = missing('Encryption')
export const createDecipheriv = missing('Encryption')
export const timingSafeEqual = () => false
export default { randomUUID: () => crypto.randomUUID() }

// node:fs and node:fs/promises. The page's own files come from wherever the demo is hosted.
export const existsSync = () => false
const files = import.meta.glob<string>('../../../../server/db/*.sql', { query: '?raw', import: 'default', eager: true })
const sql = new Map(Object.entries(files).map(([path, text]) => [path.split('/').at(-1)!, text]))
export const readdir = async () => [...sql.keys()]
export const readFile = async (at: URL) => sql.get(at.pathname.split('/').at(-1)!)!
export const statfs = async () => null

// node:url
export const fileURLToPath = (u: URL) => u.pathname
export const URLSearchParams = globalThis.URLSearchParams

// node:perf_hooks
export const monitorEventLoopDelay = () => ({ enable() {}, reset() {}, mean: 0 })

// node:stream
export class Readable {
  from: AsyncIterable<Uint8Array> | Iterable<Uint8Array>
  constructor(from: AsyncIterable<Uint8Array> | Iterable<Uint8Array>) { this.from = from }
  static from(from: AsyncIterable<Uint8Array> | Iterable<Uint8Array>) { return new Readable(from) }
  async *[Symbol.asyncIterator]() { yield* this.from }
}

// node:http, nodemailer and ws. Connections are made in `host.ts`.
export const createServer = missing('Listening')
export const createTransport = missing('Email')
export class WebSocketServer {
  clients = new Set<unknown>()
  /** What `host.ts` hands over is the open socket itself. */
  handleUpgrade(_req: unknown, socket: { on(what: string, run: () => void): void }, _head: unknown, done: (socket: unknown) => void) {
    this.clients.add(socket)
    socket.on('close', () => this.clients.delete(socket))
    done(socket)
  }
}
