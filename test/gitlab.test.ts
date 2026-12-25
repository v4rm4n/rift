/**
 * GitLab, against a stand-in for it (test/gitlab.ts), through the real HTTP API and a real database.
 * Uses TEST_DATABASE_URL like the other tests, in a schema of its own that is wiped first.
 */
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { after, before, test } from 'node:test'
import pg from 'pg'
import { branchName, keysIn } from '../shared/model.ts'
import { GitLab, user } from './gitlab.ts'

const base = process.env.TEST_DATABASE_URL ?? 'postgres://rift:rift@localhost:5432/rift_test'
const url = `${base}${base.includes('?') ? '&' : '?'}options=${encodeURIComponent('-c jit=off -c search_path=gitlab')}`
const db = new pg.Pool({ connectionString: url })
await db.query('DROP SCHEMA IF EXISTS gitlab CASCADE; CREATE SCHEMA gitlab')
const gl = await new GitLab().start()
Object.assign(process.env, {
  DATABASE_URL: url, RIFT_ADMIN_EMAIL: 'admin@test.dev', RIFT_ADMIN_PASSWORD: 'admin-password', RIFT_RATE_LIMIT: 'off',
  RIFT_URL: 'https://rift.test', RIFT_GITLAB_KEY: 'a key only this test has', RIFT_GITLAB_URL: `${gl.url}/`,
})
const app = await (await import('../server/app.ts')).build()
const { sync } = await import('../server/gitlab.ts')
after(async () => { await app.close(); gl.stop(); await db.end() })

/** What GitLab sends arrives at Rift, and the test can see how it was answered. */
let lost = false
gl.deliver = async (to, raw, headers) => {
  if (lost) return 0
  assert.ok(to.startsWith('https://rift.test/api/gitlab/'))
  return (await app.inject({ method: 'POST', url: new URL(to).pathname, headers, payload: raw })).statusCode
}

type Person = { id: string; cookie: string }
async function call(who: Person | null, method: any, path: string, payload?: any) {
  const r = await app.inject({ method, url: `/api${path}`, headers: who ? { cookie: who.cookie } : {}, ...(payload === undefined ? {} : { payload }) })
  return { status: r.statusCode, text: r.body, body: r.body && r.headers['content-type']?.toString().includes('json') ? r.json() : null, res: r }
}
const ok = async (...a: Parameters<typeof call>) => {
  const r = await call(...a)
  assert.equal(r.status, 200, `${a[1]} ${a[2]} → ${r.status} ${r.text}`)
  return r.body
}
const cookies = (res: any) => [res.headers['set-cookie']].flat().filter(Boolean).map((c: string) => c.split(';')[0]).join('; ')
async function signIn(email: string, password: string): Promise<Person> {
  const r = await call(null, 'POST', '/auth/sign-in/email', { email, password })
  assert.equal(r.status, 200, r.text)
  return { id: r.body.user.id, cookie: cookies(r.res) }
}
const eventually = async (fn: () => Promise<boolean>, what: string) => {
  for (let i = 0; i < 60; i++) { if (await fn()) return; await new Promise((r) => setTimeout(r, 100)) }
  assert.fail(what)
}

let [ann, bob, cat, dan] = [] as Person[]
const [ANN, BOB, CAT] = [user(1, 'ann.lee', 'Ann Lee'), user(2, 'bob', 'Bob Ray'), user(3, 'cat', 'Cat Moe')]
before(async () => {
  const admin = await signIn('admin@test.dev', 'admin-password')
  ;[ann, bob, cat, dan] = await Promise.all(['ann', 'bob', 'cat', 'dan'].map(async (name) => {
    const { password } = await ok(admin, 'POST', '/admin/users', { name, email: `${name}@test.dev` })
    const first = await signIn(`${name}@test.dev`, password)
    return { id: first.id, cookie: cookies((await call(first, 'POST', '/password', { password: `${name}-password` })).res) }
  }))
  await ok(ann, 'PUT', '/git/me', { username: '@Ann.Lee' })
  await ok(bob, 'PUT', '/git/me', { username: 'bob' })
})
const make = async (who: Person, title: string, parentId: string | null = null) => (await ok(who, 'POST', '/modules', { title, parentId, objects: ['Login page', 'Sign out', 'Cookies'].map((text, i) => ({ id: `n${i}`, type: 'note', x: i * 200, y: 0, w: 100, h: 100, text })) })).id as string
const share = async (by: Person, m: string, to: Person, rank: number) => { if ((await ok(by, 'PUT', `/modules/${m}/people/${to.id}`, { rank })).waiting) await ok(to, 'POST', `/shares/${m}/accept`, {}) }
const connect = (who: Person, m: string, project: string, more = {}) => call(who, 'POST', `/modules/${m}/git`, { project, token: 'glpat-full', agreed: true, ...more })
const links = async (who: Person, m: string) => (await ok(who, 'GET', '/integrations/gitlab')).links.filter((l: any) => l.module === m) as any[]
const notices = async (p: Person) => (await ok(p, 'GET', '/notices')).map((n: any) => n.text) as string[]
const seen = async (who: Person, id: string) => (await ok(who, 'GET', '/tasks')).find((t: any) => t.id === id)
const change = (who: Person, id: string, b: object) => ok(who, 'PATCH', `/tasks/${id}`, b)

let count = 0
/** A module by ann, where bob works too, connected to a project of its own, with a task for bob. */
async function set(more = {}) {
  const p = gl.add(`crew/app-${++count}`)
  const m = await make(ann, `App ${count}`)
  await share(ann, m, bob, 2)
  const r = await connect(ann, m, p.path, more)
  assert.equal(r.status, 200, r.text)
  const add = async (object: string, b: object = {}) => {
    const { id } = await ok(ann, 'POST', '/tasks', { module: m, object, ...b })
    return { id, n: (await seen(ann, id)).n as number }
  }
  const t = await add('n0', { who: bob.id })
  await Promise.all([ann, bob, cat].map(notices))
  return { p, m, link: r.body.id as string, add, t, state: async (id = t.id) => (await seen(ann, id)).state as string, git: async (id = t.id) => ((await seen(ann, id)).git ?? []) as any[] }
}

test('numbers are found where they are meant, and branch names are ones Git takes', () => {
  assert.deepEqual(keysIn('rift-12-login', 'Fix RIFT-7 and rift-12', 'drift-3 rift-1.2 rift-x', null), [12, 7])
  assert.equal(branchName(142, 'Login page'), 'rift-142-login-page')
  for (const odd of ['', '…', 'Ünï cödé ~^:?*[\\ ..', 'x'.repeat(400), 'ends.lock', '日本語']) assert.match(branchName(5, odd), /^rift-5(-[a-z0-9]+)*$/)
})

test('only an owner connects a project, after confirming who sees it, and the token stays inside', async () => {
  const p = gl.add('crew/secret')
  const m = await make(ann, 'Secret')
  await share(ann, m, bob, 3)
  assert.equal((await connect(bob, m, p.path)).status, 403)
  assert.equal((await connect(dan, m, p.path)).status, 404)
  assert.match((await connect(ann, m, p.path, { agreed: false })).body.error, /Confirm/)
  assert.match((await connect(ann, m, 'https://evil.example/crew/secret')).body.error, /isn’t on 127/)
  assert.match((await connect(ann, m, 'crew/../../admin?x')).body.error, /can’t find|Write the project/)
  assert.match((await connect(ann, m, p.path, { token: 'glpat-wrong' })).body.error, /access token/)
  assert.match((await connect(ann, m, 'crew/nothing')).body.error, /can’t find/)
  const r = await connect(ann, m, `${p.url}/-/merge_requests/3?x=1`)
  assert.deepEqual([r.status, r.body.path, r.body.live, r.body.until, r.body.problem], [200, 'crew/secret', true, '2027-06-30', null])
  for (const path of ['/integrations/gitlab', '/git', '/me', '/tasks']) assert.ok(!(await call(ann, 'GET', path)).text.includes('glpat'), path)
  assert.ok(!r.text.includes('glpat'))
  const kept = JSON.stringify((await db.query('SELECT * FROM git_link')).rows)
  const hook = p.hooks[0]
  for (const s of ['glpat', hook.signing_token.slice(6), hook.token]) assert.ok(!kept.includes(s), 'nothing secret is in the database as it is')
  assert.equal(Buffer.from(hook.signing_token.slice(6), 'base64').length, 32)
  // Again with another token: the same connection, and one webhook.
  assert.equal((await connect(ann, m, p.path)).body.id, r.body.id)
  assert.equal(p.hooks.length, 1)
  // Others see which project it is, and can't undo it. Whoever can't open the module sees nothing.
  assert.deepEqual([(await links(ann, m))[0].mine, (await links(bob, m))[0].mine, await links(dan, m)], [true, false, []])
  assert.equal((await call(bob, 'DELETE', `/git/${r.body.id}`)).status, 403)
  assert.equal((await call(dan, 'POST', `/git/${r.body.id}/check`)).status, 404)
  await ok(ann, 'DELETE', `/git/${r.body.id}`)
  assert.deepEqual([p.hooks.length, (await ok(ann, 'GET', '/git'))[m]], [0, undefined])
})

test('nested modules follow the nearest connection, and others know nothing of GitLab', async () => {
  const s = await set()
  const inner = await make(ann, 'Inner', s.m)
  const deep = await make(ann, 'Deep', inner)
  const other = await make(ann, 'Elsewhere')
  const own = gl.add('crew/inner')
  const names = async () => { const all = await ok(ann, 'GET', '/git'); return [s.m, inner, deep, other].map((m) => all[m]?.map((x: any) => x.name).join() ?? null) }
  const mine = s.p.path.split('/')[1]
  assert.deepEqual(await names(), [mine, mine, mine, null])
  const { id } = await ok(ann, 'POST', '/tasks', { module: deep, object: 'n0' })
  const { branch } = await ok(ann, 'POST', `/tasks/${id}/branch`, {})
  assert.ok(s.p.branches.has(branch))
  assert.equal((await seen(ann, id)).git.length, 1)
  assert.equal((await connect(ann, inner, own.path)).status, 200)
  assert.deepEqual(await names(), [mine, 'inner', 'inner', null])
  assert.deepEqual((await seen(ann, id)).git, [], 'what the project further out has doesn’t count there now')
  const { id: far } = await ok(ann, 'POST', '/tasks', { module: other, object: 'n0' })
  assert.deepEqual((await seen(ann, far)).git, [])
  assert.match((await call(ann, 'POST', `/tasks/${far}/branch`, {})).body.error, /No GitLab project/)
  // Its number in a project that isn't connected there does nothing.
  await s.p.push(`rift-${(await seen(ann, far)).n}-far`, 'Work')
  await sync(s.link)
  assert.deepEqual([(await seen(ann, far)).state, (await seen(ann, far)).git], ['todo', []])
  // Somebody only let into the nested module can't write to the project around it.
  await ok(ann, 'DELETE', `/git/${(await links(ann, inner))[0].id}`)
  await share(ann, inner, cat, 2)
  assert.equal((await call(cat, 'POST', `/tasks/${id}/branch`, {})).status, 403)
})

test('the first push starts a task and the merge finishes it, as GitLab and not as a person', async () => {
  const s = await set()
  const { branch } = await ok(bob, 'POST', `/tasks/${s.t.id}/branch`, {})
  assert.equal(branch, `rift-${s.t.n}-login-page`)
  await sync(s.link, { whole: true })
  assert.equal(await s.state(), 'todo', 'an empty branch isn’t work yet')
  assert.deepEqual(await s.p.push(branch, 'Start'), [200])
  await eventually(async () => (await s.state()) === 'doing', 'the push starts it')
  const r = s.p.open(branch, 'Login page', BOB, { reviewers: [ANN] })
  await r.sent
  await eventually(async () => (await s.git())[0]?.state === 'open', 'the merge request shows')
  const [w, ...rest] = await s.git()
  assert.deepEqual([w.iid, w.title, w.reviews[0].me, w.reviews[0].said, rest.length], [1, 'Login page', true, 'waiting', 0])
  assert.deepEqual(r.notes, [`Rift task: [rift-${s.t.n}](https://rift.test/t/${s.t.id})`])
  await s.p.merge(r)
  await eventually(async () => (await s.state()) === 'done', 'the merge finishes it')
  await sync(s.link, { whole: true })
  const { log } = await ok(bob, 'GET', `/tasks/${s.t.id}`)
  const by = log.filter((l: any) => ['state', 'pushed', 'merged', 'branch'].includes(l.what)).map((l: any) => [l.what, l.by, l.now]).sort()
  assert.deepEqual(by, [['branch', 'bob', branch], ['merged', 'GitLab', '!1'], ['pushed', 'GitLab', branch], ['state', 'GitLab', 'doing'], ['state', 'GitLab', 'done']])
  assert.equal(r.notes.length, 1)
})

test('what a person decided later stays, however late or often GitLab says something', async () => {
  const s = await set()
  const branch = `rift-${s.t.n}-x`
  lost = true
  await s.p.push(branch, 'Old work', new Date(Date.now() - 60_000))
  await change(bob, s.t.id, { state: 'doing' }); await change(bob, s.t.id, { state: 'todo' })
  lost = false
  await sync(s.link, { whole: true })
  assert.equal(await s.state(), 'todo', 'the push is older than what bob said')
  const r = s.p.open(branch, 'X', BOB)
  await r.sent
  await s.p.merge(r)
  await eventually(async () => (await s.state()) === 'done', 'merged')
  await change(ann, s.t.id, { state: 'doing' })
  for (let i = 0; i < 3; i++) await s.p.say(r)
  await s.p.send({ object_kind: 'push', ref: `refs/heads/${branch}` })
  await new Promise((ok) => setTimeout(ok, 900))
  await sync(s.link, { whole: true })
  assert.equal(await s.state(), 'doing', 'opened again by ann, and an old merge doesn’t close it')
})

test('a merge finishes the one step of whoever wrote it, and the task once nothing is left', async () => {
  const s = await set()
  const step = async (title: string, who?: string) => (await ok(ann, 'POST', '/tasks', { parent: s.t.id, title, ...(who ? { who } : {}) })).id as string
  const [a, b] = [await step('Form', ann.id), await step('Server', bob.id)]
  const states = async () => (await Promise.all([s.t.id, a, b].map((id) => s.state(id)))).join()
  const r1 = s.p.open(`rift-${s.t.n}-form`, 'Form', ANN)
  await s.p.merge(r1)
  await sync(s.link)
  assert.equal(await states(), 'doing,done,todo')
  // Two open merge requests: the first one isn't the end of it.
  await change(ann, b, { state: 'done' }); await change(ann, s.t.id, { state: 'doing' })
  const [r2, r3] = [s.p.open(`rift-${s.t.n}-two`, 'Two', BOB), s.p.open(`rift-${s.t.n}-three`, 'Three', BOB)]
  await sync(s.link)
  await s.p.merge(r2)
  await sync(s.link)
  assert.equal(await s.state(), 'doing')
  await s.p.merge(r3)
  await sync(s.link)
  assert.equal(await s.state(), 'done')
})

test('nothing from a fork, a closed merge request or another branch moves a task', async () => {
  const s = await set()
  s.p.open(`rift-${s.t.n}-fork`, 'From outside', CAT, { fork: true })
  await sync(s.link)
  assert.deepEqual([await s.state(), await s.git()], ['todo', []])
  const shut = s.p.open(`rift-${s.t.n}-shut`, 'Never mind', BOB)
  await sync(s.link)
  shut.state = 'closed'; s.p.touch(shut)
  await sync(s.link)
  assert.deepEqual([await s.state(), (await s.git())[0].state], ['doing', 'closed'])
  // The number left the title and the branch never had it.
  const loose = s.p.open('patch-1', `Closes rift-${s.t.n}`, BOB)
  await sync(s.link)
  assert.equal((await s.git()).length, 2)
  loose.title = 'Something else'; s.p.touch(loose)
  await sync(s.link)
  assert.equal((await s.git()).length, 1)
})

test('a branch merged without a merge request counts, and so does work straight on main', async () => {
  const s = await set()
  const two = await s.add('n1')
  const branch = `rift-${s.t.n}-quick`
  await s.p.push(branch, 'Quick')
  await sync(s.link)
  assert.equal(await s.state(), 'doing')
  s.p.branches.get('main')!.push(...s.p.branches.get(branch)!.slice(-1), { id: 'f'.repeat(40), message: 'Merge', committed_date: new Date().toISOString() })
  await s.p.push('main', `Tidy up, rift-${two.n}`)
  await sync(s.link)
  assert.deepEqual([await s.state(), await s.state(two.id)], ['done', 'doing'])
})

test('a reviewer hears once and has it in view, and a failed pipeline is only for whoever has the task', async () => {
  const s = await set()
  const branch = `rift-${s.t.n}-r`
  await s.p.push(branch, 'Go')
  const r = s.p.open(branch, 'R', BOB, { reviewers: [ANN, CAT] })
  await s.p.pipeline(branch, 'failed')
  await sync(s.link, { iid: r.iid })
  await sync(s.link, { whole: true })
  const toAnn = (await notices(ann)).filter((n) => /review/.test(n))
  assert.deepEqual(toAnn, ['Bob Ray asks you to review “Login page”.'])
  const failed = async (p: Person) => (await notices(p)).filter((n) => /pipeline/.test(n))
  assert.deepEqual(await failed(bob), ['The pipeline of !1 failed, for “Login page”.'])
  assert.deepEqual(await failed(ann), [])
  assert.deepEqual(await notices(cat), [], 'cat never said that is them, and can’t open the module')
  assert.equal((await s.git())[0].pipeline, 'failed')
  await s.p.pipeline(branch, 'failed')
  await sync(s.link, { iid: r.iid })
  assert.equal((await failed(bob)).length, 1, 'another pipeline is news again')
  await s.p.review(r, ANN, 'requested_changes')
  await sync(s.link)
  assert.equal((await s.git())[0].reviews.find((x: any) => x.me).said, 'changes')
  // Saying to be somebody only changes a queue. It opens nothing.
  await ok(dan, 'PUT', '/git/me', { username: 'cat' })
  await sync(s.link, { whole: true })
  assert.deepEqual([await notices(dan), await ok(dan, 'GET', '/tasks')], [[], []])
})

test('a guest with a public link sees the task and nothing from GitLab', async () => {
  const s = await set()
  await s.p.push(`rift-${s.t.n}-g`, 'Go')
  await sync(s.link)
  assert.equal((await s.git()).length, 1)
  const { token } = await ok(ann, 'PUT', `/modules/${s.m}/link`, { rank: 1 })
  const join = await call(null, 'POST', `/join/${token}`, {})
  assert.equal(join.status, 200, join.text)
  const guest = { id: '', cookie: cookies(join.res) }
  const all = await call(guest, 'GET', '/tasks')
  assert.equal(all.status, 200)
  assert.ok(all.body.length && !/gitlab|"git":\[\{|rift-\d/i.test(all.text), all.text)
  assert.deepEqual(await ok(guest, 'GET', '/git'), {})
  const past = await call(guest, 'GET', `/tasks/${s.t.id}`)
  assert.ok(past.body.log.some((l: any) => l.what === 'state' && l.now === 'doing' && l.by === null) && !/gitlab|rift-\d/i.test(past.text), past.text)
  assert.ok(!/gitlab|rift-\d/i.test((await call(guest, 'GET', `/plan?from=2020-01-01&to=2029-12-31`)).text))
  assert.notEqual((await call(guest, 'GET', '/integrations/gitlab')).status, 200)
  assert.notEqual((await call(guest, 'POST', `/tasks/${s.t.id}/branch`, {})).status, 200)
})

test('only what the connected GitLab signed gets in', async () => {
  const s = await set()
  await s.p.push(`rift-${s.t.n}-w`, 'Go')
  const what = { object_kind: 'push', ref: `refs/heads/rift-${s.t.n}-w` }
  assert.deepEqual(await s.p.send(what), [200])
  assert.deepEqual(await s.p.send(what, { sign: 'wrong' }), [401])
  assert.deepEqual(await s.p.send(what, { sign: 'old' }), [401])
  assert.deepEqual(await s.p.send(what, { sign: 'plain' }), [401], 'one that signs doesn’t stop signing')
  assert.equal((await call(null, 'POST', `/gitlab/${s.link}`, what)).status, 401)
  assert.equal((await call(null, 'POST', '/gitlab/nothing', what)).status, 404)
  // Another connection's key doesn't open this one.
  const o = await set()
  const [mine] = s.p.hooks
  s.p.hooks = [{ ...mine, url: o.p.hooks[0].url }]
  assert.deepEqual(await s.p.send(what), [401])
  // One from before version 19 can't sign.
  gl.old = true
  const old = await set()
  assert.deepEqual(await old.p.send(what), [200])
  old.p.hooks[0].token = 'guess'
  assert.deepEqual(await old.p.send(what), [401])
  gl.old = false
})

test('a token that may only read is enough to follow along', async () => {
  const s = await set({ token: 'glpat-read' })
  const [own] = (await links(ann, s.m))
  assert.deepEqual([own.live, own.problem, s.p.hooks.length], [false, null, 0])
  assert.match((await call(bob, 'POST', `/tasks/${s.t.id}/branch`, {})).body.error, /git switch -c rift-\d+-login-page/)
  await s.p.push(`rift-${s.t.n}-login-page`, 'By hand')
  await sync(s.link, { whole: true })
  assert.equal(await s.state(), 'doing')
})

test('a token that ran out is said once to whoever connected it, and a new one catches up', async () => {
  const s = await set()
  gl.tokens.delete('glpat-full')
  await sync(s.link); await sync(s.link)
  const told = (await notices(ann)).filter((n) => /stopped updating/.test(n))
  assert.equal(told.length, 1)
  assert.match((await links(ann, s.m))[0].problem, /may have run out/)
  assert.deepEqual((await notices(bob)).filter((n) => /stopped/.test(n)), [])
  await s.p.push(`rift-${s.t.n}-later`, 'Meanwhile')
  gl.tokens.set('glpat-full', 'api')
  assert.equal((await connect(ann, s.m, s.p.path)).body.problem, null)
  assert.equal(await s.state(), 'doing')
  // GitLab being down for a while is no reason to write to anyone.
  gl.down = true
  await sync(s.link)
  gl.down = false
  assert.deepEqual((await notices(ann)).filter((n) => /stopped/.test(n)), [])
  await sync(s.link)
  assert.equal((await links(ann, s.m))[0].problem, null)
})

test('a token never follows a redirect, nor a connection made for another GitLab', async () => {
  const s = await set()
  await db.query(`UPDATE git_link SET host = 'https://elsewhere.example' WHERE id = $1`, [s.link])
  const calls = () => gl.seen.filter((x) => x.includes(`/projects/${s.p.id}/`)).length
  const before = calls()
  await sync(s.link)
  assert.ok(before)
  assert.equal(calls(), before)
  assert.match((await links(ann, s.m))[0].problem, /another GitLab/)
  // A project that moved answers with a redirect.
  let took = 0
  const away = createServer((q, r) => { if (q.headers['private-token']) took++; r.end('{}') })
  await new Promise<void>((ok) => away.listen(0, '127.0.0.1', ok))
  gl.away = `http://127.0.0.1:${(away.address() as any).port}/`
  const m = await make(ann, 'Moved')
  assert.equal((await connect(ann, m, 'crew/moved')).status, 400)
  gl.away = ''
  away.close()
  assert.equal(took, 0)
})

test('a sprint keeps what was merged in it, and what goes on keeps its number and its branch', async () => {
  const s = await set()
  const { id: plan } = await ok(ann, 'POST', '/plans', { module: s.m, name: 'Release' })
  const [a, b] = [await s.add('n1', { plan }), await s.add('n2', { plan })]
  const { id: sprint } = await ok(ann, 'POST', `/plans/${plan}/sprints`, { from: '2030-01-01', to: '2030-01-14' })
  const [ra, rb] = [s.p.open(`rift-${a.n}-a`, 'Out', ANN), s.p.open(`rift-${b.n}-b`, 'Cookies', BOB)]
  await sync(s.link)
  await s.p.merge(ra)
  await sync(s.link)
  await ok(ann, 'POST', `/sprints/${sprint}/finish`, {})
  const rec = await ok(ann, 'GET', `/sprints/${sprint}`)
  assert.deepEqual(rec.tasks.filter((t: any) => t.merged?.length).map((t: any) => t.title), ['Sign out'])
  const on = (await ok(ann, 'GET', `/tasks?module=${s.m}`)).find((t: any) => t.title === 'Cookies')
  assert.deepEqual([on.id === b.id, on.n, on.git[0].iid], [false, b.n, rb.iid])
  await s.p.merge(rb)
  await sync(s.link)
  assert.equal(await s.state(on.id), 'done')
})
