/**
 * Stands in for GitLab: the few parts of its REST API that Rift uses, over projects kept in memory,
 * and webhooks signed the way GitLab 19 does it. It follows docs.gitlab.com, but it isn't GitLab.
 */
import { createHmac, randomUUID } from 'node:crypto'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'

type User = { id: number; username: string; name: string }
type Commit = { id: string; message: string; committed_date: string }
type Request = {
  iid: number; title: string; source_branch: string; target_branch: string; state: string; draft: boolean; author: User; created_at: string; updated_at: string; merged_at: string | null
  sha: string; source_project_id: number; target_project_id: number; head_pipeline: Pipeline | null; reviewers: { user: User; state: string; created_at: string }[]; notes: string[]
}
type Pipeline = { id: number; status: string; ref: string; web_url: string }
type Hook = { id: number; url: string; signing_token: string; token: string }
let count = 1000
const sha = () => (count++).toString(16).padStart(40, '0')

export class Project {
  id: number
  path: string
  gl: GitLab
  branches = new Map<string, Commit[]>([['main', [{ id: sha(), message: 'Begin', committed_date: '2026-01-01T00:00:00Z' }]]])
  requests: Request[] = []
  pipelines: Pipeline[] = []
  hooks: Hook[] = []
  constructor(gl: GitLab, id: number, path: string) { this.gl = gl; this.id = id; this.path = path }
  get url() { return `${this.gl.url}/${this.path}` }

  push(branch: string, message: string, at = new Date()) {
    const on = this.branches.get(branch) ?? [...this.branches.get('main')!]
    const c = { id: sha(), message, committed_date: at.toISOString() }
    on.push(c)
    this.branches.set(branch, on)
    for (const r of this.requests) if (r.source_branch === branch && r.state === 'opened') { r.sha = c.id; this.touch(r) }
    return this.send({ object_kind: 'push', ref: `refs/heads/${branch}`, after: c.id, commits: [c], total_commits_count: 1 })
  }
  touch(r: Request, at = new Date()) { r.updated_at = at.toISOString() }
  say(r: Request) { return this.send({ object_kind: 'merge_request', object_attributes: { iid: r.iid, title: r.title, source_branch: r.source_branch }, changes: {} }) }
  open(branch: string, title: string, author: User, more: { reviewers?: User[]; draft?: boolean; fork?: boolean; at?: Date } = {}) {
    const now = (more.at ?? new Date()).toISOString()
    const r: Request = {
      iid: this.requests.length + 1, title, source_branch: branch, target_branch: 'main', state: 'opened', draft: !!more.draft, author, created_at: now, updated_at: new Date().toISOString(), merged_at: null,
      sha: this.branches.get(branch)?.at(-1)?.id ?? sha(), source_project_id: more.fork ? 999 : this.id, target_project_id: this.id, head_pipeline: null,
      reviewers: (more.reviewers ?? []).map((user) => ({ user, state: 'unreviewed', created_at: now })), notes: [],
    }
    this.requests.push(r)
    return Object.assign(r, { sent: this.say(r) })
  }
  review(r: Request, user: User, state: string) { r.reviewers = r.reviewers.map((x) => (x.user === user ? { ...x, state } : x)); this.touch(r); return this.say(r) }
  pipeline(branch: string, status: string) {
    const p = { id: count++, status, ref: branch, web_url: '' }
    p.web_url = `${this.url}/-/pipelines/${p.id}`
    this.pipelines.unshift(p)
    const r = this.requests.find((x) => x.source_branch === branch && x.state === 'opened')
    // The merge request itself doesn't count as changed.
    if (r) r.head_pipeline = p
    return this.send({ object_kind: 'pipeline', object_attributes: { id: p.id, ref: branch, status }, ...(r ? { merge_request: { iid: r.iid, source_branch: branch } } : {}) })
  }
  merge(r: Request, at = new Date()) {
    r.state = 'merged'; r.merged_at = at.toISOString(); this.touch(r)
    const main = this.branches.get('main')!
    main.push(...(this.branches.get(r.source_branch) ?? []).filter((c) => !main.includes(c)), { id: sha(), message: `Merge branch '${r.source_branch}' into 'main'`, committed_date: r.merged_at })
    this.branches.delete(r.source_branch)
    return this.say(r)
  }
  /** Deliver to every webhook. `how` spoils or repeats it. */
  async send(what: object, how: { sign?: 'plain' | 'wrong' | 'old' } = {}) {
    const raw = JSON.stringify(what)
    return Promise.all(this.hooks.map(async (h) => {
      const [id, at] = [randomUUID(), Math.floor(Date.now() / 1000) - (how.sign === 'old' ? 3600 : 0)]
      const key = Buffer.from(h.signing_token.replace(/^whsec_/, ''), 'base64')
      const signed = `v1,${createHmac('sha256', how.sign === 'wrong' ? 'nope' : key).update(`${id}.${at}.${raw}`).digest('base64')}`
      const head: Record<string, string> = this.gl.old || how.sign === 'plain' ? { 'x-gitlab-token': h.token } : { 'webhook-id': id, 'webhook-timestamp': String(at), 'webhook-signature': signed, 'x-gitlab-token': h.token }
      return this.gl.deliver(h.url, raw, { 'content-type': 'application/json', 'x-gitlab-event': 'Hook', ...head })
    }))
  }
}

export class GitLab {
  url = ''
  /** Before version 19 it can't sign. */
  old = false
  down = false
  /** Where to send whoever asks, as after a move. */
  away = ''
  tokens = new Map([['glpat-full', 'api'], ['glpat-read', 'read_api']])
  projects: Project[] = []
  /** Every address it was asked for with a token. */
  seen: string[] = []
  deliver: (url: string, raw: string, head: Record<string, string>) => Promise<number> = async (url, raw, head) => (await fetch(url, { method: 'POST', body: raw, headers: head })).status
  private server = createServer((q, s) => void this.answer(q, s))
  async start(port = 0) {
    await new Promise<void>((ok) => this.server.listen(port, '127.0.0.1', ok))
    this.url = `http://127.0.0.1:${(this.server.address() as { port: number }).port}`
    return this
  }
  stop() { this.server.closeAllConnections(); this.server.close() }
  add(path: string) { const p = new Project(this, 41 + this.projects.length, path); this.projects.push(p); return p }

  private async answer(q: IncomingMessage, s: ServerResponse) {
    let raw = ''
    for await (const d of q) raw += d
    const send = (code: number, what?: unknown) => { s.writeHead(code, { 'content-type': 'application/json' }); s.end(what === undefined ? undefined : JSON.stringify(what)) }
    const u = new URL(q.url!, 'http://x')
    const token = String(q.headers['private-token'] ?? '')
    if (token) this.seen.push(u.pathname)
    if (this.down) return send(503, {})
    if (this.away) { s.writeHead(301, { location: this.away }); return s.end() }
    const scope = this.tokens.get(token)
    if (!scope) return send(401, { message: '401 Unauthorized' })
    if (q.method !== 'GET' && scope !== 'api') return send(403, { error: 'insufficient_scope' })
    if (u.pathname === '/api/v4/personal_access_tokens/self') return send(200, { scopes: [scope], expires_at: '2027-06-30' })
    const [, id, rest = ''] = /^\/api\/v4\/projects\/([^/]+)(\/.*)?$/.exec(u.pathname) ?? []
    const p = this.projects.find((x) => String(x.id) === id || x.path === decodeURIComponent(id ?? ''))
    if (!p) return send(404, { message: '404 Project Not Found' })
    const page = (list: unknown[]) => { const [n, at] = [+(u.searchParams.get('per_page') ?? 20), +(u.searchParams.get('page') ?? 1)]; send(200, list.slice((at - 1) * n, at * n)) }
    const main = p.branches.get('main')!
    const branch = (name: string) => {
      const on = p.branches.get(name)!
      const tip = on.at(-1)!
      return { name, merged: tip !== main.at(-1) && main.includes(tip), default: name === 'main', web_url: `${p.url}/-/tree/${name}`, commit: { id: tip.id, committed_date: tip.committed_date } }
    }
    const shown = (r: Request) => ({ ...r, notes: undefined, sent: undefined, head_pipeline: r.head_pipeline, reviewers: r.reviewers.map((x) => x.user), web_url: `${p.url}/-/merge_requests/${r.iid}` })
    const after = (k: string) => Date.parse(u.searchParams.get(k) ?? '') || 0
    let m: RegExpExecArray | null
    if (!rest) return send(200, { id: p.id, name: p.path.split('/').at(-1), path_with_namespace: p.path, web_url: p.url, default_branch: 'main' })
    if (rest === '/repository/branches' && q.method === 'GET') return page([...p.branches.keys()].filter((b) => b.includes(u.searchParams.get('search') ?? '')).sort().map(branch))
    if (rest === '/repository/branches') {
      const b = JSON.parse(raw)
      if (p.branches.has(b.branch)) return send(400, { message: 'Branch already exists' })
      p.branches.set(b.branch, [...p.branches.get(b.ref)!])
      return send(201, branch(b.branch))
    }
    if ((m = /^\/repository\/branches\/(.+)$/.exec(rest))) return p.branches.has(decodeURIComponent(m[1])) ? send(200, branch(decodeURIComponent(m[1]))) : send(404, {})
    if (rest === '/repository/commits') return page([...p.branches.get(u.searchParams.get('ref_name')!) ?? []].reverse().filter((c) => Date.parse(c.committed_date) >= after('since')))
    if (rest === '/pipelines') return page(p.pipelines.filter((x) => x.ref === u.searchParams.get('ref')))
    if (rest === '/merge_requests') return page(p.requests.filter((r) => Date.parse(r.updated_at) >= after('updated_after')).map((r) => ({ ...shown(r), head_pipeline: undefined })))
    if (rest === '/hooks') { const h = { ...JSON.parse(raw), id: count++ }; p.hooks.push(h); return send(201, { id: h.id, url: h.url }) }
    if ((m = /^\/hooks\/(\d+)$/.exec(rest))) { p.hooks = p.hooks.filter((h) => h.id !== +m![1]); return send(204) }
    if ((m = /^\/merge_requests\/(\d+)(\/\w+)?$/.exec(rest))) {
      const r = p.requests.find((x) => x.iid === +m![1])
      if (!r) return send(404, {})
      if (m[2] === '/reviewers') return send(200, r.reviewers)
      if (m[2] === '/notes') { r.notes.push(JSON.parse(raw).body); return send(201, {}) }
      return send(200, shown(r))
    }
    send(404, {})
  }
}
export const user = (id: number, username: string, name: string): User => ({ id, username, name })
