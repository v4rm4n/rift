/**
 * Access rules, checked through the real HTTP API and live sync against a real
 * database. Needs TEST_DATABASE_URL (it is wiped first).
 */
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { createServer } from 'node:net'
import { after, before, test } from 'node:test'
import { HocuspocusProvider, HocuspocusProviderWebsocket } from '@hocuspocus/provider'
import pg from 'pg'
import { WebSocket } from 'ws'
import * as Y from 'yjs'
import { clean, plusDays, slim } from '../shared/model.ts'

const url = process.env.TEST_DATABASE_URL ?? 'postgres://rift:rift@localhost:5432/rift_test'
const db = new pg.Pool({ connectionString: url })
await db.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public')
process.env.DATABASE_URL = url
process.env.RIFT_ADMIN_EMAIL = 'admin@test.dev'
process.env.RIFT_ADMIN_PASSWORD = 'admin-password'
process.env.RIFT_RATE_LIMIT = 'off'
Object.assign(process.env, { RIFT_GOOGLE_ID: 'goo-id', RIFT_GOOGLE_SECRET: 'goo-secret', RIFT_GOOGLE_DOMAINS: '@crew.dev, second.dev' })

/** Stands in for a mail server: keeps what it is sent, and turns away anyone called `full`. */
const mails: { to: string; raw: string }[] = []
let refuseSender = ''
const post = createServer((s) => {
  let [to, raw, reading] = ['', '', false]
  s.on('error', () => {})
  s.write('220 test\r\n')
  s.on('data', (d) => {
    if (reading) {
      raw += d
      if (raw.endsWith('\r\n.\r\n')) { mails.push({ to, raw: raw.replace(/=\r\n/g, '').replace(/=3D/g, '=') }); [raw, reading] = ['', false]; s.write('250 ok\r\n') }
      return
    }
    for (const line of String(d).split('\r\n').filter(Boolean)) {
      if (/^RCPT/i.test(line)) to = /<(.*?)>/.exec(line)![1]
      if (/^DATA/i.test(line)) reading = true
      if (refuseSender && /^MAIL/i.test(line)) { s.write(`${refuseSender}\r\n`); continue }
      s.write(/^RCPT.*full@/i.test(line) ? '550 mailbox full\r\n' : reading ? '354 go\r\n' : /^QUIT/i.test(line) ? '221 bye\r\n' : '250 ok\r\n')
    }
  })
})
await new Promise<void>((r) => post.listen(0, '127.0.0.1', r))
Object.assign(process.env, { RIFT_SMTP_HOST: '127.0.0.1', RIFT_SMTP_PORT: String((post.address() as any).port), RIFT_MAIL_FROM: 'Rift <rift@test.dev>' })

/** Stands in for Google: whoever `visitor` is has just approved the sign-in there. */
let visitor: Record<string, unknown> = {}
const realFetch = globalThis.fetch
globalThis.fetch = async (to, init) => {
  if (String(to instanceof Request ? to.url : to) !== 'https://oauth2.googleapis.com/token') return realFetch(to, init)
  const part = (v: object) => Buffer.from(JSON.stringify(v)).toString('base64url')
  return Response.json({ access_token: 'token-from-google', token_type: 'Bearer', id_token: `${part({ alg: 'RS256' })}.${part(visitor)}.sig` })
}

const app = await (await import('../server/app.ts')).build()
await app.listen({ port: 0, host: '127.0.0.1' })
const port = (app.server.address() as any).port
after(async () => { await app.close(); post.close(); await db.end() })

type Person = { id: string; cookie: string }
const people: Record<string, Person> = {}

let calls = 0
async function call(who: Person | null, method: any, path: string, payload?: any) {
  // Everyone calls from an address of their own, or the brake on guessing links would stop the tests.
  const r = await app.inject({ method, url: `/api${path}`, remoteAddress: `10.0.${++calls >> 8 & 255}.${calls & 255}`, headers: who ? { cookie: who.cookie } : {}, ...(payload === undefined ? {} : { payload }) })
  return { status: r.statusCode, body: r.body && r.headers['content-type']?.toString().includes('json') ? r.json() : r.rawPayload, res: r }
}
const ok = async (...a: Parameters<typeof call>) => {
  const r = await call(...a)
  assert.equal(r.status, 200, `${a[1]} ${a[2]} → ${r.status} ${JSON.stringify(r.body)}`)
  return r.body
}
const cookies = (res: any) => [res.headers['set-cookie']].flat().filter(Boolean).map((c: string) => c.split(';')[0]).join('; ')

async function signIn(email: string, password: string): Promise<Person> {
  const r = await call(null, 'POST', '/auth/sign-in/email', { email, password })
  assert.equal(r.status, 200)
  return { id: r.body.user.id, cookie: cookies(r.res) }
}
const make = async (who: Person, title: string, parentId: string | null = null, more = {}) =>
  (await ok(who, 'POST', '/modules', { title, parentId, ...more })).id as string
/** Offer a module to someone, without waiting for their answer. */
const ask = (by: Person, m: string, to: Person, rank: number, more = {}) => call(by, 'PUT', `/modules/${m}/people/${to.id}`, { rank, ...more })
const accept = (who: Person, m: string, more = {}) => call(who, 'POST', `/shares/${m}/accept`, more)
/** Share and, if they are asked first, accept. */
const share: typeof ask = async (by, m, to, ...role) => {
  const r = await ask(by, m, to, ...role)
  if (r.body.waiting) await ok(to, 'POST', `/shares/${m}/accept`, {})
  return r
}
const seen = async (who: Person, id: string) => (await ok(who, 'GET', '/tree')).find((m: any) => m.id === id)

before(async () => {
  people.admin = await signIn('admin@test.dev', 'admin-password')
  for (const n of ['ann', 'bob', 'cat', 'dan']) {
    const { password } = await ok(people.admin, 'POST', '/admin/users', { name: n, email: `${n}@test.dev` })
    const first = await signIn(`${n}@test.dev`, password)
    assert.equal((await call(first, 'GET', '/tree')).status, 403, 'a temporary password only opens the way to a new one')
    const { res } = await call(first, 'POST', '/password', { password: `${n}-password` })
    people[n] = { id: first.id, cookie: cookies(res) }
  }
})

test('signed-out visitors and non-admins are kept out', async () => {
  assert.equal((await call(null, 'GET', '/tree')).status, 401)
  assert.equal((await call(people.ann, 'GET', '/admin/users')).status, 403)
  assert.equal((await call(null, 'POST', '/auth/sign-up/email', { email: 'x@x.dev', password: '12345678', name: 'x' })).status, 404)
  const cross = await app.inject({ method: 'POST', url: '/api/modules', headers: { cookie: people.ann.cookie, origin: 'https://evil.example' }, payload: { title: 'x' } })
  assert.equal(cross.statusCode, 403)
})

test('sharing a module opens it and everything nested, and nothing above or beside', async () => {
  const { ann, bob } = people
  const top = await make(ann, 'Top')
  const mid = await make(ann, 'Mid', top)
  const deep = await make(ann, 'Deep', mid)
  const side = await make(ann, 'Side', top)
  assert.equal((await call(bob, 'GET', `/modules/${mid}/preview`)).status, 404)
  await share(ann, mid, bob, 1)
  assert.equal((await seen(bob, mid)).parentId, null)
  assert.equal((await seen(bob, deep)).rank, 1)
  assert.equal(await seen(bob, top), undefined)
  assert.equal(await seen(bob, side), undefined)
  assert.equal((await call(bob, 'POST', '/modules', { title: 'No', parentId: mid })).status, 403)
})

test('a role given deeper raises access from there down only', async () => {
  const { ann, bob } = people
  const top = await make(ann, 'Top')
  const mid = await make(ann, 'Mid', top)
  const deep = await make(ann, 'Deep', mid)
  await share(ann, top, bob, 2)
  await share(ann, mid, bob, 3)
  assert.deepEqual([(await seen(bob, top)).rank, (await seen(bob, mid)).rank, (await seen(bob, deep)).rank], [2, 3, 3])
})

test('co-owners are equal and cannot remove each other', async () => {
  const { ann, bob, cat } = people
  const m = await make(ann, 'Shared')
  await share(ann, m, bob, 4)
  assert.equal((await seen(bob, m)).rank, 4)
  assert.equal((await call(bob, 'DELETE', `/modules/${m}/people/${ann.id}`)).status, 403)
  assert.equal((await share(bob, m, ann, 1)).status, 403)
  assert.equal((await share(bob, m, cat, 2)).status, 200)
  await ok(ann, 'DELETE', `/modules/${m}/people/${ann.id}`)
  assert.equal((await call(bob, 'DELETE', `/modules/${m}/people/${bob.id}`)).status, 400, 'the last owner stays')
  assert.equal((await share(bob, m, bob, 2)).status, 400)
})

test('a contributor owns what they add; the space’s owners maintain it', async () => {
  const { ann, bob } = people
  const top = await make(ann, 'Project')
  await share(ann, top, bob, 2)
  const bit = await make(bob, 'Bob’s bit', top)
  const under = await make(bob, 'Under', bit)
  assert.equal((await seen(bob, bit)).rank, 4)
  assert.equal((await seen(bob, under)).rank, 4)
  assert.equal((await seen(bob, top)).rank, 2)
  const a = await seen(ann, bit)
  assert.deepEqual([a.rank, a.canDelete, a.canManage, a.canDetach], [3, false, false, true])
  assert.equal((await call(ann, 'POST', `/modules/${bit}/trash`)).status, 403)
  assert.equal((await call(ann, 'PUT', `/modules/${bit}/privacy`, { private: true })).status, 403)
  // Ann can't slip past that by wrapping it in a module of her own.
  assert.equal((await call(ann, 'POST', '/modules', { title: 'Wrap', parentId: top, holds: [bit] })).status, 403)
  await share(bob, bit, ann, 3, { canDelete: true })
  assert.equal((await seen(ann, bit)).canDelete, true)
  assert.equal((await seen(ann, bit)).canManage, false)
})

test('adding a co-owner to a nested module keeps the parent’s owners as owners', async () => {
  const { ann, bob } = people
  const top = await make(ann, 'Project')
  const sub = await make(ann, 'Sub', top)
  await share(ann, sub, bob, 4)
  assert.equal((await seen(ann, sub)).rank, 4)
  assert.equal((await seen(bob, sub)).rank, 4)
})

test('trashing a parent never takes other people’s modules', async () => {
  const { ann, bob } = people
  const top = await make(ann, 'Project')
  await share(ann, top, bob, 2)
  const mine = await make(ann, 'Ann’s', top)
  const bit = await make(bob, 'Bob’s bit', top)
  const kid = await make(bob, 'Kid', bit)
  await ok(ann, 'POST', `/modules/${top}/trash`)
  assert.equal(await seen(ann, mine), undefined)
  assert.equal((await seen(bob, bit)).parentId, null)
  assert.equal((await seen(bob, kid)).parentId, bit)
  assert.equal(await seen(ann, bit), undefined)
  await ok(ann, 'POST', `/modules/${top}/restore`)
  assert.equal((await seen(bob, bit)).parentId, top)
  await ok(ann, 'POST', `/modules/${top}/trash`)
  await ok(ann, 'DELETE', `/modules/${top}`)
  assert.equal((await seen(bob, kid)).parentId, bit)
  assert.equal((await call(ann, 'POST', `/modules/${top}/restore`)).status, 404)
})

test('private in your own tree: owners see it in place, nobody else finds a trace', async () => {
  const { ann, bob, cat } = people
  const top = await make(ann, 'Project')
  await share(ann, top, bob, 4)
  await share(ann, top, cat, 2)
  const sub = await make(ann, 'Sub', top)
  const live = join(ann, top)
  await live.synced
  const put = (id: string, o: object) => live.doc.getMap('objects').set(id, new Y.Map(Object.entries({ id, ...o })))
  put('box', { type: 'rect', w: 50, h: 50 })
  put(`p:${sub}`, { type: 'module', module: sub, w: 200, h: 100 })
  put('arrow', { type: 'link', w: 9, h: 9, from: { id: 'box', u: 0.5, v: 0.5 }, to: { id: `p:${sub}`, u: 0.5, v: 0.5 } })
  await new Promise((r) => setTimeout(r, 100))
  assert.deepEqual(await ok(ann, 'PUT', `/modules/${sub}/privacy`, { private: true }), { moved: false })
  await wait(() => live.doc.getMap('objects').size === 1)
  for (const owner of [ann, bob]) {
    const m = await seen(owner, sub)
    assert.deepEqual([m.rank, m.parentId, m.place.length], [4, top, 2])
  }
  assert.equal(await seen(cat, sub), undefined)
  for (const path of ['preview', 'export']) {
    const r = JSON.stringify(await ok(cat, 'GET', `/modules/${top}/${path}`))
    assert.ok(!r.includes(sub) && !r.includes('arrow') && !r.includes('Sub'), path)
  }
  assert.ok(JSON.stringify(await ok(bob, 'GET', `/modules/${top}/export`)).includes('arrow'))
  await share(ann, sub, cat, 1)
  assert.equal((await seen(cat, sub)).parentId, top)
  await ok(bob, 'PUT', `/modules/${sub}/privacy`, { private: false })
  await wait(() => live.doc.getMap('objects').size === 3)
  live.leave()
})

test('private in someone else’s tree: it leaves, and that tree’s owners hear about it', async () => {
  const { ann, bob } = people
  await ok(ann, 'GET', '/notices')
  const top = await make(ann, 'Project')
  await share(ann, top, bob, 2)
  const bit = await make(bob, 'Bit', top)
  assert.equal((await ok(bob, 'GET', `/modules/${bit}/sharing`)).leaves, true)
  assert.deepEqual(await ok(bob, 'PUT', `/modules/${bit}/privacy`, { private: true }), { moved: true })
  assert.equal(await seen(ann, bit), undefined)
  assert.equal((await seen(bob, bit)).parentId, null)
  assert.match((await ok(ann, 'GET', '/notices')).at(-1).text, /moved out/)
  await ok(bob, 'POST', `/modules/${bit}/attach`, { parentId: top })
  assert.equal((await seen(ann, bit)).rank, 3)
  await ok(ann, 'POST', `/modules/${bit}/detach`)
  assert.equal(await seen(ann, bit), undefined)
  assert.equal((await seen(bob, bit)).rank, 4)
})

test('moving a module never costs its owners their ownership', async () => {
  const { ann, bob } = people
  const top = await make(ann, 'Project')
  await share(ann, top, bob, 3, { canDelete: true })
  const sub = await make(ann, 'Sub', top)
  const wrap = await make(bob, 'Wrap', top, { holds: [sub] })
  assert.equal((await seen(ann, sub)).parentId, wrap)
  assert.equal((await seen(ann, sub)).rank, 4)
  assert.equal((await seen(bob, sub)).rank, 3)
  assert.equal((await call(bob, 'POST', `/modules/${sub}/attach`, { parentId: null })).status, 403)
  assert.equal((await call(ann, 'POST', `/modules/${top}/attach`, { parentId: sub })).status, 400)
})

test('maintainers who manage people cannot promote beyond themselves', async () => {
  const { ann, bob, cat } = people
  const m = await make(ann, 'M')
  await share(ann, m, bob, 3, { canManage: true })
  assert.equal((await share(bob, m, cat, 3, { canManage: true, canDelete: true })).status, 200)
  const c = await seen(cat, m)
  assert.deepEqual([c.rank, c.canManage, c.canDelete], [3, false, false])
  assert.equal((await share(bob, m, bob, 4)).status, 403)
  assert.equal((await share(bob, m, cat, 4)).status, 403)
  assert.equal((await call(cat, 'DELETE', `/modules/${m}/people/${bob.id}`)).status, 403)
})

test('a share waits until it is accepted, and gives nothing before that', async () => {
  const { ann, bob, cat } = people
  await ok(bob, 'GET', '/notices')
  const m = await make(ann, 'Offer')
  assert.equal((await ask(ann, m, bob, 2)).body.waiting, true)
  assert.equal(await seen(bob, m), undefined)
  assert.equal((await call(bob, 'GET', `/modules/${m}/preview`)).status, 404)
  assert.match((await ok(bob, 'GET', '/notices'))[0].text, /wants to share “Offer”/)
  let [r] = (await ok(bob, 'GET', '/shares')).requests
  assert.deepEqual([r.module, r.rank, r.by.id], [m, 2, ann.id])
  assert.deepEqual((await ok(ann, 'GET', `/modules/${m}/sharing`)).waiting.map((p: any) => p.id), [bob.id])
  // Changing the role doesn't ask twice; withdrawing takes the request away.
  assert.equal((await ask(ann, m, bob, 1)).body.waiting, false)
  ;[r] = (await ok(bob, 'GET', '/shares')).requests
  assert.equal(r.rank, 1)
  assert.equal((await ok(bob, 'GET', '/notices')).length, 0)
  await ok(ann, 'DELETE', `/modules/${m}/people/${bob.id}`)
  assert.equal((await accept(bob, m)).status, 404)
  // Nobody can accept what wasn't offered to them.
  await ask(ann, m, bob, 2)
  assert.equal((await accept(cat, m)).status, 404)
  await ok(bob, 'DELETE', `/shares/${m}`)
  assert.match((await ok(ann, 'GET', '/notices')).at(-1).text, /declined “Offer”/)
  assert.equal(await seen(bob, m), undefined)
  await ask(ann, m, bob, 2)
  await ok(bob, 'POST', `/shares/${m}/accept`, {})
  const got = await seen(bob, m)
  assert.deepEqual([got.rank, got.off, got.owner], [2, false, 'ann'])
})

test('a request is only as good as whoever sent it', async () => {
  const { ann, bob, cat } = people
  const m = await make(ann, 'M')
  await share(ann, m, bob, 3, { canManage: true })
  await ask(bob, m, cat, 2)
  await ok(ann, 'DELETE', `/modules/${m}/people/${bob.id}`)
  assert.equal((await ok(cat, 'GET', '/shares')).requests.length, 0)
  assert.equal((await accept(cat, m)).status, 410)
  assert.equal(await seen(cat, m), undefined)
  // Managers can't touch an invitation to own it.
  await share(ann, m, bob, 3, { canManage: true })
  await ask(ann, m, cat, 4)
  assert.equal((await ask(bob, m, cat, 1)).status, 403)
  assert.equal((await call(bob, 'DELETE', `/modules/${m}/people/${cat.id}`)).status, 403)
  await ok(cat, 'POST', `/shares/${m}/accept`, {})
  assert.deepEqual([(await seen(cat, m)).rank, (await seen(ann, m)).rank], [4, 4])
})

test('trusted people’s shares arrive without asking, for as long as they are trusted', async () => {
  const { ann, bob, cat } = people
  const [a, b, c, d] = await Promise.all(['A', 'B', 'C', 'D'].map((t) => make(ann, t)))
  await ask(ann, a, bob, 1)
  await ok(bob, 'POST', `/shares/${a}/accept`, { trust: 'week' })
  assert.equal((await ask(ann, b, bob, 1)).body.waiting, false)
  assert.equal((await seen(bob, b)).off, false)
  assert.equal((await ask(cat, await make(cat, 'Other'), bob, 1)).body.waiting, true, 'only from her')
  const [t] = (await ok(bob, 'GET', '/shares')).trust
  assert.ok(t.id === ann.id && Math.abs(t.until - Date.now() - 7 * 864e5) < 6e4)
  await db.query(`UPDATE share_trust SET until = now() - interval '1 minute'`)
  assert.equal((await ask(ann, c, bob, 1)).body.waiting, true, 'time is up')
  assert.deepEqual((await ok(bob, 'GET', '/shares')).trust, [])
  await ok(bob, 'PUT', '/trust/*', { for: 'always' })
  assert.equal((await ask(ann, d, bob, 1)).body.waiting, false)
  await ok(bob, 'DELETE', '/trust/*')
  assert.equal((await call(bob, 'PUT', `/trust/${ann.id}`, { for: 'ever' })).status, 400)
  assert.equal((await ask(ann, await make(ann, 'E'), bob, 1)).body.waiting, true)
})

test('taking a module off your canvas changes nothing for anyone else', async () => {
  const { ann, bob, cat } = people
  const m = await make(ann, 'Busy')
  const kid = await make(ann, 'Kid', m)
  await share(ann, m, bob, 2)
  await ok(bob, 'PUT', `/modules/${m}/shelf`, { off: true })
  const s = await seen(bob, m)
  assert.deepEqual([s.off, s.rank, (await seen(bob, kid)).off, (await seen(ann, m)).off], [true, 2, false, false])
  await ok(bob, 'PUT', `/modules/${m}/shelf`, { off: false })
  assert.equal((await seen(bob, m)).off, false)
  assert.equal((await call(cat, 'PUT', `/modules/${m}/shelf`, { off: true })).status, 404)
  // Opening a public link lists the module without putting it on the canvas.
  const { token } = await ok(ann, 'PUT', `/modules/${m}/link`, { rank: 1 })
  await ok(cat, 'POST', `/join/${token}`, {})
  assert.equal((await seen(cat, m)).off, true)
  await ok(cat, 'POST', `/join/${token}`, {})
  await ok(cat, 'PUT', `/modules/${m}/shelf`, { off: false })
  await ok(cat, 'POST', `/join/${token}`, {})
  assert.equal((await seen(cat, m)).off, false, 'their choice holds')
})

test('people find each other in the modules both can see', async () => {
  const { ann, bob, cat } = people
  const m = await make(ann, 'Meet')
  await share(ann, m, bob, 1)
  const j = join(ann, m)
  await j.synced
  j.p.awareness!.setLocalState({ here: true })
  await new Promise((r) => setTimeout(r, 100))
  assert.deepEqual((await ok(bob, 'GET', '/here')).map((p: any) => [p.id, p.module]), [[ann.id, m]])
  assert.deepEqual(await ok(cat, 'GET', '/here'), [])
  j.leave()
})

test('link guests get unique names, see only that branch, and lose it with the link', async () => {
  const { ann } = people
  const top = await make(ann, 'Top')
  const open = await make(ann, 'Open', top)
  const kid = await make(ann, 'Kid', open)
  const hidden = await make(ann, 'Hidden', open)
  await ok(ann, 'PUT', `/modules/${hidden}/privacy`, { private: true })
  const { token } = await ok(ann, 'PUT', `/modules/${open}/link`, { rank: 1 })
  const names = new Set<string>()
  let guest!: Person
  for (let i = 0; i < 40; i++) {
    const r = await call(null, 'POST', `/join/${token}`, {})
    guest = { id: '', cookie: cookies(r.res) }
    const me = await ok(guest, 'GET', '/me')
    assert.equal(me.guest, true)
    names.add(me.name)
  }
  assert.equal(names.size, 40)
  assert.deepEqual((await ok(guest, 'GET', '/tree')).map((m: any) => m.id).sort(), [open, kid].sort())
  assert.equal((await call(guest, 'GET', `/modules/${hidden}/preview`)).status, 404)
  assert.equal((await call(guest, 'POST', '/modules', { title: 'x', parentId: open })).status, 403)
  assert.equal((await call(guest, 'GET', '/people')).status, 403)
  await ok(ann, 'PUT', `/modules/${open}/link`, { rank: 2 })
  const made = await make(guest, 'By a guest', kid)
  assert.equal((await seen(guest, made)).canManage, false)
  await ok(guest, 'POST', `/modules/${made}/trash`)
  assert.equal((await call(guest, 'POST', `/modules/${kid}/trash`)).status, 403)
  await ok(ann, 'DELETE', `/modules/${open}/link`)
  assert.deepEqual(await ok(guest, 'GET', '/tree'), [])
  assert.equal((await call(null, 'POST', `/join/${token}`, {})).status, 404)
})

test('images follow module access, and disguised files are refused', async () => {
  const { ann, bob } = people
  const m = await make(ann, 'Pics')
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64')
  const up = (b: Buffer, type: string) => app.inject({ method: 'POST', url: `/api/modules/${m}/assets`, headers: { cookie: ann.cookie, 'content-type': type }, payload: b })
  assert.equal((await up(Buffer.from('<html><script>1</script>'), 'image/png')).statusCode, 415)
  const { id } = (await up(png, 'image/png')).json()
  assert.equal((await call(ann, 'GET', `/assets/${id}`)).status, 200)
  assert.equal((await call(bob, 'GET', `/assets/${id}`)).status, 404)
  // Naming an image you can't see doesn't get you it.
  const mine = await make(bob, 'Mine', null, { objects: [{ id: 'i', type: 'image', asset: id, w: 1, h: 1 }] })
  await ok(bob, 'POST', `/modules/${mine}/assets/link`, { assets: [id] })
  assert.equal((await call(bob, 'GET', `/assets/${id}`)).status, 404)
})

test('.rift files round-trip nested modules, drawings and images', async () => {
  const { ann, bob } = people
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64')
  const top = await make(ann, 'Trip')
  const { id: asset } = (await app.inject({ method: 'POST', url: `/api/modules/${top}/assets`, headers: { cookie: ann.cookie, 'content-type': 'image/png' }, payload: png })).json()
  const kid = await make(ann, 'Inside', top, { objects: [{ id: 'a', type: 'rect', x: 5, y: 6, w: 70, h: 80, text: 'hello', stroke: 'red' }] })
  const wrap = await make(ann, 'Wrap', null, {
    holds: [], objects: [{ id: 'pic', type: 'image', asset, w: 9, h: 9 }, { id: `p:${kid}`, type: 'module', module: kid, w: 90, h: 90 }],
  })
  await ok(ann, 'POST', `/modules/${kid}/attach`, { parentId: wrap })
  const file = await ok(ann, 'GET', `/modules/${wrap}/export`)
  const { id } = await ok(bob, 'POST', '/import', file)
  const tree = await ok(bob, 'GET', '/tree')
  const copy = tree.find((m: any) => m.parentId === id)
  assert.equal(copy.title, 'Inside')
  const outer = await ok(bob, 'GET', `/modules/${id}/preview`)
  assert.ok(outer.objects.find((o: any) => o.module === copy.id))
  const pic = outer.objects.find((o: any) => o.type === 'image')
  assert.deepEqual((await call(bob, 'GET', `/assets/${pic.asset}`)).body, png)
  assert.equal((await ok(bob, 'GET', `/modules/${copy.id}/preview`)).objects[0].text, 'hello')
  assert.equal((await call(bob, 'POST', '/import', { type: 'nope' })).status, 400)
})

function join(who: Person, name: string) {
  class Socket extends WebSocket {
    constructor(u: string) { super(u, { headers: { cookie: who.cookie } }) }
  }
  const socket = new HocuspocusProviderWebsocket({ url: `ws://127.0.0.1:${port}/sync`, WebSocketPolyfill: Socket })
  const doc = new Y.Doc()
  const p = new HocuspocusProvider({ websocketProvider: socket, name, document: doc })
  p.attach()
  const until = (event: string) => new Promise<void>((res) => p.on(event, () => res()))
  return { doc, p, synced: until('synced'), closed: until('close'), denied: until('authenticationFailed'), leave: () => { p.destroy(); socket.destroy() } }
}
const wait = async (fn: () => boolean) => { for (let i = 0; i < 100 && !fn(); i++) await new Promise((r) => setTimeout(r, 20)); assert.ok(fn()) }

test('live sync: edits travel, spectators can’t write, revoked people are cut off at once', async () => {
  const { ann, bob, cat } = people
  const m = await make(ann, 'Live')
  await share(ann, m, bob, 1)
  const a = join(ann, m); const b = join(bob, m); const c = join(cat, m)
  await Promise.all([a.synced, b.synced, c.denied])
  a.doc.getMap('objects').set('one', new Y.Map([['type', 'rect']]))
  await wait(() => b.doc.getMap('objects').has('one'))
  b.doc.getMap('objects').set('two', new Y.Map([['type', 'rect']]))
  await new Promise((r) => setTimeout(r, 200))
  assert.equal(a.doc.getMap('objects').has('two'), false)
  await share(ann, m, bob, 2)
  await b.closed
  const b2 = join(bob, m)
  await b2.synced
  b2.doc.getMap('objects').set('three', new Y.Map([['type', 'rect']]))
  await wait(() => a.doc.getMap('objects').has('three'))
  await ok(ann, 'DELETE', `/modules/${m}/people/${bob.id}`)
  await b2.closed
  a.doc.getMap('objects').set('four', new Y.Map([['type', 'rect']]))
  await new Promise((r) => setTimeout(r, 200))
  assert.equal(b2.doc.getMap('objects').has('four'), false)
  a.leave(); b.leave(); b2.leave(); c.leave()
})

const objectsOf = async (who: Person, id: string): Promise<any[]> => (await ok(who, 'GET', `/modules/${id}/preview`)).objects
const drawIn = async (who: Person, id: string, fn: (o: Y.Map<any>) => void) => {
  const j = join(who, id)
  await j.synced
  fn(j.doc.getMap('objects'))
  await new Promise((r) => setTimeout(r, 80))
  j.leave()
}
const box = (id: string, more = {}) => new Y.Map<unknown>(Object.entries({ id, type: 'rect', w: 50, h: 50, ...more }))

test('snapshots: take, sync, settle a conflict, contribute, merge', async () => {
  const { ann, bob, cat } = people
  const top = await make(ann, 'Plan', null, { objects: ['a', 'b', 'c'].map((id) => ({ id, type: 'rect', w: 50, h: 50 })) })
  await share(ann, top, bob, 2)
  await share(ann, top, cat, 1)
  const kid = await make(ann, 'Kid', top, { objects: [{ id: 'k', type: 'rect', w: 5, h: 5 }] })
  await drawIn(ann, top, (o) => o.set(`p:${kid}`, new Y.Map(Object.entries({ type: 'module', module: kid, w: 90, h: 90 }))))
  assert.equal((await call(cat, 'POST', `/modules/${top}/snapshot`)).status, 403)
  const { id: snap } = await ok(bob, 'POST', `/modules/${top}/snapshot`)
  const s = await seen(bob, snap)
  assert.deepEqual([s.rank, s.origin, s.snapshot, s.shared], [4, top, true, false])
  assert.equal(await seen(ann, snap), undefined, 'a snapshot is private to whoever took it')
  let line = await ok(bob, 'GET', `/modules/${snap}/timeline`)
  assert.deepEqual([line.incoming, line.outgoing], [0, 0])

  const snapKid = (await ok(bob, 'GET', '/tree')).find((m: any) => m.parentId === snap).id
  await drawIn(ann, top, (o) => { o.get('a').set('stroke', 'red'); o.get('b').set('stroke', 'red'); o.set('d', box('d')) })
  await drawIn(bob, snap, (o) => { o.get('b').set('stroke', 'blue'); o.delete('c'); o.set('e', box('e')) })
  await drawIn(bob, snapKid, (o) => o.get('k').set('fill', 'yellow'))
  const fresh = await make(bob, 'New idea', snap)
  await drawIn(bob, snap, (o) => o.set(`p:${fresh}`, new Y.Map(Object.entries({ type: 'module', module: fresh, w: 90, h: 90 }))))

  const sets = await ok(bob, 'GET', `/modules/${snap}/sync`)
  assert.deepEqual(sets[0].changes.map((c: any) => [c.id, c.kind]).sort(), [['a', 'changed'], ['b', 'conflict'], ['d', 'added']])
  await ok(bob, 'POST', `/modules/${snap}/sync`, { choices: { [`${top}/b`]: 'both' } })
  const mine = await objectsOf(bob, snap)
  assert.equal(mine.find((o) => o.id === 'a').stroke, 'red')
  assert.equal(mine.find((o) => o.id === 'b').stroke, 'blue')
  assert.ok(mine.some((o) => o.id !== 'b' && o.stroke === 'red' && o.x === 24))
  assert.ok(!mine.some((o) => o.id === 'c'))
  line = await ok(bob, 'GET', `/modules/${snap}/timeline`)
  assert.equal(line.incoming, 0)

  const { id: offer } = await ok(bob, 'POST', `/modules/${snap}/contribute`, { note: 'Take a look' })
  assert.equal((await call(bob, 'POST', `/proposals/${offer}/merge`)).status, 403)
  assert.equal((await seen(ann, top)).waiting, 1)
  const see = await ok(ann, 'GET', `/proposals/${offer}`)
  assert.ok(see.sets.every((x: any) => x.changes.every((c: any) => c.kind !== 'conflict')))
  await ok(ann, 'POST', `/proposals/${offer}/merge`, {})
  const merged = await objectsOf(ann, top)
  assert.equal(merged.find((o) => o.id === 'b').stroke, 'blue')
  assert.ok(!merged.some((o) => o.id === 'c') && merged.some((o) => o.id === 'e'))
  assert.equal((await objectsOf(ann, kid))[0].fill, 'yellow')
  const landed = (await ok(ann, 'GET', '/tree')).find((m: any) => m.title === 'New idea' && m.parentId === top)
  assert.deepEqual([landed.rank, (await seen(bob, landed.id)).rank], [3, 4], 'contributors own the modules they add')
  line = await ok(bob, 'GET', `/modules/${snap}/timeline`)
  assert.deepEqual([line.incoming, line.outgoing], [0, 0], 'both sides are in step after a merge')

  // Undo the merge from the automatic version.
  const { versions } = await ok(ann, 'GET', `/modules/${top}/timeline`)
  await ok(ann, 'POST', `/versions/${versions[0].id}/restore`)
  assert.ok((await objectsOf(ann, top)).some((o) => o.id === 'c'))

  // The snapshot outlives its original.
  await ok(ann, 'POST', `/modules/${top}/trash`)
  await ok(ann, 'DELETE', `/modules/${top}`)
  assert.equal((await seen(bob, snap)).origin, null)
  assert.equal((await call(bob, 'POST', `/modules/${snap}/sync`)).status, 400)
  assert.ok((await objectsOf(bob, snap)).length > 0)
})

test('review-first modules take contributions, not live edits', async () => {
  const { ann, bob } = people
  const top = await make(ann, 'Careful')
  await share(ann, top, bob, 2)
  await ok(ann, 'PUT', `/modules/${top}/rules`, { reviewFirst: true })
  assert.equal((await seen(bob, top)).canEdit, false)
  assert.equal((await call(bob, 'POST', '/modules', { title: 'x', parentId: top })).status, 403)
  await drawIn(bob, top, (o) => o.set('x', box('x')))
  assert.equal((await objectsOf(ann, top)).length, 0)
  await ok(bob, 'POST', `/modules/${top}/snapshot`)
  await ok(ann, 'PUT', `/modules/${top}/rules`, { snapshots: false })
  assert.equal((await call(bob, 'POST', `/modules/${top}/snapshot`)).status, 403)
})

test('comments: contributors talk, spectators read, outsiders see nothing', async () => {
  const { ann, bob, cat } = people
  const obj = (id: string) => slim(clean({ id, type: 'rect', x: 0, y: 0, w: 50, h: 50 })!)
  const top = await make(ann, 'Talked about', null, { objects: [obj('one'), obj('two')] })
  const say = (who: Person, m: string, more: any) => call(who, 'POST', `/modules/${m}/comments`, { text: 'Hello', ...more })
  const read = async (who: Person, m = top) => (await ok(who, 'GET', `/modules/${m}/comments`)) as any[]
  assert.equal((await call(bob, 'GET', `/modules/${top}/comments`)).status, 404)
  await share(ann, top, bob, 2)
  await share(ann, top, cat, 1)
  await ok(ann, 'PUT', `/modules/${top}/rules`, { reviewFirst: true }) // no live edits, but still a voice
  await db.query('DELETE FROM notice')
  const { body: { id } } = await say(bob, top, { object: 'one' })
  assert.equal((await say(cat, top, { object: 'one' })).status, 403)
  assert.equal((await say(bob, top, { object: 'nope' })).status, 404)
  assert.equal((await say(bob, top, { text: '  ' })).status, 400)
  assert.deepEqual((await read(cat)).map((t) => [t.object, t.comments[0].by.name]), [['one', 'bob']])
  // The owner hears about a new conversation, and whoever is in it about answers.
  assert.equal((await ok(ann, 'GET', '/notices')).at(-1).link, `/m/${top}/c/${id}`)
  await ok(ann, 'POST', `/modules/${top}/comments`, { text: 'Yes?', thread: id })
  assert.match((await ok(bob, 'GET', '/notices')).at(-1).text, /ann replied/)

  assert.equal((await call(ann, 'PATCH', `/comments/${id}`, { text: 'Not mine' })).status, 403)
  await ok(bob, 'PATCH', `/comments/${id}`, { text: 'Better', resolved: true })
  const [t] = await read(ann)
  assert.deepEqual([t.comments[0].text, t.comments[0].edited, t.resolved.by, t.comments.length], ['Better', true, 'bob', 2])
  await ok(bob, 'POST', `/modules/${top}/comments`, { text: 'One more thing', thread: id })
  assert.equal((await read(ann))[0].resolved, null, 'an answer reopens it')
  assert.equal((await call(bob, 'DELETE', `/comments/${id}`)).status, 403, 'others have replied')
  assert.equal((await call(cat, 'DELETE', `/comments/${id}`)).status, 403)
  await ok(ann, 'DELETE', `/comments/${id}`)
  assert.equal((await read(ann)).length, 0)

  // About a nested module: shown on its parent's canvas, but only to those who can see it.
  const secret = await make(ann, 'Secret', top)
  await ok(ann, 'PUT', `/modules/${secret}/privacy`, { private: true })
  await ok(ann, 'POST', `/modules/${secret}/comments`, { text: 'Between us' })
  assert.deepEqual((await read(ann)).map((x) => x.module), [secret])
  assert.equal((await read(bob)).length, 0)
  assert.equal((await say(bob, secret, {})).status, 404)
})

test('comments follow objects into a module and back', async () => {
  const { ann } = people
  const obj = slim(clean({ id: 'wrapped', type: 'rect', x: 0, y: 0, w: 50, h: 50 })!)
  const top = await make(ann, 'Around', null, { objects: [obj] })
  const { id } = await ok(ann, 'POST', `/modules/${top}/comments`, { text: 'Follow me', object: 'wrapped' })
  await ok(ann, 'POST', `/modules/${top}/comments`, { text: 'Me too', thread: id })
  const where = async () => (await db.query('SELECT DISTINCT module_id FROM comment WHERE id = $1 OR thread_id = $1', [id])).rows.map((r) => r.module_id)
  const inner = await make(ann, 'Inside', top, { objects: [obj] })
  assert.deepEqual(await where(), [inner])
  await ok(ann, 'POST', `/modules/${inner}/trash`)
  assert.deepEqual(await where(), [top])
  await ok(ann, 'POST', `/modules/${inner}/attach`, { parentId: top })
  assert.deepEqual(await where(), [inner])
})

test('moving things between modules takes editing rights at both ends', async () => {
  const { ann, bob } = people
  await ok(ann, 'GET', '/me')
  const box = (id: string, more = {}) => ({ id, type: 'rect', x: 0, y: 0, w: 10, h: 10, z: 'a0', seed: 1, ...more })
  const a = await make(ann, 'From', null, { objects: [box('one'), box('two')] })
  const b = await make(ann, 'To')
  const kid = await make(ann, 'Kid', a)
  await share(ann, a, bob, 2)
  const { id: said } = await ok(bob, 'POST', `/modules/${a}/comments`, { object: 'one', text: 'keep me' })
  await ok(ann, 'POST', `/modules/${a}/comments`, { thread: said, text: 'sure' })
  await ok(ann, 'POST', `/modules/${a}/comments`, { object: 'two', text: 'stays' })
  const move = { from: a, ids: { one: 'uno' }, modules: [kid], assets: [] }
  assert.equal((await call(bob, 'POST', `/modules/${b}/bring`, move)).status, 404)
  await share(ann, b, bob, 1)
  assert.equal((await call(bob, 'POST', `/modules/${b}/bring`, move)).status, 403)
  await share(ann, b, bob, 2)
  // Bob may edit both, but the nested module isn't his to move. Then nothing moves.
  assert.equal((await call(bob, 'POST', `/modules/${b}/bring`, move)).status, 403)
  assert.equal((await ok(ann, 'GET', `/modules/${b}/comments`)).length, 0)

  await ok(ann, 'POST', `/modules/${b}/bring`, move)
  assert.equal((await seen(ann, kid)).parentId, b)
  const [t] = await ok(ann, 'GET', `/modules/${b}/comments`)
  assert.deepEqual([t.object, t.comments.map((c: any) => c.text)], ['uno', ['keep me', 'sure']])
  assert.deepEqual((await ok(ann, 'GET', `/modules/${a}/comments`)).map((x: any) => x.object), ['two'])
  assert.equal((await call(ann, 'POST', `/modules/${b}/bring`, move)).status, 409)
  await ok(ann, 'POST', `/modules/${a}/bring`, { from: b, ids: { uno: 'one' }, modules: [kid] })
  assert.equal((await seen(ann, kid)).parentId, a)
  assert.equal((await ok(ann, 'GET', `/modules/${a}/comments`)).length, 2)
  assert.equal((await call(ann, 'POST', `/modules/${kid}/bring`, { from: `home_${ann.id}`, modules: [a] })).status, 400)
  assert.equal((await call(ann, 'POST', `/modules/home_${ann.id}/bring`, { from: a, modules: [kid] })).status, 200)
  assert.equal((await seen(ann, kid)).parentId, null)
  assert.equal((await call(bob, 'POST', `/modules/home_${ann.id}/bring`, { from: a })).status, 404)
})

test('links: only safe addresses, copies lead to copies, and moved objects are found', async () => {
  const { ann, bob, dan } = people
  const href = (v: unknown) => clean({ id: 'x', type: 'rect', x: 0, y: 0, w: 1, h: 1, href: v })!.href
  assert.equal(href('https://www.google.com/'), 'https://www.google.com/')
  assert.equal(href('/m/abc/o/p:def'), '/m/abc/o/p:def')
  for (const bad of ['javascript:alert(1)', 'data:text/html,hi', ' java\nscript:alert(1)', '//evil.example', '/api/auth/sign-out', '/m/a/../b', 'file:///etc', 7]) assert.equal(href(bad), null, String(bad))

  const box = (id: string, more = {}) => ({ id, type: 'rect', x: 0, y: 0, w: 10, h: 10, z: 'a0', seed: 1, ...more })
  const a = await make(ann, 'Linked', null, { objects: [box('one')] })
  const kid = await make(ann, 'Linked kid', a, { objects: [box('up', { href: `/m/${a}/o/one` }), box('away', { href: '/m/elsewhere' })] })
  const copy = await ok(ann, 'GET', `/modules/${(await ok(ann, 'POST', `/modules/${a}/duplicate`, { parentId: null })).id}/export`)
  const inner = copy.root.modules[0]
  assert.notEqual(inner.id, kid)
  assert.deepEqual(Object.fromEntries(inner.objects.map((o: any) => [o.id, o.href])), { up: `/m/${copy.root.id}/o/one`, away: '/m/elsewhere' })

  // A snapshot's links lead inside the snapshot, and that alone is not a change.
  const { id: snap } = await ok(ann, 'POST', `/modules/${a}/snapshot`)
  assert.equal((await ok(ann, 'GET', `/modules/${snap}/timeline`)).outgoing, 0)

  const b = await make(ann, 'Next door', null, { objects: [box('uno')] })
  await ok(ann, 'POST', `/modules/${b}/bring`, { from: a, ids: { one: 'uno' } })
  const where = `/where?module=${a}&object=one`
  assert.deepEqual(await ok(ann, 'GET', where), { module: b, object: 'uno' })
  assert.equal((await call(dan, 'GET', where)).status, 404)
  await share(ann, a, bob, 2)
  assert.equal((await call(bob, 'GET', where)).status, 404, 'knowing the old place says nothing about the new one')
  await ok(ann, 'POST', `/modules/${a}/bring`, { from: b, ids: { uno: 'one' } })
  assert.deepEqual(await ok(bob, 'GET', where), { module: a, object: 'one' })
  assert.deepEqual(await ok(ann, 'GET', `/where?module=${b}&object=uno`), { module: a, object: 'one' })
})

test('before a module moves, it is clear who will and won’t see it', async () => {
  const { ann, bob, cat } = people
  const a = await make(ann, 'Bobs view')
  const b = await make(ann, 'Cats view')
  const kid = await make(ann, 'Wanderer', a)
  await share(ann, a, bob, 1)
  await share(ann, b, cat, 1)
  const check = (who: Person, to: string, m = kid) => call(who, 'POST', `/modules/${to}/bring/check`, { modules: [m] })
  assert.deepEqual((await check(ann, b)).body, { gain: ['cat'], lose: ['bob'], link: { gain: false, lose: false } })
  assert.equal((await seen(ann, kid)).parentId, a, 'asking moves nothing')
  assert.equal((await check(cat, b)).status, 403)
  await ok(ann, 'PUT', `/modules/${kid}/privacy`, { private: true })
  assert.deepEqual((await check(ann, b)).body, { gain: [], lose: [], link: { gain: false, lose: false } }, 'private stays private')
})

test('hiding a conversation is personal, and quiet', async () => {
  const { ann, bob } = people
  const m = await make(ann, 'Noisy')
  await share(ann, m, bob, 2)
  const { id } = await ok(ann, 'POST', `/modules/${m}/comments`, { text: 'First' })
  await ok(bob, 'POST', `/modules/${m}/comments`, { text: 'Second', thread: id })
  const hidden = async (who: Person) => (await ok(who, 'GET', `/modules/${m}/comments`))[0].hidden
  await ok(ann, 'GET', '/notices')
  await ok(ann, 'PUT', '/comments/hidden', { ids: [id], hidden: true })
  assert.deepEqual([await hidden(ann), await hidden(bob)], [true, false])
  await ok(bob, 'POST', `/modules/${m}/comments`, { text: 'Third', thread: id })
  assert.equal((await ok(ann, 'GET', '/notices')).length, 0)
  await ok(ann, 'PUT', '/comments/hidden', { ids: [id], hidden: false })
  assert.equal(await hidden(ann), false)
  assert.equal((await call(people.cat, 'PUT', '/comments/hidden', { ids: [id], hidden: true })).status, 404)
})

test('deactivated people lose their session', async () => {
  const { admin, dan } = people
  const me = await ok(admin, 'GET', '/me')
  assert.equal((await call(admin, 'PATCH', `/admin/users/${me.id}`, { off: true })).status, 400)
  await ok(admin, 'PATCH', `/admin/users/${dan.id}`, { off: true })
  assert.equal((await call(dan, 'GET', '/tree')).status, 401)
  const { storage } = await ok(admin, 'GET', '/admin/stats')
  assert.ok(storage.drawings > 0 && storage.pictures > 0 && storage.history > 0)
  assert.ok(storage.total > storage.drawings + storage.pictures + storage.history)
  assert.equal(storage.days.length, 1)
})

test('two people can fill in different cells of one table at the same time', () => {
  const raw = { id: 't', type: 'table', w: 10, h: 10, 'r:one': ['a0', 0, true], 'r:two': ['a1', 40, false], 'c:a': ['a0', 90, false], 'c:b': ['a1', 1e9, 'yes'], 'x:one:a': 'Name', 'x:gone:a': 'lost', 'x:two:b': 7, 'r:bad id': ['a0', 0, false] }
  const o = clean(raw)!
  assert.deepEqual(Object.keys(slim(o)).filter((k) => k[1] === ':').sort(), ['c:a', 'c:b', 'r:one', 'r:two', 'x:one:a'])
  assert.deepEqual(o['c:b'], ['a1', 4000, false])
  assert.equal(clean({ id: 't', type: 'table' }), null)

  const [ann, bob] = [new Y.Doc(), new Y.Doc()]
  ann.getMap('objects').set('t', new Y.Map(Object.entries(slim(o))))
  Y.applyUpdate(bob, Y.encodeStateAsUpdate(ann))
  const table = (d: Y.Doc) => d.getMap<Y.Map<unknown>>('objects').get('t')!
  table(ann).set('x:two:a', 'from Ann')
  table(bob).set('x:two:b', 'from Bob')
  table(bob).set('r:one', ['a0', 60, true])
  Y.applyUpdate(bob, Y.encodeStateAsUpdate(ann))
  Y.applyUpdate(ann, Y.encodeStateAsUpdate(bob))
  const both = clean({ ...table(ann).toJSON(), id: 't' })!
  assert.deepEqual([both['x:two:a'], both['x:two:b'], both['r:one']], ['from Ann', 'from Bob', ['a0', 60, true]])
  assert.deepEqual(both, clean({ ...table(bob).toJSON(), id: 't' }))
})

/** Go through Google as this person. Returns where they end up, and their session if they got in. */
async function viaGoogle(as: Record<string, unknown>, to?: string) {
  visitor = as
  const start = await call(null, 'POST', '/auth/sign-in/social', { to })
  assert.equal(start.status, 200)
  const url = new URL(start.body.url)
  assert.equal(url.host, 'accounts.google.com')
  assert.equal(url.searchParams.get('redirect_uri'), 'http://localhost/api/auth/callback/google')
  const r = await call({ id: '', cookie: cookies(start.res) }, 'GET', `/auth/callback/google?code=abc&state=${url.searchParams.get('state')}`)
  assert.equal(r.status, 302)
  return { at: String(r.res.headers.location), cookie: cookies(r.res) }
}
const meOf = async (cookie: string) => (await ok({ id: '', cookie }, 'GET', '/me')) as any

test('Google opens the account with the same address, if Google vouches for it', async () => {
  assert.deepEqual(await ok(null, 'GET', '/door'), { google: true, source: 'https://github.com/v4rm4n/rift' })
  const ann = { sub: '41', name: 'Ann at Google', email: 'Ann@test.dev', email_verified: true, hd: 'test.dev' }
  // Unconfirmed, or a personal Google account opened under someone's work address.
  for (const no of [{ ...ann, email_verified: false }, { ...ann, hd: undefined }]) {
    const r = await viaGoogle(no)
    assert.match(r.at, /^\/login\?error=/)
    assert.equal(await meOf(r.cookie), null)
  }
  const yes = await viaGoogle(ann, '/m/somewhere')
  assert.equal(yes.at, '/m/somewhere')
  const me = await meOf(yes.cookie)
  assert.equal(me.id, people.ann.id)
  assert.equal(me.name, 'ann')
  assert.equal(me.password, true)
  // From here on it is the Google account that counts, whatever its address becomes.
  assert.equal((await meOf((await viaGoogle({ ...ann, email: 'moved@test.dev' })).cookie)).id, people.ann.id)
  // Nothing Google handed over is kept.
  const kept = await db.query(`SELECT * FROM account WHERE "providerId" = 'google'`)
  assert.equal(kept.rows.length, 1)
  assert.equal(kept.rows[0].idToken ?? kept.rows[0].accessToken ?? null, null)
  // Never sent anywhere but Rift's own pages.
  assert.equal((await viaGoogle(ann, 'https://evil.dev')).at, '/')
  assert.equal((await viaGoogle(ann, '//evil.dev/m/')).at, '/')
})

test('new people get in through Google only from an allowed Workspace', async () => {
  const who = (n: number, email: string, hd?: string, more = {}) => ({ sub: String(n), name: `New ${n}`, email, email_verified: true, hd, ...more })
  for (const stranger of [who(50, 'x@else.dev', 'else.dev'), who(51, 'y@crew.dev'), who(52, 'z@gmail.com'), who(53, 'w@crew.dev', 'evil.dev'), who(54, 'q@crew.dev', 'crew.dev', { email_verified: false })]) {
    const r = await viaGoogle(stranger)
    assert.match(r.at, /^\/login\?error=(not_invited|email_not_verified)/)
    assert.equal(await meOf(r.cookie), null)
    assert.equal((await db.query('SELECT 1 FROM "user" WHERE email = $1', [stranger.email])).rows.length, 0)
  }
  const dora = await meOf((await viaGoogle(who(60, 'dora@crew.dev', 'crew.dev'))).cookie)
  assert.equal(dora.name, 'New 60')
  assert.equal(dora.admin, false)
  assert.equal(dora.password, false)
  assert.ok(dora.home)

  // An admin can still help them to a password, and close the account for Google too.
  mails.length = 0
  assert.deepEqual(await ok(people.admin, 'POST', `/admin/users/${dora.id}/password`), { sentTo: 'dora@crew.dev' })
  await ok(null, 'POST', `/reset/${/\/reset\/([\w-]+)/.exec(mails[0].raw)![1]}`, { password: 'dora-password' })
  assert.equal((await signIn('dora@crew.dev', 'dora-password')).id, dora.id)
  await ok(people.admin, 'PATCH', `/admin/users/${dora.id}`, { off: true })
  const shut = await viaGoogle(who(60, 'dora@crew.dev', 'crew.dev'))
  assert.match(shut.at, /error=BANNED_USER/)
  assert.equal(await meOf(shut.cookie), null)
})

test('links can’t be guessed by trying', async () => {
  const statuses = new Set<number>()
  for (let i = 0; i < 70; i++) statuses.add((await app.inject({ url: `/api/${['reset', 'invites'][i % 2]}/guess${i}`, remoteAddress: '10.9.9.9' })).statusCode)
  assert.deepEqual([...statuses], [404, 429])
})

test('a password reset reaches the person, never the admin', async () => {
  const { admin, cat } = people
  mails.length = 0
  const answer = await ok(admin, 'POST', `/admin/users/${cat.id}/password`)
  assert.deepEqual(answer, { sentTo: 'cat@test.dev' })
  const token = /\/reset\/([\w-]+)/.exec(mails[0].raw)![1]
  assert.ok(!JSON.stringify(await ok(admin, 'GET', '/admin/stats')).includes(token))
  assert.equal((await db.query('SELECT 1 FROM password_reset WHERE hash = $1', [token])).rowCount, 0)
  await ok(cat, 'GET', '/tree') // nothing has changed for them yet
  await signIn('cat@test.dev', 'cat-password')

  assert.equal((await ok(null, 'GET', `/reset/${token}`)).email, 'cat@test.dev')
  assert.equal((await call(null, 'POST', `/reset/${token}`, { password: 'short' })).status, 400)
  const { res } = await call(null, 'POST', `/reset/${token}`, { password: 'cats-own-password' })
  assert.equal(res.statusCode, 200)
  assert.equal((await call(null, 'POST', `/reset/${token}`, { password: 'once-more-please' })).status, 404)
  assert.equal((await call(cat, 'GET', '/tree')).status, 401, 'other sessions end')
  cat.cookie = cookies(res)
  await ok(cat, 'GET', '/tree')
  assert.equal((await call(cat, 'POST', '/password', { password: 'no-longer-asked' })).status, 400)
  mails.length = 0
})

test('admins can’t take modules, and when someone leaves only their own choice counts', async () => {
  const { admin, ann, bob, cat } = people
  const newcomer = async (n: string) => {
    const { password } = await ok(admin, 'POST', '/admin/users', { name: n, email: `${n}@test.dev` })
    const { res } = await call(await signIn(`${n}@test.dev`, password), 'POST', '/password', { password: `${n}-password` })
    const p = await signIn(`${n}@test.dev`, `${n}-password`)
    assert.equal(res.statusCode, 200)
    await ok(p, 'GET', '/me')
    return p
  }
  let [eve, fay] = [await newcomer('eve'), await newcomer('fay')]
  const mine = await make(eve, 'Eves own')
  const nested = await make(eve, 'Eves nested', mine)
  const both = await make(eve, 'Eve and Ann')
  await share(eve, both, ann, 4)
  await share(eve, mine, bob, 2)
  const annsIn = await make(ann, 'Anns')
  await share(ann, annsIn, eve, 2)
  const inAnns = await make(eve, 'Eves, at Anns', annsIn)
  const bobsIn = await make(bob, 'Bobs, at Eves', mine)

  for (const [method, path] of [['PUT', `/admin/modules/${mine}/owners`], ['POST', `/admin/users/${eve.id}/handover`], ['GET', '/admin/modules']] as const) {
    assert.equal((await call(admin, method, path, method === 'GET' ? undefined : { users: [admin.id], user: admin.id })).status, 404)
  }
  assert.equal((await call(admin, 'PUT', `/modules/${mine}/people/${admin.id}`, { rank: 4 })).status, 404)

  // Nobody chosen: what is only hers is gone, for everyone.
  assert.deepEqual(await ok(admin, 'GET', `/admin/users/${eve.id}/leaving`), { stay: 2, pass: 0, gone: 1, chosen: false })
  const off = (p: Person, v: boolean) => ok(admin, 'PATCH', `/admin/users/${p.id}`, { off: v })
  await off(eve, true)
  assert.equal(await seen(bob, mine), undefined)
  assert.equal((await seen(bob, bobsIn)).parentId, null, 'what others made in there stays theirs')
  assert.equal((await seen(ann, both)).rank, 4)
  assert.deepEqual([(await seen(ann, inAnns)).rank, (await seen(ann, inAnns)).canDelete], [4, true])
  assert.equal((await ok(ann, 'GET', '/trash')).some((t: any) => t.id === mine), false)

  // Back in time, everything is.
  await off(eve, false)
  eve = await signIn('eve@test.dev', 'eve-password')
  assert.deepEqual([(await seen(eve, mine)).rank, (await seen(eve, nested)).parentId, (await seen(bob, bobsIn)).parentId], [4, mine, mine])
  assert.deepEqual([(await seen(eve, inAnns)).rank, (await seen(ann, inAnns)).rank], [4, 4])

  // Someone chosen gets it, and shares it again if she returns.
  assert.equal((await call(eve, 'PUT', '/heir', { to: eve.id })).status, 400)
  await ok(eve, 'PUT', '/heir', { to: fay.id })
  assert.deepEqual(await ok(admin, 'GET', `/admin/users/${eve.id}/leaving`), { stay: 2, pass: 1, gone: 0, chosen: true })
  await off(eve, true)
  assert.deepEqual([(await seen(fay, mine)).rank, (await seen(fay, nested)).rank], [4, 4])
  assert.match((await ok(fay, 'GET', '/notices'))[0].text, /eve’s account was deactivated.*Eves own/)
  await off(eve, false)
  eve = await signIn('eve@test.dev', 'eve-password')
  assert.deepEqual([(await seen(eve, mine)).rank, (await seen(fay, mine)).rank], [4, 4])

  // A choice that is itself deactivated counts as none, and after 30 days gone is gone.
  const last = await make(eve, 'Eves last')
  await share(eve, last, cat, 1)
  await off(fay, true)
  await off(eve, true)
  assert.equal(await seen(cat, last), undefined)
  const { tidy } = await import('../server/people.ts')
  await tidy()
  const there = async (id: string) => (await db.query('SELECT 1 FROM module WHERE id = $1', [id])).rowCount
  assert.equal(await there(last), 1)
  await db.query(`UPDATE module SET gone_at = now() - interval '31 days' WHERE gone_with = $1`, [eve.id])
  await tidy()
  assert.deepEqual([await there(last), await there(mine), await there(bobsIn), await there(both)], [0, 0, 1, 1])
  assert.equal((await seen(bob, bobsIn)).parentId, null)
})

test('Google is offered only where it can send people back', async () => {
  const at = async (host: string) => {
    const door = await app.inject({ url: '/api/door', headers: { host } })
    const start = await app.inject({ method: 'POST', url: '/api/auth/sign-in/social', headers: { host }, payload: {} })
    return [door.json().google, start.statusCode === 200 && new URL(start.json().url).searchParams.get('redirect_uri')]
  }
  assert.deepEqual(await at('localhost:3000'), [true, 'http://localhost:3000/api/auth/callback/google'])
  assert.deepEqual(await at('localhost'), [true, 'http://localhost/api/auth/callback/google'])
  assert.deepEqual(await at('192.168.1.20'), [false, false])
  assert.deepEqual(await at('localhost.evil.dev'), [false, false])
})

const invites = async () => (await ok(people.admin, 'GET', '/admin/invites')).list as { id: string; email: string; link: string; for: string | null; sentAt: number | null; problem: string | null }[]
const tokenOf = (link: string) => link.split('/invite/')[1]

test('invites go out by email, and each link lets one person in once', async () => {
  assert.equal((await call(people.ann, 'POST', '/admin/invites', { emails: 'x@else.dev' })).status, 403)
  assert.equal((await call(people.ann, 'GET', '/admin/invites')).status, 403)
  assert.match((await call(people.admin, 'POST', '/admin/invites', { emails: 'good@else.dev, not-an-address' })).body.error, /not-an-address/)
  assert.equal((await invites()).length, 0)

  const r = await ok(people.admin, 'POST', '/admin/invites', { emails: 'Ida <Ida@else.dev>, jo@else.dev\nida@else.dev; ann@test.dev  full@else.dev' })
  assert.deepEqual(r, { made: 3, known: ['ann@test.dev'], waiting: 0, unsent: 1 })
  // The same request arriving twice is one invite and one email.
  assert.deepEqual(await ok(people.admin, 'POST', '/admin/invites', { emails: 'ida@else.dev' }), { made: 1, known: [], waiting: 0, unsent: 0 })
  await db.query(`UPDATE invite SET at = at - interval '1 minute'`)
  assert.deepEqual(await ok(people.admin, 'POST', '/admin/invites', { emails: 'ida@else.dev' }), { made: 0, known: [], waiting: 1, unsent: 0 })
  const list = await invites()
  assert.match(list.find((i) => i.email === 'full@else.dev')!.problem!, /^The recipient full@else\.dev was refused\..*said: “550 mailbox full”$/)
  const ida = list.find((i) => i.email === 'ida@else.dev')!
  assert.ok(ida.sentAt && !ida.problem)
  assert.deepEqual(mails.map((m) => m.to).sort(), ['ida@else.dev', 'jo@else.dev'])
  assert.ok(mails.find((m) => m.to === 'ida@else.dev')!.raw.includes(ida.link))

  // Looking at the link, as mail scanners do, doesn't use it up. Nobody signed in is needed.
  const token = tokenOf(ida.link)
  for (let i = 0; i < 2; i++) assert.deepEqual(await ok(null, 'GET', `/invites/${token}`), { email: 'ida@else.dev', by: 'Admin' })
  assert.equal((await call(null, 'POST', `/invites/${token}`, { name: 'Ida', password: 'short' })).status, 400)
  assert.equal((await call(null, 'POST', `/invites/${token}`, { name: ' ', password: 'long-enough' })).status, 400)
  const tries = await Promise.all([1, 2, 3].map((n) => call(null, 'POST', `/invites/${token}`, { name: `Ida ${n}`, password: 'long-enough', email: 'other@else.dev', role: 'admin', admin: true })))
  assert.equal(tries.filter((t) => t.status === 200).length, 1)
  const me = await meOf(cookies(tries.find((t) => t.status === 200)!.res))
  assert.equal(me.email, 'ida@else.dev')
  assert.equal(me.admin, false)
  assert.equal((await call(null, 'GET', `/invites/${token}`)).status, 404)
  assert.ok(!(await invites()).some((i) => i.email === 'ida@else.dev'))
})

test('a refused sender, a test email, and settings that can’t work are told apart', async () => {
  assert.equal((await call(people.ann, 'POST', '/admin/mail-test', { to: 'ann@test.dev' })).status, 403)
  assert.deepEqual(await ok(people.admin, 'POST', '/admin/mail-test', { to: 'me@test.dev' }), { to: 'me@test.dev', problem: null })
  assert.equal(mails.at(-1)!.to, 'me@test.dev')
  refuseSender = '530-5.7.0 Authentication Required. For more information, go to\r\n530 5.7.0 https://example.com gsmtp'
  const { problem } = await ok(people.admin, 'POST', '/admin/mail-test', { to: 'me@test.dev' })
  refuseSender = ''
  assert.match(problem, /^The sender rift@test\.dev was refused\. Rift isn’t logged in/)
  assert.match(problem, /said: “530 5\.7\.0 Authentication Required\. For more information, go to 5\.7\.0 https:\/\/example\.com gsmtp”$/)

  const { mailSettings } = await import('../server/mail.ts')
  const good = { RIFT_SMTP_HOST: 'smtp.gmail.com', RIFT_SMTP_USER: 'support@example.com', RIFT_SMTP_PASSWORD: 'abcd efgh ijkl mnop' }
  assert.equal(mailSettings({}).problem, null)
  assert.deepEqual(mailSettings(good), { host: 'smtp.gmail.com', port: 587, user: 'support@example.com', pass: 'abcdefghijklmnop', from: { name: 'Rift', address: 'support@example.com' }, problem: null })
  assert.equal(mailSettings({ RIFT_SMTP_HOST: 'smtp-relay.gmail.com', RIFT_MAIL_FROM: 'rift@example.com' }).problem, null)
  assert.match(mailSettings({ ...good, RIFT_SMTP_USER: ' ' }).problem!, /RIFT_SMTP_USER is empty/)
  assert.match(mailSettings({ ...good, RIFT_SMTP_USER: 'support' }).problem!, /full address/)
  assert.match(mailSettings({ ...good, RIFT_SMTP_PASSWORD: '' }).problem!, /PASSWORD is empty/)
  // Only a name is fine: the account that logs in is the address.
  const from = (v: string) => mailSettings({ ...good, RIFT_MAIL_FROM: v }).from
  assert.deepEqual(from('Our Team'), { name: 'Our Team', address: 'support@example.com' })
  assert.deepEqual(from('"Team, Inc" <hi@example.com>'), { name: 'Team, Inc', address: 'hi@example.com' })
  assert.deepEqual(from('hi@example.com'), { name: 'Rift', address: 'hi@example.com' })
  assert.match(mailSettings({ RIFT_SMTP_HOST: 'mail.example.com', RIFT_MAIL_FROM: 'Our Team' }).problem!, /no address to send from/)
  assert.deepEqual(from('Our-Team support@example.com'), { name: 'Our-Team', address: 'support@example.com' })
  assert.deepEqual(from('"Our Team" support@example.com'), { name: 'Our Team', address: 'support@example.com' })
  for (const from of ['Rift <support>', 'Rift support@example', 'one@example.com two@example.com']) assert.match(mailSettings({ ...good, RIFT_MAIL_FROM: from }).problem!, /no proper email address/)
})

test('invites can be renewed and cancelled, and run out', async () => {
  const jo = async () => (await invites()).find((i) => i.email === 'jo@else.dev')!
  const first = tokenOf((await jo()).link)
  await ok(people.admin, 'POST', `/admin/invites/${(await jo()).id}`, { send: true })
  assert.equal(mails.filter((m) => m.to === 'jo@else.dev').length, 2)
  const second = tokenOf((await jo()).link)
  assert.equal((await call(null, 'GET', `/invites/${first}`)).status, 404)
  assert.equal((await call(null, 'GET', `/invites/${second}`)).status, 200)
  await db.query(`UPDATE invite SET expires_at = now() - interval '1 minute' WHERE email = 'jo@else.dev'`)
  assert.equal((await call(null, 'POST', `/invites/${second}`, { name: 'Jo', password: 'long-enough' })).status, 404)
  assert.match((await viaGoogle({ sub: '70', name: 'Jo', email: 'jo@else.dev', email_verified: true, hd: 'else.dev' })).at, /not_invited/)
  const full = (await invites()).find((i) => i.email === 'full@else.dev')!
  assert.match((await call(people.admin, 'POST', `/admin/invites/${full.id}`, { send: true })).body.error, /refused/)
  await ok(people.admin, 'DELETE', `/admin/invites/${full.id}`)
  assert.equal((await call(null, 'GET', `/invites/${tokenOf(full.link)}`)).status, 404)
})

test('an invite lets someone in through Google from outside the allowed Workspaces', async () => {
  await ok(people.admin, 'POST', '/admin/invites', { emails: 'kim@else.dev, lee@gmail.com', admin: true })
  const as = (n: number, email: string, hd?: string) => ({ sub: String(n), name: 'Kim', email, email_verified: true, hd })
  // Only the address that was invited, and only if Google vouches for it.
  assert.match((await viaGoogle(as(80, 'kim@else.dev'))).at, /error=email_not_verified/)
  assert.match((await viaGoogle(as(81, 'kimmy@else.dev', 'else.dev'))).at, /error=not_invited/)
  const kim = await meOf((await viaGoogle(as(82, 'Kim@else.dev', 'else.dev'))).cookie)
  assert.equal(kim.email, 'kim@else.dev')
  assert.equal(kim.admin, true)
  assert.equal((await meOf((await viaGoogle(as(83, 'lee@gmail.com'))).cookie)).email, 'lee@gmail.com')
  assert.ok(!(await invites()).some((i) => /kim|lee/.test(i.email)))
})

test('other ways around the sign-in stay shut', async () => {
  // A made-up callback, one without the cookie it started with, and an identity token sent by hand.
  const end = async (state: string) => String((await call(null, 'GET', `/auth/callback/google?code=abc&state=${state}`)).res.headers.location)
  assert.match(await end('made-up'), /^\/login\?error=/)
  const by = await call(null, 'POST', '/auth/sign-in/social', { provider: 'github', idToken: { token: 'x' } })
  assert.equal(new URL(by.body.url).host, 'accounts.google.com')
  assert.match(await end(new URL(by.body.url).searchParams.get('state')!), /^\/login\?error=/)
  assert.equal((await call(null, 'POST', '/auth/callback/google', { code: 'abc' })).status, 404)
  assert.equal((await call(null, 'GET', '/auth/callback/gitlab?code=abc')).status, 404)
  assert.equal((await call(null, 'POST', '/auth/link-social', { provider: 'google' })).status, 404)
})

test('damaged objects are repaired or dropped', () => {
  assert.equal(clean({ id: 'x', type: 'script' }), null)
  const o = clean({ id: 'x', type: 'rect', x: NaN, w: -5, stroke: 'url(evil)', opacity: 900 })!
  assert.deepEqual([o.x, o.w, o.stroke, o.opacity], [0, 5, 'ink', 100])
  assert.equal(clean({ ...slim(o), id: 'x' })!.w, 5)
})

test('members ask for people to be invited, admins decide, and the invite speaks for whoever asked', async () => {
  const { ann, bob, admin } = people
  const asks = async (who: Person) => (await ok(who, 'GET', '/invite-asks')) as any[]
  const queue = async () => (await ok(admin, 'GET', '/admin/invites')).asks as any[]
  await Promise.all([ann, bob, admin].map((p) => ok(p, 'GET', '/notices')))
  assert.match((await call(ann, 'POST', '/invite-asks', { emails: 'nope' })).body.error, /nope/)
  assert.deepEqual(await ok(ann, 'POST', '/invite-asks', { emails: 'Mia@else.dev, ned@else.dev ann@test.dev', note: 'our designers' }), { asked: 2, known: ['ann@test.dev'], invited: 0, waiting: 0 })
  assert.deepEqual(await ok(ann, 'POST', '/invite-asks', { emails: 'mia@else.dev' }), { asked: 0, known: [], invited: 0, waiting: 1 })
  await ok(bob, 'POST', '/invite-asks', { emails: 'mia@else.dev, ola@else.dev' })
  // Nothing goes out until an admin says so, and only admins can.
  assert.equal(mails.filter((m) => m.to === 'mia@else.dev').length, 0)
  assert.equal((await call(ann, 'POST', '/admin/invite-asks', { ids: (await asks(ann)).map((a) => a.id), approve: true })).status, 403)
  assert.equal((await ok(admin, 'GET', '/shares')).asks, 4)
  assert.equal((await ok(ann, 'GET', '/shares')).asks, 0)
  const told = (await ok(admin, 'GET', '/notices')).map((n: any) => n.text)
  assert.match(told[0], /^ann would like to have (mia|ned)@else\.dev and (mia|ned)@else\.dev invited\.$/)
  assert.equal(told.length, 2)

  const list = await queue()
  assert.equal(list.find((a) => a.email === 'ned@else.dev').note, 'our designers')
  const pick = (email: string) => list.filter((a) => a.email === email).map((a) => a.id)
  assert.deepEqual(await ok(admin, 'POST', '/admin/invite-asks', { ids: pick('mia@else.dev'), approve: true }), { made: 1, unsent: 0 })
  const mail = mails.filter((m) => m.to === 'mia@else.dev')
  assert.equal(mail.length, 1)
  assert.match(mail[0].raw, /Subject: ann invited you to Rift/)
  assert.match(mail[0].raw, /cid:logo@rift/)
  assert.match(mail[0].raw, /Content-I[dD]: <logo@rift>/)
  assert.match((await ok(ann, 'GET', '/notices'))[0].text, /invited mia@else\.dev for you/)
  assert.match((await ok(bob, 'GET', '/notices'))[0].text, /invited mia@else\.dev for you/)
  await ok(admin, 'POST', '/admin/invite-asks', { ids: pick('ned@else.dev'), approve: false })
  assert.equal((await call(admin, 'POST', '/admin/invite-asks', { ids: pick('ned@else.dev'), approve: true })).status, 409)
  const state = async (who: Person, email: string) => (await asks(who)).find((a) => a.email === email)?.state
  assert.deepEqual([await state(ann, 'mia@else.dev'), await state(ann, 'ned@else.dev'), await state(bob, 'ola@else.dev')], ['invited', 'declined', 'open'])

  // Inviting someone directly settles the request too, and joining shows.
  await ok(admin, 'POST', '/admin/invites', { emails: 'ola@else.dev' })
  assert.equal((await queue()).length, 0)
  const mia = (await invites()).find((i) => i.email === 'mia@else.dev')!
  assert.equal(mia.for, 'ann')
  assert.equal((await ok(null as any, 'GET', `/invites/${tokenOf(mia.link)}`)).by, 'ann')
  await ok(null as any, 'POST', `/invites/${tokenOf(mia.link)}`, { name: 'Mia', password: 'mia-password' })
  assert.equal(await state(ann, 'mia@else.dev'), 'joined')
  // A declined request can be made again, and withdrawn, but only by whoever made it.
  assert.equal((await ok(ann, 'POST', '/invite-asks', { emails: 'ned@else.dev' })).asked, 1)
  const [ned] = await queue()
  await ok(bob, 'DELETE', `/invite-asks/${ned.id}`)
  assert.equal((await queue()).length, 1)
  await ok(ann, 'DELETE', `/invite-asks/${ned.id}`)
  assert.equal((await queue()).length, 0)
})

/** Someone without a past in the other tests. */
async function newcomer(name: string): Promise<Person> {
  const { password } = await ok(people.admin, 'POST', '/admin/users', { name, email: `${name}@test.dev` })
  const first = await signIn(`${name}@test.dev`, password)
  return { id: first.id, cookie: cookies((await call(first, 'POST', '/password', { password: `${name}-password` })).res) }
}
/** One note and one checklist in a new module, and a way to look at someone's tasks there. */
async function work(who: Person, title: string, parentId: string | null = null) {
  const id = await make(who, title, parentId, { objects: [
    { id: 'n1', type: 'note', x: 0, y: 0, w: 100, h: 100, text: 'Write the plan\nand more' },
    { id: 'n2', type: 'note', x: 200, y: 0, w: 100, h: 100, text: 'Check the plan' },
    { id: 'l1', type: 'list', x: 0, y: 200, w: 200, h: 100, 'c:a': ['a0', 200, false], 'r:one': ['a0', 0, false], 'x:one:a': 'Tent', 'r:two': ['a1', 0, true], 'x:two:a': 'Stove' },
  ] })
  return { id, tasks: async (p: Person) => (await ok(p, 'GET', `/tasks?module=${id}`)) as any[] }
}
const notices = async (p: Person) => (await ok(p, 'GET', '/notices')).map((n: any) => n.text) as string[]
const quiet = async (...who: Person[]) => { for (const p of who) await notices(p) }
const eventually = async (fn: () => Promise<boolean>, what: string) => {
  for (let i = 0; i < 60; i++) { if (await fn()) return; await new Promise((r) => setTimeout(r, 100)) }
  assert.fail(what)
}

test('a task is seen by whoever can open its module, and changed by contributors and up', async () => {
  const { ann, bob, cat } = people
  const dan = await newcomer('dora')
  const w = await work(ann, 'Work')
  await share(ann, w.id, bob, 2)
  await share(ann, w.id, cat, 1)
  const { id } = await ok(ann, 'POST', '/tasks', { module: w.id, object: 'n1' })
  assert.equal((await ok(ann, 'POST', '/tasks', { module: w.id, object: 'n1' })).id, id, 'an object is one task at most')
  assert.deepEqual((await w.tasks(cat)).map((t) => [t.title, t.state]), [['Write the plan', 'todo']])
  assert.deepEqual(await w.tasks(dan), [])
  assert.equal((await call(dan, 'GET', `/tasks/${id}`)).status, 404)
  assert.equal((await call(dan, 'PATCH', `/tasks/${id}`, { state: 'done' })).status, 404)
  assert.equal((await call(cat, 'PATCH', `/tasks/${id}`, { state: 'done' })).status, 403)
  assert.equal((await call(ann, 'PATCH', `/tasks/${id}`, { who: cat.id })).status, 400, 'a spectator can’t be given work')
  assert.equal((await call(ann, 'PATCH', `/tasks/${id}`, { who: dan.id })).status, 400)
  assert.deepEqual((await ok(ann, 'GET', `/modules/${w.id}/able`)).map((p: any) => p.name), ['ann', 'bob'])
  assert.equal((await call(bob, 'DELETE', `/tasks/${id}`)).status, 403, 'someone else made it')
  await ok(ann, 'DELETE', `/tasks/${id}`)
  assert.equal((await objectsOf(ann, w.id)).length, 3, 'what is on the canvas stays')
})

test('a task without words gets a name of its own, and keeps it until there are some', async () => {
  const { ann } = people
  const id = await make(ann, 'Wordless', null, { objects: ['a', 'b'].map((o, i) => ({ id: o, type: 'rect', x: i * 200, y: 0, w: 100, h: 100, text: '' })) })
  const titles = async () => ((await ok(ann, 'GET', `/tasks?module=${id}`)) as any[]).map((t) => t.title).sort()
  for (const object of ['a', 'b']) await ok(ann, 'POST', '/tasks', { module: id, object })
  const first = await titles()
  for (const t of first) assert.match(t, /^[A-Z][a-z]+ [A-Z][a-z]+/)
  assert.notEqual(first[0], first[1])
  await ok(ann, 'POST', '/tasks', { module: id, object: 'a' })
  assert.deepEqual(await titles(), first, 'it stays the same')
})

test('giving, passing on and handing back keep a history and tell the people concerned', async () => {
  const { ann, bob, cat } = people
  const w = await work(ann, 'Hand over')
  await share(ann, w.id, bob, 2)
  await share(ann, w.id, cat, 2)
  await quiet(ann, bob, cat)
  const { id } = await ok(ann, 'POST', '/tasks', { module: w.id, object: 'n1', who: bob.id, due: '2030-03-04' })
  assert.deepEqual(await notices(bob), ['ann gave you “Write the plan”, for Mon 4 Mar.'])
  const seenBy = async (p: Person) => (await w.tasks(p)).find((t) => t.id === id)
  assert.equal((await seenBy(bob)).fresh, true)
  assert.equal((await seenBy(ann)).fresh, false, 'nobody else can tell whether bob took it in')
  assert.equal((await seenBy(ann)).following, true)
  await ok(bob, 'PUT', `/tasks/${id}/mine`, {})
  await ok(bob, 'PUT', '/task-order', { ids: ['nonsense', id] })
  await ok(ann, 'PUT', '/task-order', { ids: [id] })
  assert.equal((await seenBy(bob)).fresh, false)
  assert.equal((await seenBy(bob)).place, 2)
  assert.equal((await seenBy(ann)).place, null)
  assert.equal((await call(ann, 'PUT', `/tasks/${id}/mine`, {})).status, 403)

  await ok(bob, 'PATCH', `/tasks/${id}`, { who: cat.id, note: 'You know this better' })
  assert.match((await notices(cat))[0], /bob gave you “Write the plan”.*: You know this better/)
  await quiet(bob)
  await ok(cat, 'POST', `/tasks/${id}/back`, { note: 'No time this week' })
  assert.deepEqual(await notices(bob), ['cat handed “Write the plan” back: No time this week'])
  assert.equal((await seenBy(ann)).who.name, 'bob')
  await ok(ann, 'PATCH', `/tasks/${id}`, { who: ann.id })
  assert.deepEqual(await notices(bob), ['ann moved “Write the plan” from you to themselves.'])
  const { log } = await ok(ann, 'GET', `/tasks/${id}`)
  assert.deepEqual(log.map((l: any) => [l.what, l.was, l.now]).reverse(), [['made', null, null], ['due', null, '2030-03-04'], ['who', null, 'bob'], ['who', 'bob', 'cat'], ['back', 'cat', 'bob'], ['who', 'bob', 'ann']])
})

test('several people get a part each, and the whole asks to be finished when they are done', async () => {
  const { ann, bob, cat } = people
  const w = await work(ann, 'Together')
  await share(ann, w.id, bob, 2)
  await share(ann, w.id, cat, 2)
  const { id } = await ok(ann, 'POST', '/tasks', { module: w.id, object: 'n1' })
  await ok(ann, 'POST', `/tasks/${id}/split`, { who: [bob.id, cat.id] })
  const parts = (await w.tasks(ann)).filter((t) => t.parent === id)
  assert.deepEqual(parts.map((t) => t.who.name).sort(), ['bob', 'cat'])
  assert.equal((await call(ann, 'POST', `/tasks/${parts[0].id}/split`, { who: [bob.id, cat.id] })).status, 400)
  await quiet(ann)
  await ok(bob, 'PATCH', `/tasks/${parts.find((t) => t.who.name === 'bob').id}`, { state: 'done' })
  assert.equal((await w.tasks(ann)).find((t) => t.id === id).state, 'doing')
  await ok(cat, 'PATCH', `/tasks/${parts.find((t) => t.who.name === 'cat').id}`, { state: 'done' })
  assert.ok((await notices(ann)).includes('Every step of “Write the plan” is done. Is it finished?'))
  assert.equal((await w.tasks(ann)).find((t) => t.id === id).state, 'doing', 'a person has the last word')
})

test('a linked task that comes after another is announced when its turn comes, and dates move along', async () => {
  const { ann, bob } = people
  const w = await work(ann, 'In order')
  await share(ann, w.id, bob, 2)
  const a = (await ok(ann, 'POST', '/tasks', { module: w.id, object: 'n1', due: '2030-01-10' })).id
  const b = (await ok(ann, 'POST', '/tasks', { module: w.id, object: 'n2', due: '2030-01-15', who: bob.id })).id
  const link = (t: string, link: string, as: string | null) => call(ann, 'PATCH', `/tasks/${t}`, { link, as })
  assert.equal((await link(b, a, 'link')).status, 200)
  assert.deepEqual((await w.tasks(ann)).map((t) => [t.links, t.waits]), [[[b], []], [[a], []]], 'a plain link shows on both sides')
  assert.equal((await link(b, a, 'after')).status, 200)
  assert.deepEqual((await w.tasks(ann)).map((t) => [t.links, t.waits]), [[[], [{ id: b, done: false }]], [[], []]], 'and becomes an order')
  assert.equal((await link(b, a, 'first')).status, 200)
  assert.deepEqual((await w.tasks(ann)).map((t) => t.waits), [[], [{ id: a, done: false }]], 'which can be turned round')
  const m = (await ok(ann, 'POST', '/tasks', { module: w.id })).id
  assert.equal((await link(m, b, 'first')).status, 200)
  assert.equal((await link(a, m, 'first')).status, 400, 'no going round in circles')
  assert.equal((await link(a, m, 'link')).status, 200)
  assert.equal((await link(a, m, 'first')).status, 400)
  assert.deepEqual((await w.tasks(ann)).find((t) => t.id === a).links, [m], 'a refused change leaves the link as it was')
  assert.equal((await link(a, a, 'link')).status, 400)
  assert.equal((await link(a, m, 'x')).status, 400)
  assert.equal((await link(a, m, null)).status, 200)
  await ok(ann, 'DELETE', `/tasks/${m}`)
  await quiet(bob)
  await ok(ann, 'PATCH', `/tasks/${a}`, { due: '2030-01-13', also: [b] })
  const now = await w.tasks(bob)
  assert.deepEqual(now.map((t) => t.due), ['2030-01-13', '2030-01-18'])
  assert.deepEqual(await notices(bob), ['ann moved “Check the plan” to Fri 18 Jan, along with “Write the plan”.'])
  assert.equal((await ok(ann, 'GET', `/tasks/${b}`)).first, '2030-01-15')
  assert.equal((await call(ann, 'PATCH', `/tasks/${a}`, { due: '2030-02-31' })).status, 400)
  await ok(ann, 'PATCH', `/tasks/${a}`, { state: 'done' })
  assert.deepEqual(await notices(bob), ['Your turn: “Write the plan” is done, so “Check the plan” can start.'])
})

test('what is said about a task reaches whoever works on it, and shows in one list', async () => {
  const { ann, bob, cat } = people
  const w = await work(ann, 'Talking')
  await share(ann, w.id, bob, 2)
  const id = (await ok(ann, 'POST', '/tasks', { module: w.id, object: 'n1', who: bob.id })).id
  await quiet(bob)
  const c = (await ok(ann, 'POST', `/modules/${w.id}/comments`, { object: 'n1', text: 'How is it going?' })).id
  assert.equal((await notices(bob)).length, 1, 'the one who has it hears the first word')
  await ok(bob, 'POST', `/modules/${w.id}/comments`, { thread: c, text: 'Nearly there' })
  assert.equal((await w.tasks(ann)).find((t) => t.id === id).said, 2)
  const all = await ok(ann, 'GET', `/comments?module=${w.id}`)
  assert.deepEqual(all.map((t: any) => [t.id, t.title, t.comments.length]), [[c, 'Write the plan', 2]])
  assert.ok((await ok(bob, 'GET', '/comments')).some((t: any) => t.id === c))
  assert.deepEqual(await ok(cat, 'GET', `/comments?module=${w.id}`), [], 'only from modules one can open')
  await ok(ann, 'PATCH', `/comments/${c}`, { resolved: true })
  assert.equal((await w.tasks(ann)).find((t) => t.id === id).said, 0)
})

test('a checklist and its steps stay in step, both ways', async () => {
  const { ann } = people
  const w = await work(ann, 'Packing')
  const { id } = await ok(ann, 'POST', '/tasks', { module: w.id, object: 'l1' })
  const steps = async () => (await w.tasks(ann)).filter((t) => t.parent === id)
  assert.deepEqual((await steps()).map((t) => [t.title, t.state]), [['Tent', 'todo'], ['Stove', 'done']])
  const tent = (await steps())[0].id
  await ok(ann, 'PATCH', `/tasks/${tent}`, { state: 'done' })
  assert.equal((await objectsOf(ann, w.id)).find((o) => o.id === 'l1')['r:one'][2], true)
  assert.equal((await call(ann, 'DELETE', `/tasks/${tent}`)).status, 400)
  const doc = join(ann, w.id)
  await doc.synced
  const list = doc.doc.getMap('objects').get('l1') as Y.Map<unknown>
  list.set('r:one', ['a0', 0, false])
  list.set('r:three', ['a2', 0, false])
  list.set('x:three:a', 'Map')
  await eventually(async () => (await steps()).map((t) => `${t.title} ${t.state}`).join() === 'Tent todo,Stove done,Map todo', 'the canvas leads')
  doc.doc.getMap('objects').delete('l1')
  await eventually(async () => !(await w.tasks(ann)).length, 'deleting the list takes its tasks out of sight')
  doc.leave()
})

test('losing access takes a task out of someone’s hands until they are back', async () => {
  const { ann, bob } = people
  const w = await work(ann, 'Closed')
  await share(ann, w.id, bob, 2)
  const { id } = await ok(ann, 'POST', '/tasks', { module: w.id, object: 'n1', who: bob.id })
  await quiet(ann)
  await ok(ann, 'DELETE', `/modules/${w.id}/people/${bob.id}`)
  assert.deepEqual(await w.tasks(bob), [])
  assert.equal((await call(bob, 'PATCH', `/tasks/${id}`, { state: 'done' })).status, 404)
  await eventually(async () => (await w.tasks(ann))[0].lost, 'it shows that nobody can work on it')
  assert.deepEqual(await notices(ann), ['bob can’t work on “Write the plan” any more. It needs someone else.'])
  await share(ann, w.id, bob, 2)
  await eventually(async () => !(await w.tasks(ann))[0].lost, 'and it is theirs again')
})

test('tasks go along when their objects move, and reminders come once, in the morning where someone is', async () => {
  const { ann } = people
  const bob = await newcomer('rio')
  const w = await work(ann, 'From')
  const to = await make(ann, 'To')
  const { id } = await ok(ann, 'POST', '/tasks', { module: w.id, object: 'n1' })
  await ok(ann, 'POST', '/tasks', { parent: id, title: 'First bit' })
  await ok(ann, 'POST', `/modules/${to}/bring`, { from: w.id, ids: { n1: 'n9' }, modules: [], assets: [] })
  assert.deepEqual((await ok(ann, 'GET', `/tasks?module=${to}`)).map((t: any) => [t.title, t.object]), [['Write the plan', 'n9'], ['First bit', null]])
  assert.deepEqual(await w.tasks(ann), [])

  const { clock, remind } = await import('../server/tasks.ts')
  assert.deepEqual(clock('Asia/Kolkata', new Date('2030-05-01T20:00:00Z')), { day: '2030-05-02', hour: 1 })
  await ok(bob, 'PUT', '/prefs', { theme: 'paper', zone: 'Asia/Kolkata' })
  assert.equal((await ok(bob, 'PUT', '/prefs', { theme: 'paper', zone: 'Mars/Base' })).zone, '')
  await ok(bob, 'PUT', '/prefs', { theme: 'paper', zone: 'Asia/Kolkata' })
  const own = await work(bob, 'Mine')
  await ok(bob, 'POST', '/tasks', { module: own.id, object: 'n1', who: bob.id, due: '2030-05-03' })
  await ok(bob, 'PUT', '/task-mail', { on: true })
  await quiet(bob)
  const sent = mails.length
  await remind(new Date('2030-05-01T20:00:00Z')) // still night over there
  assert.deepEqual(await notices(bob), [])
  await remind(new Date('2030-05-02T04:00:00Z'))
  await remind(new Date('2030-05-02T05:00:00Z'))
  assert.deepEqual(await notices(bob), ['“Write the plan” is due tomorrow.'])
  assert.equal(mails.length, sent, 'no email about nothing')
  await remind(new Date('2030-05-03T04:00:00Z'))
  await remind(new Date('2030-05-03T04:10:00Z'))
  assert.deepEqual(await notices(bob), [])
  assert.equal(mails.length, sent + 1)
  assert.match(mails.at(-1)!.raw, /Write the plan/)
  await remind(new Date('2030-05-04T04:00:00Z'))
  await remind(new Date('2030-05-05T04:00:00Z'))
  assert.deepEqual(await notices(bob), ['“Write the plan” is overdue.'])
})

test('a past plan can be read back: what was planned, who had it, and how it ended up', async () => {
  const { ann, bob, cat } = people
  const day = (n: number) => plusDays(new Date().toISOString().slice(0, 10), n)
  const w = await work(ann, 'Kept')
  const deep = await work(ann, 'Kept inside', w.id)
  await share(ann, w.id, bob, 2)
  const hidden = await work(ann, 'Kept private', w.id)
  await ok(ann, 'PUT', `/modules/${hidden.id}/privacy`, { private: true })
  const a = (await ok(ann, 'POST', '/tasks', { module: w.id, object: 'n1', due: day(5), who: bob.id })).id
  const b = (await ok(ann, 'POST', '/tasks', { module: deep.id, object: 'n1', due: day(6), who: ann.id })).id
  const c = (await ok(ann, 'POST', '/tasks', { module: hidden.id, object: 'n1', due: day(7) })).id
  await ok(ann, 'PATCH', `/tasks/${a}`, { due: day(40) })
  await ok(bob, 'PATCH', `/tasks/${a}`, { who: ann.id })
  await ok(ann, 'DELETE', `/tasks/${b}`)
  const plan = async (p: Person, from: string, to: string) => (await ok(p, 'GET', `/plan?from=${from}&to=${to}&module=${w.id}`))
  const span = (await plan(ann, day(-3), day(20))).tasks
  assert.deepEqual(span.map((t: any) => t.id), [a, b, c])
  assert.deepEqual([span[0].due, span[0].who.name, span[0].now.due, span[0].now.who.name], [day(5), 'bob', day(40), 'ann'])
  assert.equal(span[1].now.gone, true, 'dropping a task doesn’t drop it from the record')
  assert.deepEqual((await plan(bob, day(-3), day(20))).tasks.map((t: any) => t.id), [a, b], 'the record keeps to the same walls')
  assert.equal((await call(cat, 'GET', `/plan?from=${day(-3)}&to=${day(20)}&module=${w.id}`)).body.tasks.length, 0)
  assert.deepEqual((await plan(ann, day(30), day(50))).tasks.map((t: any) => [t.id, t.who.name]), [[a, 'ann']])
  assert.deepEqual((await plan(ann, day(3), day(8))).tasks.map((t: any) => t.id), [b, c], 'what left before a period began was never part of it')
  const today = day(0)
  const said = (await plan(bob, today, today)).log
  assert.ok(said.some((l: any) => l.what === 'due' && l.was === day(5) && l.now === day(40) && l.by === 'ann'))
  assert.ok(!said.some((l: any) => l.task === c))
  await assert.rejects(db.query(`UPDATE task_log SET note = 'x'`), /only added to/)
  // A task made again goes on where its record stopped.
  assert.equal((await ok(ann, 'POST', '/tasks', { module: deep.id, object: 'n1' })).id, b)
  assert.deepEqual((await ok(ann, 'GET', `/tasks/${b}`)).log.map((l: any) => l.what).slice(0, 2), ['again', 'dropped'])
})

test('custom shapes from beta 8 become grouped objects wherever they are kept', async () => {
  const { ann } = people
  const art = {
    name: 'Machine', w: 100, h: 50, ratio: false, dots: [[1, 0.5, -1]],
    parts: [
      { id: 'box', type: 'rect', w: 100, h: 50, stroke: 'red' },
      { id: 'dot', type: 'ellipse', x: 80, w: 20, h: 20, pin: [1, 0] },
      { id: 'arm', type: 'link', x: 10, y: 10, w: 40, h: 0, to: { id: 'dot', u: 0.5, v: 0.5 } },
    ],
  }
  const shape = { id: 'old', type: 'shape', x: 10, y: 20, w: 200, h: 100, z: 'a1', art, stroke: 'own', fill: 'own', text: 'Pump', href: 'https://x.dev/', seed: 1 }
  const above = { id: 'top', type: 'rect', x: 0, y: 0, w: 10, h: 10, z: 'a2', seed: 1 }
  const wire = { id: 'wire', type: 'link', x: 300, y: 70, w: 10, h: 0, z: 'a3', seed: 1, from: { id: 'old', u: 1, v: 0.5 }, to: { id: 'top', u: 0.5, v: 0.5 } }
  const raw = [shape, above, wire]
  const right = (list: any[], groups: any[]) => {
    const by = (id: string) => list.find((o) => o.id === id)
    assert.deepEqual(list.map((o) => o.type), ['rect', 'ellipse', 'link', 'text', 'rect', 'link'])
    const box = by('old')
    assert.deepEqual([box.type, box.x, box.y, box.w, box.h, box.stroke, box.href], ['rect', 10, 20, 200, 100, 'red', 'https://x.dev/'])
    // What kept its size and stayed in the corner is still there.
    assert.deepEqual([list[1].x, list[1].y, list[1].w, list[1].h], [190, 20, 20, 20])
    assert.equal(list[2].to.id, list[1].id)
    assert.equal(list[3].text, 'Pump')
    assert.deepEqual(by('wire').from, { id: 'old', u: 1, v: 0.5 })
    assert.deepEqual(groups.map((g) => g.name), ['Machine'])
    assert.ok(list.slice(0, 4).every((o) => o.group === groups[0].id))
  }
  const { unshape } = await import('../shared/shapes.ts')
  const plain = unshape(raw, [])
  right(plain.objects.map((o) => clean(o)), plain.groups)
  assert.deepEqual(unshape(raw, []), plain)
  assert.equal(unshape([above], []).objects[0], above)

  // A saved canvas, and a version of it from back then
  const id = await make(ann, 'Old')
  const doc = new Y.Doc()
  doc.transact(() => { for (const { id: k, ...o } of raw) doc.getMap('objects').set(k, new Y.Map(Object.entries(o))) })
  await db.query('UPDATE module SET doc = $2 WHERE id = $1', [id, Buffer.from(Y.encodeStateAsUpdate(doc))])
  const read = async (m = id) => (await ok(ann, 'GET', `/modules/${m}/export`)).root
  const seen = await read()
  right(seen.objects.map(clean), seen.groups)
  await db.query(`INSERT INTO version(id, module_id, name, content) VALUES ('oldver', $1, 'Then', $2)`, [id, JSON.stringify({ objects: raw, groups: [], background: 'paper' })])
  const v = await ok(ann, 'GET', '/versions/oldver')
  right(v.objects.map(clean), v.groups)
  await ok(ann, 'POST', '/versions/oldver/restore')
  const back = await read()
  right(back.objects.map(clean), back.groups)
  // Opening it wrote the new form down.
  const kept = new Y.Doc()
  Y.applyUpdate(kept, (await db.query('SELECT doc FROM module WHERE id = $1', [id])).rows[0].doc)
  assert.ok([...kept.getMap<Y.Map<unknown>>('objects').values()].every((m) => m.get('type') !== 'shape'))

  // A .rift file from back then
  const file = await ok(ann, 'GET', `/modules/${id}/export`)
  const { id: made } = await ok(ann, 'POST', '/import', { ...file, root: { ...file.root, objects: raw, groups: [] } })
  const fresh = await read(made)
  right(fresh.objects.map(clean), fresh.groups)
})

test('a wrong database setting ends in one plain line that never shows the password', async () => {
  const run = async (env: Record<string, string>) => {
    const p = spawn(process.execPath, ['server/db.ts'], { cwd: new URL('..', import.meta.url), env: { PATH: process.env.PATH, ...env } })
    let said = ''
    p.stderr.on('data', (d) => { said += d })
    const [code] = await once(p, 'close')
    assert.equal(code, 1)
    assert.equal(said.trim().split('\n').length, 1, said)
    assert.match(said, /Rift can’t start/)
    assert.doesNotMatch(said, /s3cr/)
    return said
  }
  assert.match(await run({ DATABASE_URL: 'postgres://rift:s3cr/et#@db:5432/rift' }), /not a proper address/)
  assert.match(await run({ DATABASE_URL: 'postgres://s3cr#et@127.0.0.1:1/rift' }), /DATABASE_URL/)
  assert.match(await run({ PGHOST: '127.0.0.1', PGPORT: '1', PGUSER: 'rift', PGPASSWORD: 's3cr/et#@' }), /at 127\.0\.0\.1 \(ECONNREFUSED\)/)
})

/** People nobody else in these tests has touched, so what they use is known. */
async function person(name: string): Promise<Person> {
  const { password } = await ok(people.admin, 'POST', '/admin/users', { name, email: `${name}@test.dev` })
  const first = await signIn(`${name}@test.dev`, password)
  return { id: first.id, cookie: cookies((await call(first, 'POST', '/password', { password: `${name}-password` })).res) }
}
const picture = (size: number) => Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(size - 8, 7)])
const upload = (who: Person, m: string, b: Buffer) => app.inject({ method: 'POST', url: `/api/modules/${m}/assets`, headers: { cookie: who.cookie, 'content-type': 'image/png' }, payload: b })

test('limits: the usual ones at first, the closest rule wins, and new things stop where the room ends', async () => {
  const { admin } = people
  const [lia, max] = [await person('lia'), await person('max')]
  assert.deepEqual((await ok(lia, 'GET', '/usage')).limits, { storage: 2e9, picture: 10e6, video: 50e6, modules: null, links: null })
  assert.equal((await call(lia, 'GET', '/admin/usage')).status, 403)
  assert.equal((await call(lia, 'PUT', '/admin/limits', { storage: null })).status, 403)
  assert.equal((await call(admin, 'PUT', '/admin/limits', { storage: -1 })).status, 400)
  assert.equal((await call(admin, 'PUT', '/admin/limits', { picture: 99e6 })).status, 400)
  assert.equal((await call(admin, 'PUT', '/admin/limits', { video: 3e9 })).status, 400)

  const m = await make(lia, 'Lia’s secret plans')
  assert.equal((await upload(lia, m, picture(300_000))).statusCode, 200)
  const { used } = await ok(lia, 'GET', '/usage')
  assert.ok(used.bytes >= 300_000 && used.bytes < 310_000, String(used.bytes))
  assert.deepEqual([used.modules, used.links], [1, 0])

  await ok(admin, 'PUT', '/admin/limits', { storage: 500_000, modules: 2, picture: 400_000 })
  assert.equal((await upload(lia, m, picture(450_000))).statusCode, 413)
  const full = await upload(lia, m, picture(300_000))
  assert.equal(full.statusCode, 403)
  assert.match(full.json().error, /more than your 500 KB of space/)
  // A module counts for its owner, whoever adds to it.
  await share(lia, m, max, 2)
  assert.match((await upload(max, m, picture(300_000))).json().error, /owner of this module has no room/)
  // Drawing goes on.
  const live = join(lia, m)
  await live.synced
  live.doc.getMap('objects').set('one', new Y.Map([['type', 'rect']]))
  await eventually(async () => (await ok(lia, 'GET', `/modules/${m}/preview`)).objects.length === 1, 'the drawing is kept')
  live.leave()

  const inside = await make(max, 'Max’s part', m)
  assert.deepEqual([(await ok(lia, 'GET', '/usage')).used.modules, (await ok(max, 'GET', '/usage')).used.modules], [1, 1], 'a part counts for whoever owns it')
  await make(lia, 'Second')
  assert.match((await call(lia, 'POST', '/modules', { title: 'Third' })).body.error, /more than your 2 modules/)
  assert.equal((await call(lia, 'POST', `/modules/${m}/duplicate`, {})).status, 403)
  assert.equal((await call(lia, 'POST', `/modules/${m}/snapshot`)).status, 403)

  // An exception for one person, one key at a time, and back again.
  await ok(admin, 'PUT', `/admin/usage/${lia.id}`, { modules: null, links: 1 })
  assert.deepEqual((await ok(lia, 'GET', '/usage')).limits, { storage: 500_000, modules: null, links: 1, picture: 400_000, video: 50e6 })
  await make(lia, 'Third')
  await ok(lia, 'PUT', `/modules/${m}/link`, { rank: 1 })
  await ok(lia, 'PUT', `/modules/${m}/link`, { rank: 2 })
  assert.equal((await call(max, 'PUT', `/modules/${inside}/link`, { rank: 1 })).status, 200, 'Max has no limit on links')

  const list = await ok(admin, 'GET', '/admin/usage?q=lia')
  assert.equal(list.length, 1)
  assert.deepEqual([list[0].cap, list[0].own], [500_000, { modules: null, links: 1 }])
  assert.ok(!JSON.stringify(list).includes('secret'), 'amounts, never titles')

  await ok(admin, 'PUT', `/admin/usage/${lia.id}`, { modules: 'inherit', links: 'inherit' })
  assert.equal((await ok(lia, 'GET', '/usage')).limits.modules, 2)

  // Told once when it gets full.
  await ok(admin, 'PUT', `/admin/usage/${lia.id}`, { storage: 310_000 })
  const { countUse } = await import('../server/limits.ts')
  await countUse()
  await countUse()
  const told = (await db.query(`SELECT text FROM notice WHERE user_id = $1 AND text LIKE 'You’ve used%'`, [lia.id])).rows
  assert.equal(told.length, 1)
  await ok(admin, 'PUT', '/admin/limits', { storage: null, modules: null, picture: 'inherit' })
  assert.deepEqual((await ok(max, 'GET', '/usage')).limits, { storage: null, picture: 10e6, video: 50e6, modules: null, links: null }, 'no limit is not the same as the usual one')
  await ok(admin, 'PUT', `/admin/usage/${lia.id}`, { storage: 'inherit' })
  assert.equal((await upload(lia, m, picture(300_000))).statusCode, 200)
})

/** The start of an MP4, and then bytes that tell their own place. */
const film = (size: number) => { const b = Buffer.alloc(size); for (let i = 0; i < size; i++) b[i] = i * 7 >> 3; b.write('\0\0\0\x20ftypisom', 0, 'latin1'); return b }
const uploadFilm = (who: Person, m: string, b: Buffer, type = 'video/mp4') => app.inject({ method: 'POST', url: `/api/modules/${m}/films`, headers: { cookie: who.cookie, 'content-type': type }, payload: b })

test('videos are stored in pieces, played from anywhere, kept private and limited', async () => {
  const { admin, bob } = people
  const vic = await person('vic')
  const m = await make(vic, 'Cinema')
  const b = film(2_500_000)
  const up = await uploadFilm(vic, m, b)
  assert.equal(up.statusCode, 200, up.body)
  const { id } = up.json()
  assert.equal((await db.query('SELECT count(*)::int AS n FROM asset_part WHERE asset_id = $1', [id])).rows[0].n, 3)

  const get = (who: Person, range?: string) => app.inject({ url: `/api/assets/${id}`, headers: { cookie: who.cookie, ...(range && { range }) } })
  const whole = await get(vic)
  assert.equal(whole.statusCode, 200)
  assert.equal(whole.headers['content-type'], 'video/mp4')
  assert.equal(whole.headers['accept-ranges'], 'bytes')
  assert.ok(whole.rawPayload.equals(b))
  for (const [range, from, to] of [['bytes=0-1', 0, 1], ['bytes=1048570-1048590', 1048570, 1048590], ['bytes=1000000-2200000', 1e6, 2.2e6], ['bytes=2499990-', 2499990, 2499999], ['bytes=-10', 2499990, 2499999], ['bytes=5-99999999', 5, 2499999]] as const) {
    const r = await get(vic, range)
    assert.equal(r.statusCode, 206, range)
    assert.equal(r.headers['content-range'], `bytes ${from}-${to}/2500000`)
    assert.ok(r.rawPayload.equals(b.subarray(from, to + 1)), range)
  }
  assert.equal((await get(vic, 'bytes=2500000-')).statusCode, 416)
  const head = await app.inject({ method: 'HEAD', url: `/api/assets/${id}`, headers: { cookie: vic.cookie } })
  assert.deepEqual([head.headers['content-length'], head.rawPayload.length], ['2500000', 0])
  assert.equal((await get(bob)).statusCode, 404, 'only for whoever can open the module')

  // What it is comes from its bytes, and what is refused leaves nothing behind.
  const before = (await db.query('SELECT count(*)::int AS n FROM asset')).rows[0].n
  assert.equal((await uploadFilm(vic, m, picture(5000))).statusCode, 415)
  const heic = film(5000); heic.write('heic', 8)
  assert.equal((await uploadFilm(vic, m, heic)).statusCode, 415)
  assert.equal((await upload(vic, m, b)).statusCode, 415, 'not by the way for pictures')
  await ok(admin, 'PUT', `/admin/usage/${vic.id}`, { video: 2_000_000, storage: 4_000_000 })
  const r = await uploadFilm(vic, m, b)
  assert.equal(r.statusCode, 413)
  assert.match(r.json().error, /Videos can be up to 2 MB here/)
  await ok(admin, 'PUT', `/admin/usage/${vic.id}`, { video: null })
  assert.match((await uploadFilm(vic, m, b)).json().error, /more than your 4 MB of space/)
  assert.equal((await db.query('SELECT count(*)::int AS n FROM asset')).rows[0].n, before)
  assert.deepEqual(await ok(vic, 'GET', `/modules/${m}/room?film=1000000`), { picture: 10e6, video: null })
  assert.match((await call(vic, 'GET', `/modules/${m}/room?film=2500000`)).body.error, /more than your 4 MB of space/)
  assert.notEqual((await call(bob, 'GET', `/modules/${m}/room`)).status, 200)
  await ok(admin, 'PUT', `/admin/usage/${vic.id}`, { video: 'inherit', storage: 'inherit' })

  // It goes wherever its module goes, with its still. On the canvas and in a doc.
  const still = (await upload(vic, m, picture(900))).json().id
  const live = join(vic, m)
  await live.synced
  const { fragmentOf } = await import('../shared/live.ts')
  live.doc.getMap('objects').set('v', new Y.Map<unknown>([['type', 'image'], ['asset', still], ['film', id], ['w', 160], ['h', 90]]))
  live.doc.getMap('objects').set('p', new Y.Map<unknown>([['type', 'image'], ['asset', still], ['crop', [0.25, 0, 0.5, 2]], ['w', 160], ['h', 90]]))
  live.doc.getMap('objects').set('d', new Y.Map<unknown>([['type', 'doc'], ['w', 300], ['h', 400], ['body', fragmentOf([{ type: 'paragraph', content: [{ type: 'media', attrs: { src: `/api/assets/${id}`, kind: 'video', poster: `/api/assets/${still}` } }, { type: 'media', attrs: { src: `/api/assets/${still}`, crop: '0.1,0.1,0.5,0.5' } }] }] as never)]]))
  await eventually(async () => (await ok(vic, 'GET', `/modules/${m}/preview`)).objects.length === 3, 'all three are kept')
  const file = await ok(vic, 'GET', `/modules/${m}/export`)
  assert.deepEqual(Object.keys(file.assets).sort(), [id, still].sort())
  const inIt = async (who: Person, x: string) => Object.fromEntries((await ok(who, 'GET', `/modules/${x}/export`)).root.objects.map((o: any) => [o.type === 'doc' ? 'd' : o.film ? 'v' : 'p', o]))
  const copy = (await ok(bob, 'POST', '/import', file)).id
  const got = await inIt(bob, copy)
  assert.deepEqual(got.p.crop, [0.25, 0, 0.5, 1])
  assert.ok((await call(bob, 'GET', `/assets/${got.v.film}`)).body.equals(b))
  const [clip, shot] = got.d.body[0].content.map((c: any) => c.attrs)
  assert.equal(clip.src, `/api/assets/${got.v.film}`)
  assert.equal(clip.poster, `/api/assets/${got.v.asset}`)
  assert.equal(shot.crop, '0.1,0.1,0.5,0.5')
  // Where a file came without its video, the still is there in its place.
  const { [id]: _, ...assets } = file.assets
  const less = await inIt(bob, (await ok(bob, 'POST', '/import', { ...file, assets, left: 1 })).id)
  assert.equal(less.v, undefined)
  assert.ok(!less.d.body[0].content[0].attrs.kind)

  // A saved version keeps a video that was taken off the canvas.
  await ok(vic, 'POST', `/modules/${m}/versions`, { name: 'With film' })
  live.doc.getMap('objects').delete('v')
  live.doc.getMap('objects').delete('d')
  await eventually(async () => (await ok(vic, 'GET', `/modules/${m}/preview`)).objects.length === 1, 'they are gone')
  live.leave()
  const { clearPictures } = await import('../server/limits.ts')
  await clearPictures()
  assert.equal((await db.query('SELECT 1 FROM asset_use WHERE asset_id = $1 AND idle_since IS NOT NULL', [id])).rowCount, 0)
  await db.query('DELETE FROM asset WHERE id = $1', [id])
  assert.equal((await db.query('SELECT 1 FROM asset_part WHERE asset_id = $1', [id])).rowCount, 0)
})

test('a picture nobody shows any more gives its room back after a week', async () => {
  const kim = await person('kim')
  const m = await make(kim, 'Album')
  const [shown, kept, loose] = await Promise.all([1, 2, 3].map(async (n) => (await upload(kim, m, picture(1000 + n))).json().id as string))
  const live = join(kim, m)
  await live.synced
  const img = (asset: string) => new Y.Map<unknown>([['type', 'image'], ['asset', asset], ['w', 10], ['h', 10]])
  live.doc.getMap('objects').set('a', img(shown))
  live.doc.getMap('objects').set('b', img(kept))
  await eventually(async () => (await ok(kim, 'GET', `/modules/${m}/preview`)).objects.length === 2, 'both are there')
  await ok(kim, 'POST', `/modules/${m}/versions`, { name: 'With both' })
  live.doc.getMap('objects').delete('b')
  await eventually(async () => (await ok(kim, 'GET', `/modules/${m}/preview`)).objects.length === 1, 'one is left')
  live.leave()
  const { clearPictures } = await import('../server/limits.ts')
  await clearPictures()
  const have = async () => (await db.query('SELECT id FROM asset WHERE id = ANY($1)', [[shown, kept, loose]])).rows.map((r) => r.id).sort()
  assert.deepEqual(await have(), [shown, kept, loose].sort(), 'not before a week')
  await db.query(`UPDATE asset_use SET idle_since = idle_since - interval '8 days' WHERE module_id = $1`, [m])
  await db.query(`UPDATE asset SET created_at = created_at - interval '8 days' WHERE id = ANY($1)`, [[shown, kept, loose]])
  await clearPictures()
  assert.deepEqual(await have(), [shown, kept].sort(), 'the one in a saved version stays')
})

test('the activity log stays small, and the charts still count everything', async () => {
  const { admin, ann } = people
  const { log, flushLog } = await import('../server/metrics.ts')
  const lines = async (kind: string) => (await db.query('SELECT n FROM event WHERE kind = $1', [kind])).rows.map((r) => r.n)
  const counted = async (kind: string) => (await db.query('SELECT n FROM day_count WHERE kind = $1 AND day = current_date', [kind])).rows[0]?.n
  await flushLog()
  for (let i = 0; i < 5; i++) log('test-a', ann.id)
  await flushLog()
  for (let i = 0; i < 5; i++) log('test-a', ann.id)
  await flushLog()
  assert.deepEqual([await lines('test-a'), await counted('test-a')], [[10], 10], 'one line')
  for (let i = 0; i < 1000; i++) log('test-b', ann.id, null, `thing ${i}`)
  await flushLog()
  assert.ok((await lines('test-b')).length <= 201)
  assert.equal((await lines('test-b')).reduce((a, b) => a + b, 0), 1000, 'a flood is summed up, not lost')

  await ok(admin, 'PUT', '/admin/controls', { log: 'important', days: 30 })
  log('test-c', ann.id)
  log('user-test', ann.id)
  await flushLog()
  assert.deepEqual([await lines('test-c'), await counted('test-c'), await lines('user-test')], [[], 1, [1]])
  await db.query(`UPDATE event SET at = now() - interval '31 days' WHERE kind = 'test-a'`)
  await (await import('../server/people.ts')).tidy()
  assert.deepEqual(await lines('test-a'), [])
  assert.equal((await call(ann, 'PUT', '/admin/controls', { days: 1 })).status, 403)
  await ok(admin, 'PUT', '/admin/controls', { log: 'all', days: 180 })
  const { days } = await ok(admin, 'GET', '/admin/stats')
  assert.ok(days.at(-1).people > 0 && days.at(-1).edits > 0)
})

test('the number of people can be limited', async () => {
  const { admin } = people
  const n = (await db.query('SELECT count(*)::int AS n FROM "user" WHERE banned IS NOT TRUE')).rows[0].n
  await ok(admin, 'PUT', '/admin/controls', { people: n })
  assert.equal((await call(admin, 'POST', '/admin/users', { name: 'One more', email: 'more@test.dev' })).status, 403)
  await ok(admin, 'POST', '/admin/invites', { emails: 'late@test.dev', send: false })
  const { list } = await ok(admin, 'GET', '/admin/invites')
  const token = list.find((i: any) => i.email === 'late@test.dev').link.split('/').at(-1)
  assert.equal((await call(null, 'POST', `/invites/${token}`, { name: 'Late', password: 'late-password' })).status, 403)
  await ok(admin, 'PUT', '/admin/controls', { people: null })
  await ok(null, 'POST', `/invites/${token}`, { name: 'Late', password: 'late-password' })
})

test('teams: no trace while off; with them on, people find their own team and seats hold', async () => {
  const { admin, ann, bob, cat } = people
  assert.ok(!('team' in (await ok(ann, 'GET', '/me'))))
  assert.equal((await call(admin, 'GET', '/admin/teams')).status, 404)
  assert.equal((await call(ann, 'GET', '/team')).status, 404)

  const p = spawn(process.execPath, ['server/index.ts'], { cwd: new URL('..', import.meta.url), env: { PATH: process.env.PATH, DATABASE_URL: url, PORT: '3198', HOST: '127.0.0.1', RIFT_RATE_LIMIT: 'off', RIFT_TEAMS: 'on' } })
  try {
    const on = async (who: Person, method: string, path: string, b?: object) => {
      const r = await realFetch(`http://127.0.0.1:3198/api${path}`, { method, headers: { cookie: who.cookie, ...(b ? { 'content-type': 'application/json' } : {}) }, body: b && JSON.stringify(b) })
      return { status: r.status, body: await r.json() }
    }
    await eventually(async () => realFetch('http://127.0.0.1:3198/healthz').then((r) => r.ok, () => false), 'it starts')
    assert.equal((await on(ann, 'GET', '/me')).body.team, null)
    assert.equal((await on(ann, 'GET', '/admin/teams')).status, 403)
    const { id } = (await on(admin, 'POST', '/admin/teams', { name: 'Crew', slug: 'crew', seats: 2 })).body
    assert.equal((await on(admin, 'POST', '/admin/teams', { name: 'Other', slug: 'crew' })).status, 409)
    assert.equal((await on(admin, 'PUT', `/admin/teams/${id}/people/${ann.id}`, { lead: true })).status, 200)
    assert.equal((await on(admin, 'PUT', `/admin/teams/${id}/people/${bob.id}`, {})).status, 200)
    const third = await on(admin, 'PUT', `/admin/teams/${id}/people/${cat.id}`, {})
    assert.deepEqual([third.status, third.body.error], [403, 'Crew has no seat left.'])

    assert.deepEqual((await on(ann, 'GET', '/me')).body.team, { id, name: 'Crew', lead: true })
    const kim = (await db.query(`SELECT id FROM "user" WHERE email = 'kim@test.dev'`)).rows[0].id
    const names = (await on(ann, 'GET', '/people')).body.map((x: any) => x.id)
    assert.ok(names.includes(bob.id) && !names.includes(kim), 'only people they have to do with')
    assert.equal((await on(ann, 'GET', '/people/find?email=kim@test.dev')).body.id, kim)
    assert.equal((await on(ann, 'GET', '/people/find?email=kim')).status, 404)
    assert.equal((await on(ann, 'GET', '/team')).body.people.length, 2)
    assert.equal((await on(bob, 'GET', '/team')).status, 403)

    // Person before team before everyone.
    await on(admin, 'PUT', '/admin/limits', { modules: 1000, links: 1000 })
    await on(admin, 'PATCH', `/admin/teams/${id}`, { limits: { modules: 2000, links: null } })
    await on(admin, 'PUT', `/admin/usage/${bob.id}`, { modules: 3000 })
    const most = async (who: Person) => { const { limits } = (await on(who, 'GET', '/usage')).body; return [limits.modules, limits.links] }
    assert.deepEqual([await most(cat), await most(ann), await most(bob)], [[1000, 1000], [2000, null], [3000, null]])

    await on(admin, 'PUT', '/admin/controls', { price: 4.5, currency: 'INR' })
    const all = (await on(admin, 'GET', '/admin/teams')).body
    assert.deepEqual([all.price, all.currency, all.teams[0].people], [4.5, 'INR', 2])
    await on(admin, 'DELETE', `/admin/teams/${id}`)
    assert.equal((await on(ann, 'GET', '/me')).body.team, null)
    assert.deepEqual(await most(ann), [1000, 1000])
    await on(admin, 'PUT', '/admin/limits', { modules: null, links: null })
  } finally { p.kill() }
})

const plansOf = async (p: Person, module: string) => (await ok(p, 'GET', '/plans')).filter((x: any) => x.module === module)

test('an object can be in several plans, and a plan reaches no further than its module', async () => {
  const { ann, bob, cat } = people
  const w = await work(ann, 'Plans')
  await share(ann, w.id, bob, 2)
  await share(ann, w.id, cat, 1)
  const other = await work(ann, 'Elsewhere')
  const { id: one } = await ok(ann, 'POST', '/plans', { module: w.id, name: 'Launch' })
  const { id: two } = await ok(bob, 'POST', '/plans', { module: w.id, name: 'Relaunch' })
  assert.equal((await call(cat, 'POST', '/plans', { module: w.id, name: 'No' })).status, 403)
  const loose = (await ok(ann, 'POST', '/tasks', { module: w.id, object: 'n1' })).id
  const first = (await ok(ann, 'POST', '/tasks', { module: w.id, object: 'n1', plan: one })).id
  assert.notEqual(loose, first)
  assert.equal((await ok(bob, 'POST', '/tasks', { module: w.id, object: 'n1', plan: one })).id, first, 'once in each plan')
  assert.equal((await call(ann, 'PATCH', `/tasks/${loose}`, { plan: one })).status, 400)
  await ok(ann, 'PATCH', `/tasks/${loose}`, { plan: two })
  assert.deepEqual((await w.tasks(cat)).map((t) => t.plan).sort(), [one, two].sort())
  assert.equal((await call(ann, 'POST', '/tasks', { module: other.id, object: 'n1', plan: one })).status, 400)
  // A step goes where its task goes.
  const { id: step } = await ok(ann, 'POST', '/tasks', { parent: first, title: 'Think' })
  assert.equal((await call(ann, 'PATCH', `/tasks/${step}`, { plan: two })).status, 400)
  assert.equal((await w.tasks(ann)).find((t) => t.id === step).plan, one)
  // Without the plan, its tasks are still there.
  assert.equal((await call(ann, 'DELETE', `/plans/${two}`)).status, 200)
  assert.equal((await w.tasks(ann)).find((t) => t.id === loose).plan, null)
  assert.deepEqual((await plansOf(cat, w.id)).map((p: any) => p.name), ['Launch'])
  // What is in no plan can become one, and only that.
  const { id: rest } = await ok(ann, 'POST', '/plans', { module: w.id, name: 'The rest', loose: true })
  const now = await w.tasks(ann)
  assert.equal(now.find((t) => t.id === loose).plan, rest)
  assert.equal(now.find((t) => t.id === first).plan, one)
})

test('a sprint keeps what it had when the plan is run again', async () => {
  const { ann, bob } = people
  const w = await work(ann, 'Again and again')
  await share(ann, w.id, bob, 2)
  const { id: p } = await ok(ann, 'POST', '/plans', { module: w.id, name: 'Release' })
  const a = (await ok(ann, 'POST', '/tasks', { module: w.id, object: 'n1', plan: p, who: bob.id, due: '2030-01-03' })).id
  const b = (await ok(ann, 'POST', '/tasks', { module: w.id, object: 'n2', plan: p, due: '2030-01-08' })).id
  await ok(ann, 'PATCH', `/tasks/${b}`, { link: a, as: 'first' })
  await quiet(bob)
  const { id: s1 } = await ok(ann, 'POST', `/plans/${p}/sprints`, { from: '2030-01-01', to: '2030-01-14' })
  assert.match((await notices(bob))[0], /ann started “Release”, Sprint 1, .*You have one task in it\./)
  assert.equal((await call(bob, 'POST', `/plans/${p}/sprints`, { from: '2030-02-01', to: '2030-02-14' })).status, 400, 'one at a time')
  assert.equal((await call(ann, 'DELETE', `/plans/${p}`)).status, 400)
  await ok(bob, 'PATCH', `/tasks/${a}`, { state: 'done' })
  await ok(ann, 'POST', `/sprints/${s1}/finish`, {})
  // The one that wasn't done is back in the plan, as another task without a date.
  const left = await w.tasks(ann)
  assert.deepEqual(left.map((t) => [t.title, t.state, t.due, t.sprint, t.plan, t.id === b]), [['Check the plan', 'todo', null, null, p, false]])
  assert.equal((await call(ann, 'PATCH', `/tasks/${a}`, { state: 'todo' })).status, 404, 'over is over')
  const [plan] = await plansOf(bob, w.id)
  assert.deepEqual(plan.sprints.map((s: any) => [s.name, s.done, s.all, !!s.ended]), [['Sprint 1', 1, 2, true]])

  // Again, a month later: the first comes back from the start, the second is there already.
  const { id: s2 } = await ok(ann, 'POST', `/plans/${p}/sprints`, { from: '2030-02-01', to: '2030-02-14', name: 'Once more', again: s1 })
  const now = await w.tasks(ann)
  assert.deepEqual(now.map((t) => [t.title, t.state, t.due, t.who?.name ?? null, t.sprint]).sort(), [['Check the plan', 'todo', null, null, s2], ['Write the plan', 'todo', '2030-02-03', 'bob', s2]])
  const then = await ok(ann, 'GET', `/sprints/${s1}`)
  assert.deepEqual(then.tasks.map((t: any) => [t.title, t.due, t.now.state]).sort(), [['Check the plan', '2030-01-08', 'todo'], ['Write the plan', '2030-01-03', 'done']])
  assert.ok(then.log.some((l: any) => l.what === 'state' && l.now === 'done'))
  assert.equal((await ok(ann, 'GET', `/plan?from=2030-01-01&to=2030-01-31&module=${w.id}`)).tasks.length, 2, 'the record by time has it too')
})

test('running a checklist again unticks it, and its first run stays ticked in the record', async () => {
  const { ann } = people
  const w = await work(ann, 'Rounds')
  const { id: p } = await ok(ann, 'POST', '/plans', { module: w.id, name: 'Rounds' })
  const { id } = await ok(ann, 'POST', '/tasks', { module: w.id, object: 'l1', plan: p })
  const { id: s1 } = await ok(ann, 'POST', `/plans/${p}/sprints`, { from: '2030-01-01', to: '2030-01-07' })
  await ok(ann, 'PATCH', `/tasks/${id}`, { state: 'done', steps: true })
  const ticks = async () => Object.entries((await objectsOf(ann, w.id)).find((o: any) => o.id === 'l1')!).filter(([k, v]: any) => k.startsWith('r:') && v[2]).length
  await eventually(async () => (await ticks()) === 2, 'finishing ticks every item')
  await ok(ann, 'POST', `/sprints/${s1}/finish`, {})
  assert.deepEqual(await w.tasks(ann), [])
  const { id: s2 } = await ok(ann, 'POST', `/plans/${p}/sprints`, { from: '2030-01-08', to: '2030-01-14', again: s1 })
  await eventually(async () => (await ticks()) === 0, 'nothing is ticked')
  await new Promise((r) => setTimeout(r, 300))
  const now = await w.tasks(ann)
  assert.deepEqual(now.map((t) => [t.state, t.sprint]), [['todo', s2], ['todo', s2], ['todo', s2]])
  assert.equal((await ok(ann, 'GET', `/sprints/${s1}`)).tasks[0].now.state, 'done')
})

test('tasks are linked only within the same top module', async () => {
  const { ann } = people
  const [w, x] = [await work(ann, 'One tree'), await work(ann, 'Another tree')]
  const inner = await ok(ann, 'POST', '/modules', { title: 'Inside', parentId: w.id })
  const a = (await ok(ann, 'POST', '/tasks', { module: w.id, object: 'n1' })).id
  const b = (await ok(ann, 'POST', '/tasks', { module: x.id, object: 'n1' })).id
  const c = (await ok(ann, 'POST', '/tasks', { module: inner.id })).id
  await ok(ann, 'PATCH', `/tasks/${a}`, { link: c, as: 'link' })
  const no = await call(ann, 'PATCH', `/tasks/${a}`, { link: b, as: 'link' })
  assert.equal(no.status, 400)
})

test('a doc is kept with its links and pictures wherever its module goes, and listed for whoever can open it', async () => {
  const { ann, bob, cat } = people
  const { fragmentOf } = await import('../shared/live.ts')
  const book = await make(ann, 'Handbook')
  const part = await make(ann, 'Part one', book)
  const asset = (await upload(ann, book, picture(4000))).json().id as string
  const live = join(ann, book)
  await live.synced
  const body = [
    { type: 'heading', attrs: { level: 1 }, content: [{ type: 'text', text: 'Start here' }] },
    { type: 'paragraph', content: [{ type: 'text', text: 'See ' }, { type: 'text', text: 'the box', marks: [{ type: 'link', attrs: { href: `/m/${book}/o/box` } }] }, { type: 'media', attrs: { src: `/api/assets/${asset}` } }] },
    { type: 'columns', content: [{ type: 'column', attrs: { width: 60 }, content: [{ type: 'embed', attrs: { href: `/m/${part}` } }] }, { type: 'column', attrs: { width: 40 }, content: [{ type: 'paragraph' }] }] },
    { type: 'embed', attrs: { href: 'javascript:alert(1)' } },
  ]
  live.doc.getMap('objects').set('box', new Y.Map<unknown>([['type', 'rect'], ['w', 10], ['h', 10], ['text', 'Box']]))
  live.doc.getMap('objects').set('doc', new Y.Map<unknown>([['type', 'doc'], ['w', 300], ['h', 400], ['text', 'Welcome'], ['body', fragmentOf(body as never)]]))
  const listed = async (who: Person) => (await ok(who, 'GET', '/docs')) as any[]
  await eventually(async () => (await listed(ann)).some((d) => d.module === book && d.title === 'Welcome'), 'it is in the list')
  assert.match((await listed(ann)).find((d) => d.module === book).words, /Start here See the box/)
  assert.ok(!(await listed(bob)).some((d) => d.module === book), 'not for someone who can’t open the module')
  await share(ann, book, bob, 2)
  assert.ok((await listed(bob)).some((d) => d.module === book))

  const docIn = async (who: Person, m: string) => (await ok(who, 'GET', `/modules/${m}/export`)).root.objects.find((o: any) => o.type === 'doc')
  const kept = await docIn(ann, book)
  assert.equal(kept.body.length, 3, 'what is no link is left out')
  assert.equal(kept.body[2].content[0].attrs.width, 60)

  // A copy leads into itself, and shows its own pictures.
  for (const [who, id] of [[ann, (await ok(ann, 'POST', `/modules/${book}/duplicate`, { parentId: null })).id], [bob, (await ok(bob, 'POST', `/modules/${book}/snapshot`)).id], [cat, (await ok(cat, 'POST', '/import', await ok(ann, 'GET', `/modules/${book}/export`))).id]] as [Person, string][]) {
    const d = await docIn(who, id)
    const text = JSON.stringify(d.body)
    assert.ok(!text.includes(book) && !text.includes(part), 'nothing leads back to where it was copied from')
    assert.match(text, new RegExp(`/m/${id}/o/`))
    assert.ok((await listed(who)).some((x) => x.module === id && x.title === 'Welcome'))
    const src = d.body[1].content.find((c: any) => c.type === 'media').attrs.src
    assert.equal((await call(who, 'GET', src.slice(4))).status, 200, 'the picture opens')
  }
  assert.equal((await call(cat, 'GET', `/assets/${asset}`)).status, 404)

  // Written on together: one adds a line, another changes the title meanwhile.
  const other = join(bob, book)
  await other.synced
  const text = (d: Y.Doc) => (d.getMap<Y.Map<unknown>>('objects').get('doc')!.get('body') as Y.XmlFragment)
  const p = new Y.XmlElement('paragraph')
  text(other.doc).push([p])
  p.push([new Y.XmlText('A line from bob')])
  ;(live.doc.getMap<Y.Map<unknown>>('objects').get('doc')!).set('text', 'Welcome all')
  await eventually(async () => { const d = (await listed(ann)).find((x) => x.module === book); return d.title === 'Welcome all' && /bob/.test(JSON.stringify((await docIn(ann, book)).body)) }, 'both changes are in')

  // Pictures in a doc are in use; those taken out give their room back.
  const { clearPictures } = await import('../server/limits.ts')
  const age = async () => { await db.query(`UPDATE asset_use SET idle_since = idle_since - interval '8 days' WHERE module_id = $1`, [book]); await db.query(`UPDATE asset SET created_at = created_at - interval '8 days' WHERE id = $1`, [asset]) }
  await clearPictures(); await age(); await clearPictures()
  assert.equal((await call(ann, 'GET', `/assets/${asset}`)).status, 200, 'still shown, still there')

  live.doc.getMap('objects').delete('doc')
  await eventually(async () => !(await listed(ann)).some((d) => d.module === book), 'gone from the list')
  live.leave(); other.leave()
})

test('docs forget the names beta 16 wrote into them, and keep words people chose', async () => {
  const { ann } = people
  const { fragmentOf } = await import('../shared/live.ts')
  const { healNames } = await import('../server/pages.ts')
  const secret = await make(ann, 'Merger')
  const open = await make(ann, 'Open')
  const link = (text: string, href: string) => ({ type: 'text', text, marks: [{ type: 'link', attrs: { href } }] })
  const drawing = (id: string, o: Record<string, unknown>) => {
    const doc = new Y.Doc()
    doc.getMap('objects').set(id, new Y.Map<unknown>(Object.entries({ w: 200, h: 100, ...o })))
    return Buffer.from(Y.encodeStateAsUpdate(doc))
  }
  const body = [
    { type: 'paragraph', content: [{ type: 'text', text: 'See ' }, link('Merger', `/m/${secret}`), { type: 'text', text: ' and ' }, link('Buy them all', `/m/${secret}/o/n`), { type: 'text', text: ' or ' }, link('my words', `/m/${secret}/o/n`)] },
    { type: 'embed', attrs: { href: `/m/${secret}/o/n`, title: 'Buy them all', width: 50 } },
  ]
  await db.query('UPDATE module SET doc = $2 WHERE id = $1', [secret, drawing('n', { type: 'note', text: 'Buy them all' })])
  await db.query('UPDATE module SET doc = $2 WHERE id = $1', [open, drawing('d', { type: 'doc', text: 'Notes', body: fragmentOf(body as never) })])
  await db.query(`INSERT INTO doc_page(module_id, object_id, title, words) VALUES ($1, 'd', 'Notes', 'See Merger and Buy them all')`, [open])
  await db.query(`INSERT INTO version(id, module_id, name, content) VALUES ('old1', $1, 'Before', $2)`, [open, JSON.stringify({ objects: [{ id: 'd', type: 'doc', x: 0, y: 0, w: 200, h: 100, text: 'Notes', body }], groups: [], background: 'paper' })])
  await db.query(`DELETE FROM migration WHERE name = 'names out of docs'`)
  await healNames()
  const { doc } = (await db.query('SELECT doc FROM module WHERE id = $1', [open])).rows[0]
  const { content } = (await db.query(`SELECT content FROM version WHERE id = 'old1'`)).rows[0]
  const { words } = (await db.query('SELECT words FROM doc_page WHERE module_id = $1', [open])).rows[0]
  for (const text of [doc.toString('latin1'), JSON.stringify(content), words]) {
    assert.ok(!/Merger|Buy them/.test(text), 'no name is left')
    assert.match(text, /my words/)
  }
  const kept = (await ok(ann, 'GET', `/modules/${open}/export`)).root.objects[0].body
  assert.deepEqual(kept[1], { type: 'embed', attrs: { href: `/m/${secret}/o/n`, width: 50 } })
  assert.deepEqual(kept[0].content.filter((n: any) => n.type === 'place').map((n: any) => n.attrs.href), [`/m/${secret}`, `/m/${secret}/o/n`])
})

test('someone mentioned in a doc is told, once, if they can open it', async () => {
  const { ann, bob, cat, admin } = people
  const m = await make(ann, 'Minutes')
  await share(ann, m, bob, 2)
  await share(ann, m, cat, 1)
  const live = join(ann, m)
  await live.synced
  live.doc.getMap('objects').set('doc', new Y.Map<unknown>([['type', 'doc'], ['w', 300], ['h', 400], ['text', 'Monday']]))
  assert.deepEqual((await ok(ann, 'GET', `/modules/${m}/readers`)).map((p: any) => p.name), ['bob', 'cat'], 'those who only look count too')
  assert.equal((await call(cat, 'GET', `/modules/${m}/readers`)).status, 403)
  assert.equal((await call(admin, 'GET', `/modules/${m}/readers`)).status, 404)
  await ok(cat, 'GET', '/notices')
  await eventually(async () => (await call(ann, 'POST', `/modules/${m}/mention`, { object: 'doc', person: cat.id, at: 'k1' })).status === 200, 'the doc has arrived')
  assert.equal((await ok(ann, 'POST', `/modules/${m}/mention`, { object: 'doc', person: cat.id, at: 'k2' })).told, false)
  assert.deepEqual((await ok(cat, 'GET', '/notices')).map((n: any) => [n.text, n.link]), [['ann mentioned you in “Monday”.', `/m/${m}/o/doc#k1`]])
  assert.equal((await call(ann, 'POST', `/modules/${m}/mention`, { object: 'doc', person: admin.id, at: 'k3' })).status, 400, 'nobody who can’t open it')
  assert.equal((await call(ann, 'POST', `/modules/${m}/mention`, { object: 'nope', person: bob.id, at: 'k3' })).status, 404)
  assert.equal((await call(cat, 'POST', `/modules/${m}/mention`, { object: 'doc', person: bob.id, at: 'k3' })).status, 403, 'not by someone who only looks')
  live.leave()
})

test('a link into a place others can’t open: the writer hears who, and they can ask to be let in', async () => {
  const { ann, bob, cat, admin } = people
  const top = await make(ann, 'Merger')
  const inner = await make(ann, 'Press', top)
  const other = await make(ann, 'Elsewhere')
  await share(ann, inner, bob, 2)
  await share(ann, inner, cat, 2)
  await share(ann, top, cat, 1)
  const out = (who: Person, at: string, to: string) => call(who, 'GET', `/modules/${at}/shut-out?to=${to}`)
  assert.deepEqual((await out(ann, inner, top)).body, { people: ['bob'], link: false })
  assert.deepEqual((await out(ann, top, inner)).body, { people: [], link: false }, 'access flows down')
  assert.deepEqual((await out(ann, inner, '')).body.people, ['bob', 'cat'], 'nobody else opens one’s home')
  assert.equal((await out(bob, inner, top)).status, 404, 'only about places one can open')
  await ok(ann, 'PUT', `/modules/${inner}/link`, { rank: 1 })
  assert.deepEqual((await out(ann, inner, top)).body, { people: ['bob'], link: true })

  const ref = `/m/${top}/o/x`
  const shares = (who: Person) => ok(who, 'GET', '/shares')
  const knock = (who: Person, ref: string, more = {}) => call(who, 'POST', '/knocks', { ref, from: inner, ...more })
  await Promise.all([ann, bob].map((p) => ok(p, 'GET', '/notices')))
  // The same answer for a real place and an invented one.
  assert.deepEqual((await knock(bob, ref, { note: 'for the press text' })).body, { open: false })
  assert.deepEqual((await knock(bob, '/m/nothinghere')).body, { open: false })
  assert.deepEqual((await knock(cat, ref)).body, { open: true })
  assert.equal((await knock(bob, 'https://else.dev')).status, 400)
  await knock(bob, ref)
  await knock(bob, `/m/${top}`)
  const waiting = async (who: Person) => (await shares(who)).knocks.filter((k: any) => k.module === top)
  assert.deepEqual((await waiting(ann)).map((k: any) => [k.title, k.by.name, k.from]), [['Merger', 'bob', 'Press']], 'asking again, or through another link, is one question')
  assert.deepEqual((await ok(ann, 'GET', '/notices')).map((n: any) => [n.text, n.link]), [['bob would like to open “Merger”.', '/settings/sharing']])
  assert.equal((await waiting(cat)).length, 0, 'only owners decide')
  assert.ok(!JSON.stringify(await shares(bob)).includes('Merger'))
  assert.deepEqual((await shares(bob)).asked.map((a: any) => a.declined), [false, false, false])
  assert.equal((await call(cat, 'POST', `/knocks/${top}/${bob.id}`, { rank: 1 })).status, 403)

  await ok(ann, 'DELETE', `/knocks/${top}/${bob.id}`)
  assert.deepEqual((await ok(bob, 'GET', '/notices')).map((n: any) => n.text), ['Your request to open a link in “Press” was declined.'])
  await knock(bob, `/m/${top}/o/y`)
  assert.equal((await waiting(ann)).length, 0, 'a no holds for a week, through any link')
  assert.equal((await call(ann, 'POST', `/knocks/${top}/${bob.id}`, { rank: 1 })).status, 404)
  await db.query(`UPDATE knock SET declined_at = now() - interval '8 days' WHERE module_id = $1 AND user_id = $2`, [top, bob.id])
  await knock(bob, ref)
  assert.equal((await waiting(ann)).length, 1)
  assert.equal((await call(ann, 'POST', `/knocks/${top}/${bob.id}`, { rank: 4 })).status, 400)
  await ok(ann, 'POST', `/knocks/${top}/${bob.id}`, { rank: 1 })
  assert.deepEqual((await ok(bob, 'GET', '/notices')).map((n: any) => [n.text, n.link]), [['ann let you into “Merger”.', ref]])
  assert.equal((await seen(bob, top)).rank, 1)
  assert.equal((await seen(bob, inner)).rank, 2, 'nothing one had is lost')
  assert.equal(await seen(bob, other), undefined)

  // Whoever decides isn't told about places they can't open.
  const own = await make(bob, 'Bob’s own')
  await ok(bob, 'POST', '/knocks', { ref: `/m/${other}`, from: own })
  assert.equal((await shares(ann)).knocks.find((k: any) => k.module === other).from, null)
  await ok(admin, 'POST', '/knocks', { ref: `/m/${other}`, from: own })
  assert.equal((await shares(ann)).knocks.filter((k: any) => k.module === other).length, 2)
  assert.equal((await shares(admin)).knocks.length, 0)
})

test('the record can be tidied: sprints, tasks and lines go to the trash and come back, and tasks stay', async () => {
  const { ann, bob, cat } = people
  const w = await work(ann, 'Tidy record')
  await share(ann, w.id, bob, 3)
  const { id: p } = await ok(ann, 'POST', '/plans', { module: w.id, name: 'Move' })
  const a = (await ok(ann, 'POST', '/tasks', { module: w.id, object: 'n1', plan: p, due: '2031-01-03' })).id
  await ok(ann, 'POST', '/tasks', { module: w.id, object: 'n2', plan: p, due: '2031-01-08' })
  const { id: s1 } = await ok(ann, 'POST', `/plans/${p}/sprints`, { from: '2031-01-01', to: '2031-01-14' })
  const bin = (who: Person, what: object) => call(who, 'POST', '/record/trash', what)
  const time = async () => await ok(ann, 'GET', `/plan?from=2031-01-01&to=2031-01-31&module=${w.id}`)
  const now = async () => (await ok(ann, 'GET', `/plan?from=${new Date().toISOString().slice(0, 10)}&to=2031-01-31&module=${w.id}`))
  assert.match((await bin(ann, { sprints: [s1] })).body.error, /finished/)
  assert.match((await bin(ann, { tasks: [a] })).body.error, /still has to be done/)
  await ok(ann, 'PATCH', `/tasks/${a}`, { state: 'done' })
  await ok(ann, 'POST', `/sprints/${s1}/finish`, {})
  const live = await w.tasks(ann)
  assert.equal(live.length, 1, 'what was left is back in the plan')

  // A maintainer needs to be allowed to delete.
  assert.equal((await bin(bob, { sprints: [s1] })).status, 403)
  assert.equal((await bin(cat, { sprints: [s1] })).status, 404)
  await ok(ann, 'PUT', `/modules/${w.id}/people/${bob.id}`, { rank: 3, canDelete: true })
  const { ids: [id] } = (await bin(bob, { sprints: [s1] })).body
  assert.equal((await call(ann, 'GET', `/sprints/${s1}`)).status, 404)
  assert.deepEqual((await plansOf(ann, w.id))[0].sprints, [])
  assert.deepEqual((await time()).tasks, [])
  assert.deepEqual(await w.tasks(ann), live, 'what is still to do is untouched')
  const trash = (await ok(ann, 'GET', '/record/trash')).filter((b: any) => b.module === 'Tidy record')
  assert.deepEqual(trash.map((b: any) => [b.id, b.name, b.by]), [[id, 'Sprint 1 of Move', 'bob']])
  assert.equal((await call(cat, 'POST', `/record/trash/${id}/restore`)).status, 404)
  await ok(ann, 'POST', `/record/trash/${id}/restore`)
  assert.equal((await time()).tasks.length, 2)

  // Lines one by one.
  const { log } = await ok(ann, 'GET', `/sprints/${s1}`)
  await ok(ann, 'POST', '/record/trash', { lines: [log[0].id, log[1].id] })
  assert.deepEqual((await ok(ann, 'GET', `/sprints/${s1}`)).log.map((l: any) => l.id), log.slice(2).map((l: any) => l.id))

  // A task that is done but still on the canvas leaves the record and stays a task. Later news about it is written down again.
  const b = live[0].id
  await ok(ann, 'PATCH', `/tasks/${b}`, { state: 'done' })
  assert.ok((await now()).tasks.some((t: any) => t.id === b && t.over))
  const { ids: [other] } = await ok(ann, 'POST', '/record/trash', { tasks: [b] })
  assert.ok(!(await now()).tasks.some((t: any) => t.id === b))
  assert.equal((await ok(ann, 'GET', `/tasks/${b}`)).log.length, 0)
  assert.equal((await w.tasks(ann))[0].state, 'done')
  await ok(ann, 'DELETE', `/record/trash/${other}`)
  assert.equal((await call(ann, 'POST', `/record/trash/${other}/restore`)).status, 404)
  assert.ok(!(await now()).tasks.some((t: any) => t.id === b), 'for good stays for good')
  assert.equal((await w.tasks(ann)).length, 1)
  await ok(ann, 'PATCH', `/tasks/${b}`, { state: 'todo' })
  assert.deepEqual((await ok(ann, 'GET', `/tasks/${b}`)).log.map((l: any) => l.what), ['state'])

  // For good, with everything the sprint had.
  const { ids: [last] } = await ok(ann, 'POST', '/record/trash', { sprints: [s1] })
  await ok(ann, 'DELETE', `/record/trash/${last}`)
  assert.equal((await db.query('SELECT count(*)::int AS n FROM task WHERE sprint_id = $1', [s1])).rows[0].n, 0)
  assert.equal((await db.query('SELECT count(*)::int AS n FROM bin WHERE id = $1', [last])).rows[0].n, 0)
  assert.equal((await w.tasks(ann)).length, 1)
})
