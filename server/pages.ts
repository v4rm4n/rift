import type { FastifyInstance } from 'fastify'
import * as Y from 'yjs'
import { placeOf, titleOf, type DocPage, type Obj } from '../shared/model.ts'
import { bodyOf, fragmentOf } from '../shared/live.ts'
import { cleanBody, unnamed, walk, wordsOf, type Block } from '../shared/body.ts'
import { isGuest, need, treeOf } from './access.ts'
import { row, rows, tx, type Sql } from './db.ts'
import { contentOf, notify, readModule } from './docs.ts'
import { body, refuse, text } from './http.ts'
import { colorOf } from './names.ts'
import { reaching } from './tasks.ts'

/** The Docs view: which Riftdocs are in a module and in what is nested in it. */

/** Note the docs on one canvas as they are now. */
export async function keepPages(moduleId: string, objects: Obj[], on?: Sql) {
  const docs = objects.filter((o) => o.type === 'doc')
  const ids = docs.map((o) => o.id)
  await rows('DELETE FROM doc_page WHERE module_id = $1 AND NOT object_id = ANY($2)', [moduleId, ids], on)
  if (!docs.length) return
  await rows(
    `INSERT INTO doc_page(module_id, object_id, title, words, page)
     SELECT $1, * FROM unnest($2::text[], $3::text[], $4::text[], $5::text[])
     ON CONFLICT (module_id, object_id) DO UPDATE SET title = EXCLUDED.title, words = EXCLUDED.words, page = EXCLUDED.page, changed_at = now()
     WHERE (doc_page.title, doc_page.words, doc_page.page) IS DISTINCT FROM (EXCLUDED.title, EXCLUDED.words, EXCLUDED.page)`,
    [moduleId, ids, docs.map((o) => o.text.trim().slice(0, 200)), docs.map((o) => wordsOf(o.body, 160)), docs.map((o) => o.page)], on)
}

const HEALED = 'names out of docs'
/**
 * Docs written in beta 16 carry the names of what they lead to, readable for people who can't
 * open those things. Take them out once: of live docs, saved versions, snapshots and offers.
 */
export async function healNames() {
  if (await row('SELECT 1 FROM migration WHERE name = $1', [HEALED])) return
  const titles = new Map((await rows<{ id: string; title: string }>('SELECT id, title FROM module')).map((m) => [m.id, m.title]))
  const known = new Map<string, Map<string, string>>()
  const drawn = async (id: string) => {
    if (!known.has(id)) known.set(id, new Map((await readModule(id)).objects.map((o) => [o.id, o.module ? titles.get(o.module) ?? '' : titleOf(o, 80)])))
    return known.get(id)!
  }
  // An address without a module is in somebody's home. Ids are unique, so it doesn't matter whose.
  const homes = [...titles.keys()].filter((id) => id.startsWith('home_'))
  const called = new Map<string, string[]>()
  const learn = async (list: Block[]) => {
    for (const n of walk(list)) for (const m of n.marks ?? []) {
      const href = m.type === 'link' ? String(m.attrs?.href) : ''
      const p = placeOf(href)
      if (!p || called.has(href)) continue
      const names = ['A module', 'Something in Rift']
      const card = p.object?.startsWith('p:') ? p.object.slice(2) : p.object ? null : p.module
      if (card) names.push(titles.get(card) ?? '')
      else if (p.object) for (const id of p.module ? [p.module].filter((id) => titles.has(id)) : homes) { const t = (await drawn(id)).get(p.object); if (t) names.push(t) }
      else names.push('Home')
      called.set(href, names.filter(Boolean))
    }
  }
  const heal = async (raw: unknown): Promise<Block[] | null> => {
    const list = Array.isArray(raw) ? raw as Block[] : []
    await learn(list)
    const next = unnamed(list, (href) => called.get(href) ?? [])
    return JSON.stringify(next) === JSON.stringify(list) ? null : cleanBody(next)
  }
  /** The same for docs anywhere inside something saved as JSON. */
  const healAll = async (v: any): Promise<boolean> => {
    if (!v || typeof v !== 'object') return false
    let some = false
    if (v.type === 'doc' && Array.isArray(v.body)) { const next = await heal(v.body); if (next) { v.body = next; some = true } }
    else for (const x of Object.values(v)) some = (await healAll(x)) || some
    return some
  }
  for (const { module_id: id } of await rows<{ module_id: string }>('SELECT DISTINCT module_id FROM doc_page')) {
    const saved = (await row('SELECT doc FROM module WHERE id = $1', [id]))?.doc
    if (!saved) continue
    const doc = new Y.Doc()
    Y.applyUpdate(doc, saved)
    let some = false
    for (const m of doc.getMap<Y.Map<unknown>>('objects').values()) {
      const b = m instanceof Y.Map && m.get('type') === 'doc' ? m.get('body') : null
      const next = b instanceof Y.XmlFragment ? await heal(bodyOf(b)) : null
      if (next) { m.set('body', fragmentOf(next)); some = true }
    }
    if (!some) continue
    await tx(async (c) => {
      await rows('UPDATE module SET doc = $2 WHERE id = $1', [id, Buffer.from(Y.encodeStateAsUpdate(doc))], c)
      await keepPages(id, contentOf(doc).objects, c)
    })
  }
  for (const [table, column] of [['version', 'content'], ['module', 'base'], ['proposal', 'bundle']]) {
    for (const { id } of await rows<{ id: string }>(`SELECT id FROM ${table} WHERE ${column}::text LIKE '%"body"%'`)) {
      const data = (await row(`SELECT ${column} AS data FROM ${table} WHERE id = $1`, [id]))?.data
      if (await healAll(data)) await rows(`UPDATE ${table} SET ${column} = $2 WHERE id = $1`, [id, JSON.stringify(data)])
    }
  }
  await rows('INSERT INTO migration(name) VALUES ($1)', [HEALED])
}

/** The last time one person was told about being mentioned by another in a doc. */
const told = new Map<string, number>()
const PAUSE = 10 * 60_000

/** Everyone else with an account who can open a module. */
export async function readersOf(module: string, but: string) {
  const near = await rows<{ id: string; name: string }>(
    `WITH RECURSIVE up AS (SELECT id, parent_id FROM module WHERE id = $1 UNION SELECT p.id, p.parent_id FROM module p JOIN up ON p.id = up.parent_id)
     SELECT u.id, u.name FROM "user" u WHERE u.banned IS NOT TRUE AND u.id <> $2 AND u.id IN
       (SELECT user_id FROM member WHERE module_id IN (SELECT id FROM up) UNION SELECT subject FROM link_grant WHERE module_id IN (SELECT id FROM up)) ORDER BY u.name`, [module, but])
  const can = new Set(await reaching(near.map((p) => p.id), module))
  return near.filter((p) => can.has(p.id))
}

export function pageRoutes(app: FastifyInstance) {
  /** Who can be mentioned in a doc of this module: everyone with an account who can open it. */
  app.get<{ Params: { id: string } }>('/api/modules/:id/readers', async (req) => {
    if (isGuest(req.who.id)) return []
    await need(req.who.id, req.params.id, 2)
    return (await readersOf(req.params.id, req.who.id)).map((p) => ({ ...p, color: colorOf(p.id) }))
  })

  /** Tell somebody that they were mentioned. Several times in a row in one doc is told once. */
  app.post<{ Params: { id: string }; Body: any }>('/api/modules/:id/mention', async (req) => {
    const [module, { who }] = [req.params.id, req]
    await need(who.id, module, 2, 'canEdit')
    if (who.guest) refuse(403, 'Mentioning people takes an account.')
    const b = body(req)
    const [object, person, at] = [text(b.object, 64, 'Doc'), text(b.person, 64, 'Person'), text(b.at, 16, 'Place')]
    if (!/^[\w-]+$/.test(at)) refuse(400, 'That is not a place in a doc.')
    const doc = (await readModule(module)).objects.find((o) => o.id === object && o.type === 'doc') ?? refuse(404, 'That doc is gone.')
    if (person === who.id || !(await reaching([person], module)).length) refuse(400, 'That person can’t open this module.')
    const key = `${who.id} ${person} ${module} ${object}`
    if (Date.now() - (told.get(key) ?? 0) < PAUSE) return { told: false }
    for (const [k, t] of told) if (Date.now() - t > PAUSE) told.delete(k)
    told.set(key, Date.now())
    await notify([person], `${who.name} mentioned you in “${doc.text.trim() || 'Untitled'}”.`, module, `/m/${module}/o/${object}#${at}`)
    return { told: true }
  })

  /** Every doc this person can open. The app sorts them into the module it is showing. */
  app.get('/api/docs', async (req): Promise<DocPage[]> => {
    const ids = (await treeOf(req.who.id)).map((t) => t.id)
    return rows(
      `SELECT module_id AS module, object_id AS object, title, words, page, (extract(epoch FROM made_at) * 1000)::float8 AS made
       FROM doc_page WHERE module_id = ANY($1) ORDER BY made_at, object_id`, [[...ids, `home_${req.who.id}`]])
  })
}
