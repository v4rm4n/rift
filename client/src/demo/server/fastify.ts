import { Readable } from './node.ts'

/** As much of Fastify as Rift's routes use, answering calls instead of connections. */
type Fn = (...a: any[]) => any
type Route = { method: string; url: string; at: RegExp; names: string[]; run: Fn; before: Fn[] }
export type Call = { method: string; url: string; headers: Record<string, string>; body: Uint8Array | null }
export type Reply = { status: number; headers: Record<string, string>; body: Uint8Array | null }

const written = new TextEncoder()
const read = new TextDecoder()

class Answer {
  status = 200
  head: Record<string, string> = {}
  sent: { body: unknown } | null = null
  began = performance.now()
  get statusCode() { return this.status }
  get elapsedTime() { return performance.now() - this.began }
  code(n: number) { this.status = n; return this }
  header(k: string, v: unknown) { this.head[k.toLowerCase()] = String(v); return this }
  headers(all: Record<string, unknown>) { for (const [k, v] of Object.entries(all)) this.header(k, v); return this }
  send(body?: unknown) { this.sent = { body }; return this }
}

async function bytesOf(body: unknown, a: Answer): Promise<Uint8Array | null> {
  if (body === undefined) return null
  if (body instanceof Uint8Array) return body
  if (body instanceof Readable) {
    const parts: BlobPart[] = []
    for await (const p of body) parts.push(p as BlobPart)
    return new Uint8Array(await new Blob(parts).arrayBuffer())
  }
  if (typeof body === 'string') return written.encode(body)
  a.head['content-type'] ??= 'application/json; charset=utf-8'
  return written.encode(JSON.stringify(body))
}

type Shared = { routes: Route[]; parsers: { type: RegExp; whole: boolean; run: Fn }[]; failed: Fn; first: Fn[]; after: Fn[] }

class App {
  #all: Shared
  #before: Fn[]
  /** Live connections are made in `host.ts`. */
  server = { on() {} }
  constructor(all: Shared, before: Fn[] = []) { this.#all = all; this.#before = before }

  async register(plugin: Fn) { await plugin(new App(this.#all, [...this.#before])) }
  addHook(when: string, run: Fn) {
    if (when === 'preHandler') this.#before.push(run)
    if (when === 'onRequest') this.#all.first.push(run)
    if (when === 'onResponse') this.#all.after.push(run)
  }
  decorateRequest() {}
  setNotFoundHandler() {}
  setErrorHandler(run: Fn) { this.#all.failed = run }
  addContentTypeParser(type: RegExp | string, a: any, b?: Fn) {
    if (type instanceof RegExp) this.#all.parsers.push({ type, whole: !!b, run: b ?? a })
  }

  #route(method: string, url: string, a: any, b?: Fn) {
    const names: string[] = []
    const at = new RegExp(`^${url.replace(/\*/g, '.*').replace(/:(\w+)/g, (_, n) => { names.push(n); return '([^/]+)' })}$`)
    this.#all.routes.push({ method, url, at, names, run: b ?? a, before: this.#before })
  }
  get(url: string, a: any, b?: Fn) { this.#route('GET', url, a, b) }
  post(url: string, a: any, b?: Fn) { this.#route('POST', url, a, b) }
  put(url: string, a: any, b?: Fn) { this.#route('PUT', url, a, b) }
  patch(url: string, a: any, b?: Fn) { this.#route('PATCH', url, a, b) }
  delete(url: string, a: any, b?: Fn) { this.#route('DELETE', url, a, b) }
  all(url: string, a: any, b?: Fn) { this.#route('*', url, a, b) }

  #body(c: Call) {
    if (!c.body) return undefined
    const type = c.headers['content-type'] ?? ''
    const p = this.#all.parsers.find((x) => x.type.test(type))
    if (!p) return JSON.parse(read.decode(c.body))
    const given = p.whole ? globalThis.Buffer.from(c.body) : Readable.from([globalThis.Buffer.from(c.body)])
    let out: unknown
    p.run(null, given, (_: unknown, v: unknown) => { out = v })
    return out
  }

  async answer(c: Call): Promise<Reply> {
    const url = new URL(c.url, 'http://rift')
    const a = new Answer()
    // Asking only for the headers is asking for all of it here, without sending it.
    const method = c.method === 'HEAD' ? 'GET' : c.method
    // A route written out in full comes before one with a gap for anything.
    const fits = this.#all.routes.filter((r) => (r.method === method || r.method === '*') && r.at.test(url.pathname)).sort((x, y) => x.names.length - y.names.length)
    const r = fits[0]
    const req: any = {
      method: c.method, url: c.url, headers: c.headers, ip: '127.0.0.1', protocol: 'http', routeOptions: { url: r?.url },
      query: Object.fromEntries(url.searchParams), params: {},
    }
    try {
      if (!r) a.code(404).send({ error: 'Not found.' })
      else {
        r.at.exec(url.pathname)!.slice(1).forEach((v, i) => { req.params[r.names[i]] = decodeURIComponent(v) })
        req.body = this.#body(c)
        for (const h of [...this.#all.first, ...r.before]) await h(req, a)
        const out = await r.run(req, a)
        if (!a.sent) a.send(out)
      }
    } catch (e) { a.sent = null; this.#all.failed(e, req, a) }
    const body = await bytesOf(a.sent!.body, a)
    for (const h of this.#all.after) void h(req, a)
    if (body) a.head['content-length'] ??= String(body.length)
    return { status: a.status, headers: a.head, body: c.method === 'HEAD' ? null : body }
  }
}

export default () => new App({ routes: [], parsers: [], failed: (e) => { throw e }, first: [], after: [] })
