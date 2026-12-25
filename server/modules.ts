import type { FastifyInstance } from 'fastify'
import {
  HUES, assetsOf, clean, cleanGroup, newId, relink, slim,
  type Group, type Obj, type Rank, type RiftFile, type RiftModule, type TreeModule,
} from '../shared/model.ts'
import { unshape } from '../shared/shapes.ts'
import { access, followParent, need, setOwners, subtree, trashOf, treeOf } from './access.ts'
import { assetAt, assetSrc, mapBody, relinkBody } from '../shared/body.ts'
import { fromY } from '../shared/live.ts'
import { isFilm, linkAssets, saveAsset, sniff, wholeAsset } from './assets.ts'
import type { Who } from './auth.ts'
import { carryComments, moveComments } from './comments.ts'
import { row, rows, tx, type Sql } from './db.ts'
import { keepPages } from './pages.ts'
import { accessChanged, docFrom, edit, notify, readModule, toY, treeChanged, type Content } from './docs.ts'
import { body, refuse, text } from './http.ts'
import { dropUnused, roomFor, roomForCopy } from './limits.ts'
import { log } from './metrics.ts'
import { grant, offer } from './shares.ts'
import { carryTasks, moveTasks, retitle } from './tasks.ts'

/** The most that videos may add to a .rift file. A file can be 200 MB, and grows by a third as text. */
const FILMS_OUT = 100e6
const hue = (v: unknown) => (HUES.includes(v as any) ? (v as string) : 'blue')

/** Everything nested directly in a home space is a top-level module. */
const asParent = (who: Who, v: unknown): string | null => {
  if (v == null || v === `home_${who.id}`) return null
  return typeof v === 'string' ? v : refuse(400, 'Unknown parent module.')
}

type NewModule = { parentId: string | null; title: string; color: string; content: Content; id?: string }

/**
 * Store a new module. Inside a space you own it simply belongs to that space.
 * Anywhere else it is yours from the start.
 */
export async function insert(who: Who, m: NewModule, on?: Sql) {
  const id = m.id ?? newId()
  await rows(
    `INSERT INTO module(id, parent_id, title, color, created_by, doc, objects) VALUES ($1, $2, $3, $4, $5, $6, $7)`,
    [id, m.parentId, m.title, hue(m.color), who.id, Buffer.from(docFrom(m.content)), m.content.objects.length],
    on,
  )
  const mine = !m.parentId || (await access(who.id, m.parentId, on)).rank < 4
  if (mine && !who.guest) await rows('INSERT INTO member VALUES ($1, $2, 4)', [id, who.id], on)
  await keepPages(id, m.content.objects, on)
  return id
}

/** Put a module under a parent (or at the top level), bringing it back from the trash if needed. */
async function attach(who: Who, moduleId: string, parentId: string | null, on: Sql) {
  const m = await row('SELECT parent_id, kind FROM module WHERE id = $1', [moduleId], on)
  const a = await access(who.id, moduleId, on)
  if (!m || m.kind !== 'module' || !a.rank) return refuse(404, 'That module no longer exists.')
  const moving = m.parent_id !== parentId
  // Moving changes who else can see a module, so it takes as much trust as deleting it.
  const ok = moving ? a.canDelete && (parentId || a.rank === 4) : a.canDelete || !a.trashed
  if (!ok) refuse(403, "Your role in this module doesn't allow moving it.")
  if (parentId) {
    await need(who.id, parentId, 2, 'canEdit', on)
    if ((await subtree(moduleId, on)).includes(parentId)) refuse(400, "A module can't go inside itself.")
  }
  // Nobody loses ownership because a module moved.
  if (moving) await setOwners(moduleId, a.owners, on)
  await rows('UPDATE module SET parent_id = $2, archived_at = NULL, place = CASE WHEN $3 THEN NULL ELSE place END WHERE id = $1', [moduleId, parentId, moving], on)
  await followParent(moduleId, on)
}

/** Drop cards of modules this person can't see, and the connectors that point at them. */
export function visibleTo(tree: TreeModule[], parentId: string, objects: Obj[]): Obj[] {
  const mine = new Set(tree.filter((t) => t.parentId === parentId).map((t) => t.id))
  const gone = new Set(objects.filter((o) => o.type === 'module' && !mine.has(o.module!)).map((o) => o.id))
  if (!gone.size) return objects
  return objects.filter((o) => !gone.has(o.id) && !gone.has(o.from?.id ?? '') && !gone.has(o.to?.id ?? ''))
}

/** Copy out a module with everything nested in it that this person can see. */
export async function copyOut(who: Who, moduleId: string): Promise<RiftModule> {
  const tree = await treeOf(who.id)
  const go = async (id: string): Promise<RiftModule> => {
    const m = tree.find((t) => t.id === id)!
    const c = await readModule(id)
    const kids = tree.filter((t) => t.parentId === id)
    const modules: RiftModule[] = []
    for (const k of kids) modules.push(await go(k.id))
    const objects = [...visibleTo(tree, id, c.objects).map(slim), ...kids.flatMap((k) => k.place ?? [])]
    return { id, title: m.title, color: m.color, background: c.background, private: m.private, groups: c.groups, modules, objects }
  }
  return go(moduleId)
}

type Planted = { id: string; ids: Map<string, string> }

/**
 * Create modules from a copy. Ids are always new, so a file can be imported twice.
 * `ids` in the result maps the old module ids to the new ones.
 */
export async function plant(who: Who, root: RiftModule, parentId: string | null, assetFor: (id: string) => string | undefined, on?: Sql): Promise<Planted> {
  const all = new Map<string, string>()
  const work = async (c: Sql) => {
    // Links between modules of the copy lead to the copies, so every new id is known up front.
    const names = new Map<string, string>()
    const name = (m: any, depth: number) => {
      if (names.size > 2000 || depth > 200) refuse(400, 'This file has too many nested modules.')
      if (m && typeof m === 'object') { names.set(String(m.id), newId()); for (const k of Array.isArray(m.modules) ? m.modules : []) name(k, depth + 1) }
    }
    name(root, 0)
    const go = async (m: any, parent: string | null, depth: number): Promise<string> => {
      if (!m || typeof m !== 'object') refuse(400, 'This .rift file is damaged.')
      // Children need their parent's id, so insert it empty and fill it in after.
      const title = typeof m.title === 'string' && m.title.trim() ? m.title.trim().slice(0, 120) : 'Untitled'
      const self = await insert(who, { parentId: parent, title, color: m.color, content: { objects: [], groups: [], background: 'paper' }, id: all.has(String(m.id)) ? newId() : names.get(String(m.id)) }, c)
      all.set(String(m.id), self)
      const ids = new Map<string, string>()
      const hidden = new Map<string, Obj[]>()
      for (const k of Array.isArray(m.modules) ? m.modules : []) {
        const id = await go(k, self, depth + 1)
        ids.set(String(k?.id), id)
        if (k?.private === true) hidden.set(`p:${id}`, [])
      }
      let objects: Obj[] = []
      const renamed = new Map<string, string>()
      const drawn = unshape(Array.isArray(m.objects) ? m.objects.slice(0, 50_000) : [], Array.isArray(m.groups) ? m.groups.slice(0, 2000) : [])
      for (const raw of drawn.objects) {
        const o = clean(raw)
        if (!o) continue
        o.holds = null
        o.href = relink(o.href, names)
        if (o.type === 'module') {
          const to = ids.get(o.module!)
          if (!to) continue
          renamed.set(o.id, `p:${to}`)
          o.module = to
          o.id = `p:${to}`
        }
        if (o.type === 'image') {
          const to = assetFor(o.asset!)
          if (!to) continue
          o.asset = to
          // Without its video, the still is left as a picture.
          o.film = (o.film && assetFor(o.film)) || null
          for (const a of assetsOf(o)) await rows('INSERT INTO asset_use VALUES ($1, $2) ON CONFLICT DO NOTHING', [a, self], c)
        }
        if (o.body) {
          const shown = new Set<string>()
          o.body = mapBody(relinkBody(o.body, names), (n) => {
            const was = n.type === 'media' ? assetAt(n.attrs!.src) : null
            if (!was) return n
            const { poster, ...attrs } = n.attrs!
            const to = assetFor(was)
            const still = assetFor(assetAt(poster) ?? '')
            for (const a of [to, still]) if (a) shown.add(a)
            if (to) return { ...n, attrs: { ...attrs, src: assetSrc(to), ...(still && { poster: assetSrc(still) }) } }
            // Without its video, the still is left as a picture.
            const { kind: _, ...rest } = attrs
            return still ? { ...n, attrs: { ...rest, src: assetSrc(still) } } : null
          })
          for (const a of shown) await rows('INSERT INTO asset_use VALUES ($1, $2) ON CONFLICT DO NOTHING', [a, self], c)
        }
        objects.push(o)
      }
      for (const o of objects) {
        for (const end of ['from', 'to'] as const) {
          const a = o[end]
          if (a && renamed.has(a.id)) o[end] = { ...a, id: renamed.get(a.id)! }
        }
      }
      // Private cards and their connectors stay out of the parent's shared document.
      objects = objects.filter((o) => {
        const p = hidden.get(o.id) ?? hidden.get(o.from?.id ?? '') ?? hidden.get(o.to?.id ?? '')
        p?.push(o)
        return !p
      })
      for (const [card, place] of hidden) {
        await rows('UPDATE module SET private = true, place = $2 WHERE id = $1', [card.slice(2), JSON.stringify(place.map(slim))], c)
      }
      const content: Content = {
        objects,
        groups: drawn.groups.map(cleanGroup).filter((g): g is Group => !!g),
        background: typeof m.background === 'string' && /^[a-z]+(\.soft)?$/.test(m.background) ? m.background : 'paper',
      }
      await rows('UPDATE module SET doc = $2, objects = $3 WHERE id = $1', [self, Buffer.from(docFrom(content)), objects.length], c)
      await keepPages(self, objects, c)
      return self
    }
    return { id: await go(root, parentId, 0), ids: all }
  }
  return on ? work(on) : tx(work)
}

/** Images really used by the modules in a copy; nothing else may be carried along with it. */
export async function imagesOf(m: RiftModule, found = new Set<string>()): Promise<Set<string>> {
  for (const u of await rows('SELECT asset_id FROM asset_use WHERE module_id = $1', [m.id])) found.add(u.asset_id)
  for (const k of m.modules) await imagesOf(k, found)
  return found
}

/** Take a module's card, and connectors attached to it, off its parent's canvas. */
async function lift(parentId: string, moduleId: string): Promise<Obj[]> {
  const out: Obj[] = []
  await edit(parentId, null, (objects) => {
    const all = [...objects].map(([id, m]) => clean(fromY(m, id))).filter((o): o is Obj => !!o)
    const cards = new Set(all.filter((o) => o.module === moduleId).map((o) => o.id))
    for (const o of all) {
      if (!cards.has(o.id) && !cards.has(o.from?.id ?? '') && !cards.has(o.to?.id ?? '')) continue
      out.push(o)
      objects.delete(o.id)
    }
  })
  return out
}

/** Move a module out of the space it sits in, to its owners' top level, and tell that space's owners. */
async function moveOut(who: Who, moduleId: string, owners: string[], message: (title: string, space: string) => string) {
  const m = await row('SELECT m.title, m.parent_id, p.title AS space FROM module m JOIN module p ON p.id = m.parent_id WHERE m.id = $1', [moduleId])
  const above = await access(who.id, m.parent_id)
  await lift(m.parent_id, moduleId)
  await tx(async (c) => {
    await setOwners(moduleId, owners, c)
    await rows('UPDATE module SET parent_id = NULL, place = NULL WHERE id = $1', [moduleId], c)
  })
  const tell = [...new Set([...above.owners, ...owners])].filter((u) => u !== who.id)
  await notify(tell, message(m.title, m.space))
  log('detach', who.id, moduleId)
}

/** Delete a module in the trash for good. Modules inside it that belong to other people move to their owners' top level. */
export async function erase(moduleId: string, c: Sql) {
  for (const id of (await subtree(moduleId, c)).slice(1)) {
    const p = await row('SELECT parent_id FROM module WHERE id = $1', [id], c)
    const stranded = p.parent_id && (await access('', p.parent_id, c)).trashed && !(await access('', id, c)).trashed
    if (stranded) await rows('UPDATE module SET parent_id = NULL WHERE id = $1', [id], c)
  }
  await rows('DELETE FROM module WHERE id = $1', [moduleId], c)
  await dropUnused(c)
}

/** Leave word where objects went. Moving back wipes out the trail that led away. */
async function rememberMove(from: string, to: string, ids: Record<string, string>) {
  const [was, now] = [Object.keys(ids), Object.values(ids)]
  await rows('DELETE FROM moved WHERE module_id = $1 AND object_id = ANY($2)', [to, now])
  await rows(`INSERT INTO moved SELECT DISTINCT ON (w) $1, w, $2, n FROM unnest($3::text[], $4::text[]) AS x(w, n)
    ON CONFLICT (module_id, object_id) DO UPDATE SET to_module = $2, to_object = EXCLUDED.to_object`, [from, to, was, now])
}

/** Where an object is by now, following every move since the link was made. */
export async function nowAt(module: string, object: string) {
  for (let i = 0; i < 100; i++) {
    const next = await row('SELECT to_module, to_object FROM moved WHERE module_id = $1 AND object_id = $2', [module, object])
    if (!next) break
    ;[module, object] = [next.to_module, next.to_object]
  }
  return { module, object }
}

export function moduleRoutes(app: FastifyInstance) {
  app.get('/api/tree', async (req) => treeOf(req.who.id))
  app.get('/api/trash', async (req) => trashOf(req.who.id))

  app.post<{ Body: any }>('/api/modules', async (req) => {
    const { who } = req
    const b = body(req)
    const parentId = asParent(who, b.parentId)
    if (parentId) await need(who.id, parentId, 2, 'canEdit')
    else if (who.guest) refuse(403, 'Guests can only add modules inside one they were invited to.')
    const objects = (Array.isArray(b.objects) ? b.objects : []).map(clean).filter((o: Obj | null): o is Obj => !!o)
    const groups = (Array.isArray(b.groups) ? b.groups : []).map(cleanGroup).filter((g: any) => !!g)
    const holds: string[] = Array.isArray(b.holds) ? b.holds.filter((h: unknown) => typeof h === 'string') : []
    await roomFor(who, parentId, { modules: 1, bytes: 1 })
    const id = await tx(async (c) => {
      const made = await insert(who, { parentId, title: text(b.title ?? 'Untitled', 120, 'The title'), color: b.color, content: { objects, groups, background: 'paper' } }, c)
      for (const h of holds) await attach(who, h, made, c)
      await linkAssets(who, objects.flatMap(assetsOf), made, c)
      return made
    })
    if (objects.length) {
      const from = parentId ?? `home_${who.id}`
      await carryComments(from, id)
      await carryTasks(from, id)
      await rememberMove(from, id, Object.fromEntries(objects.map((o: Obj) => [o.id, o.id])))
    }
    log('module', who.id, id)
    treeChanged()
    return { id }
  })

  app.patch<{ Params: { id: string }; Body: any }>('/api/modules/:id', async (req) => {
    await need(req.who.id, req.params.id, 3)
    const { title, color } = body(req)
    if (title !== undefined) {
      await rows('UPDATE module SET title = $2 WHERE id = $1', [req.params.id, text(title, 120, 'The title')])
      await retitle(req.params.id)
    }
    if (color !== undefined) await rows('UPDATE module SET color = $2 WHERE id = $1', [req.params.id, hue(color)])
    treeChanged()
    return {}
  })

  /** Where a private module's card sits on its parent's canvas. */
  app.put<{ Params: { id: string }; Body: any }>('/api/modules/:id/place', async (req) => {
    const { who, params } = req
    await need(who.id, params.id, 1)
    const m = await row('SELECT parent_id, private FROM module WHERE id = $1', [params.id])
    if (!m.parent_id || !m.private) refuse(400, 'Only private modules inside another one are placed this way.')
    await need(who.id, m.parent_id, 2, 'canEdit')
    const card = `p:${params.id}`
    const list = (Array.isArray(body(req).objects) ? body(req).objects.slice(0, 500) : []).map(clean)
      .filter((o: Obj | null) => o && (o.id === card ? o.module === params.id : o.type === 'link' && [o.from?.id, o.to?.id].includes(card)))
    await rows('UPDATE module SET place = $2 WHERE id = $1', [params.id, JSON.stringify(list.map(slim))])
    treeChanged()
    return {}
  })

  app.post<{ Params: { id: string }; Body: any }>('/api/modules/:id/attach', async (req) => {
    const { who } = req
    const parentId = asParent(who, body(req).parentId)
    if (!parentId && who.guest) refuse(403, 'Guests have no space of their own.')
    const holds: unknown[] = Array.isArray(body(req).holds) ? body(req).holds : []
    await tx(async (c) => {
      await attach(who, req.params.id, parentId, c)
      for (const h of holds) {
        const child = typeof h === 'string' && (await row('SELECT parent_id FROM module WHERE id = $1', [h], c))
        if (child && child.parent_id === parentId) await attach(who, h as string, req.params.id, c)
      }
    })
    await carryComments(parentId ?? `home_${who.id}`, req.params.id)
    await carryTasks(parentId ?? `home_${who.id}`, req.params.id)
    void accessChanged()
    return {}
  })

  /** Whether moving modules here would let someone in or lock someone out. Tries it, looks, and takes it back. */
  app.post<{ Params: { id: string }; Body: any }>('/api/modules/:id/bring/check', async (req) => {
    const { who, params: { id } } = req
    const parentId = asParent(who, id)
    const modules = (Array.isArray(body(req).modules) ? body(req).modules : []).filter((x: unknown) => typeof x === 'string').slice(0, 200) as string[]
    const [gain, lose] = [new Set<string>(), new Set<string>()]
    const link = { gain: false, lose: false }
    const undo = Symbol()
    await tx(async (c) => {
      await need(who.id, id, 2, 'canEdit', c)
      for (const m of modules) {
        const now = await need(who.id, m, 1, undefined, c)
        if (!now.canDelete) refuse(403, "Your role in this module doesn't allow moving it.")
        const people = await rows<{ id: string; name: string }>(
          `WITH RECURSIVE up AS (SELECT id, parent_id FROM module WHERE id = ANY($1) UNION SELECT p.id, p.parent_id FROM module p JOIN up ON p.id = up.parent_id)
           SELECT DISTINCT u.id, u.name FROM up JOIN member mm ON mm.module_id = up.id JOIN "user" u ON u.id = mm.user_id WHERE u.banned IS NOT TRUE AND u.id <> $2`, [[m, id], who.id], c)
        const open = async () => ({
          who: new Set((await Promise.all(people.map(async (p) => ((await access(p.id, m, c)).rank ? p.id : '')))).filter(Boolean)),
          link: !!(await row(`WITH RECURSIVE up AS (SELECT id, parent_id, private, link_token FROM module WHERE id = $1
            UNION ALL SELECT p.id, p.parent_id, p.private, p.link_token FROM module p JOIN up ON p.id = up.parent_id AND NOT up.private)
            SELECT 1 FROM up WHERE link_token IS NOT NULL LIMIT 1`, [m], c)),
        })
        const before = await open()
        await attach(who, m, parentId, c)
        const after = await open()
        for (const p of people) if (before.who.has(p.id) !== after.who.has(p.id)) (after.who.has(p.id) ? gain : lose).add(p.name)
        if (before.link !== after.link) link[after.link ? 'gain' : 'lose'] = true
      }
      throw undo
    }).catch((e) => { if (e !== undo) throw e })
    return { gain: [...gain], lose: [...lose], link }
  })

  /** Where an object is now, for links to one that has moved. Says nothing about places this person can't open. */
  app.get<{ Querystring: { module?: string; object?: string } }>('/api/where', async (req) => {
    const gone = () => refuse(404, 'That isn’t there any more, or it isn’t shared with you.')
    const { module, object } = await nowAt(req.query.module || `home_${req.who.id}`, req.query.object ?? '')
    const a = await access(req.who.id, module)
    if (!a.rank || a.trashed || !(await readModule(module)).objects.some((o) => o.id === object)) gone()
    return { module: module === `home_${req.who.id}` ? null : module, object }
  })

  /**
   * Let objects move here from another canvas. It takes editing rights on both sides. The apps
   * then change the two drawings themselves; this moves what lives outside them.
   */
  app.post<{ Params: { id: string }; Body: any }>('/api/modules/:id/bring', async (req) => {
    const { who, params: { id } } = req
    const b = body(req)
    const strings = (v: unknown) => (Array.isArray(v) ? v.slice(0, 5000).filter((x): x is string => typeof x === 'string') : [])
    const from = String(b.from)
    if (from === id) refuse(400, 'Those are here already.')
    const [parentId, source] = [asParent(who, id), asParent(who, from)]
    await tx(async (c) => {
      await need(who.id, id, 2, 'canEdit', c)
      await need(who.id, from, 2, 'canEdit', c)
      for (const m of strings(b.modules)) {
        const now = await row('SELECT parent_id FROM module WHERE id = $1 FOR UPDATE', [m], c)
        if (source && now?.parent_id !== source) refuse(409, 'One of these modules has just been moved by someone else.')
        await attach(who, m, parentId, c)
      }
    })
    await linkAssets(who, strings(b.assets), id)
    const ids = Object.fromEntries(Object.entries(b.ids ?? {}).slice(0, 50_000).map(([k, v]) => [k.slice(0, 64), String(v).slice(0, 64)]))
    await moveComments(from, id, ids)
    await moveTasks(from, id, ids)
    await rememberMove(from, id, ids)
    if (strings(b.modules).length) void accessChanged()
    return {}
  })

  app.post<{ Params: { id: string } }>('/api/modules/:id/trash', async (req) => {
    await need(req.who.id, req.params.id, 2, 'canDelete')
    const r = await row(`UPDATE module SET archived_at = now() WHERE id = $1 AND kind = 'module' RETURNING parent_id`, [req.params.id])
    if (!r) refuse(400, "Your home can't be deleted.")
    // Undoing "Make module" puts its objects back on the parent first.
    if (r.parent_id || !req.who.guest) {
      const up = r.parent_id ?? `home_${req.who.id}`
      await carryComments(req.params.id, up)
      await carryTasks(req.params.id, up)
    }
    log('trash', req.who.id, req.params.id)
    void accessChanged()
    return {}
  })

  /** Send someone else's module out of a space you own, back to its owners' top level. */
  app.post<{ Params: { id: string } }>('/api/modules/:id/detach', async (req) => {
    const m = await row('SELECT parent_id FROM module WHERE id = $1', [req.params.id])
    const a = await need(req.who.id, req.params.id, 1)
    if (!m.parent_id) refuse(400, 'That module is already at the top level.')
    await need(req.who.id, m.parent_id, 4)
    await moveOut(req.who, req.params.id, a.owners, (title, space) => `${req.who.name} moved “${title}” out of “${space}”. It's in your home now.`)
    void accessChanged()
    return {}
  })

  app.post<{ Params: { id: string } }>('/api/modules/:id/restore', async (req) => {
    const a = await access(req.who.id, req.params.id)
    if (!a.canDelete || (await row('SELECT gone_with FROM module WHERE id = $1', [req.params.id])).gone_with) refuse(404, 'That module is gone, or not yours to restore.')
    await rows('UPDATE module SET archived_at = NULL WHERE id = $1', [req.params.id])
    treeChanged()
    return {}
  })

  app.delete<{ Params: { id: string } }>('/api/modules/:id', async (req) => {
    const a = await access(req.who.id, req.params.id)
    if (!a.canDelete) refuse(404, 'That module is gone, or not yours to delete.')
    const m = await row('SELECT archived_at, gone_with FROM module WHERE id = $1', [req.params.id])
    if (m?.gone_with) refuse(404, 'That module is gone, or not yours to delete.')
    if (!m?.archived_at) refuse(400, 'Move it to the trash first.')
    await tx((c) => erase(req.params.id, c))
    log('delete', req.who.id, req.params.id)
    void accessChanged()
    return {}
  })

  app.get<{ Params: { id: string } }>('/api/modules/:id/preview', async (req, reply) => {
    await need(req.who.id, req.params.id, 1)
    const c = await readModule(req.params.id)
    const tree = await treeOf(req.who.id)
    const places = tree.filter((t) => t.parentId === req.params.id).flatMap((t) => t.place ?? [])
    reply.header('cache-control', 'private, no-cache')
    return {
      background: c.background,
      groups: c.groups.filter((g) => g.hidden || g.faded),
      objects: [...visibleTo(tree, req.params.id, c.objects).slice(-3000).map(slim), ...places],
    }
  })

  app.get<{ Params: { id: string } }>('/api/modules/:id/export', async (req) => {
    await need(req.who.id, req.params.id, 1)
    const root = await copyOut(req.who, req.params.id)
    const assets: Record<string, string> = {}
    // A .rift file is read in one go, so videos only come along while it stays small.
    let films = FILMS_OUT
    const left = new Set<string>()
    const collect = async (m: RiftModule): Promise<void> => {
      for (const id of m.objects.flatMap((o) => assetsOf(o as Obj))) {
        if (assets[id] || left.has(id)) continue
        const a = await row(
          'SELECT mime, size, data FROM asset JOIN asset_use u ON u.asset_id = id WHERE id = $1 AND u.module_id = $2', [id, m.id])
        if (!a?.size) continue
        if (!a.data && (films -= a.size) < 0) { films += a.size; left.add(id); continue }
        assets[id] = `data:${a.mime};base64,${(await wholeAsset(id, a)).toString('base64')}`
      }
      for (const k of m.modules) await collect(k)
    }
    await collect(root)
    log('export', req.who.id, req.params.id)
    return { type: 'rift', version: 1, root, assets, ...(left.size && { left: left.size }) } satisfies RiftFile
  })

  app.post<{ Querystring: { parent?: string }; Body: RiftFile }>('/api/import', { bodyLimit: 200 * 1024 * 1024 }, async (req) => {
    const { who } = req
    const parentId = asParent(who, req.query.parent)
    if (parentId) await need(who.id, parentId, 2, 'canEdit')
    else if (who.guest) refuse(403, 'Guests have no space of their own.')
    const f = req.body
    if (f?.type !== 'rift' || !f.root) refuse(400, "That isn't a .rift file.")
    if (f.version !== 1) refuse(400, 'This file was made by a newer version of Rift.')
    const pictures = Object.entries(f.assets ?? {}).flatMap(([old, url]): [string, Buffer][] => {
      const m = /^data:[\w/+.-]+;base64,(.+)$/s.exec(String(url))
      return m ? [[old, Buffer.from(m[1], 'base64')]] : []
    })
    await roomForCopy(who, parentId, [f.root])
    const largest = (film: boolean) => Math.max(0, ...pictures.filter(([, p]) => isFilm(sniff(p)) === film).map(([, p]) => p.length))
    if (pictures.length) await roomFor(who, parentId, { bytes: pictures.reduce((n, [, p]) => n + p.length, 0), picture: largest(false), video: largest(true) })
    const ids = new Map<string, string>()
    for (const [old, p] of pictures) ids.set(old, await saveAsset(p, true))
    const { id } = await plant(who, f.root, parentId, (a) => ids.get(a))
    log('import', who.id, id)
    treeChanged()
    return { id }
  })

  app.post<{ Params: { id: string }; Body: any }>('/api/modules/:id/duplicate', async (req) => {
    const { who } = req
    await need(who.id, req.params.id, 1)
    const parentId = asParent(who, body(req).parentId)
    if (parentId) {
      await need(who.id, parentId, 2, 'canEdit')
      if ((await subtree(req.params.id)).includes(parentId)) refuse(400, "A module can't be copied into itself.")
    } else if (who.guest) refuse(403, 'Guests have no space of their own.')
    const snap = await copyOut(who, req.params.id)
    const ok = await imagesOf(snap)
    await roomForCopy(who, parentId, [snap], ok)
    const { id } = await plant(who, snap, parentId, (a) => (ok.has(a) ? a : undefined))
    log('module', who.id, id)
    treeChanged()
    return { id }
  })

  // ── Sharing ────────────────────────────────────────────────────────────────

  app.get<{ Params: { id: string } }>('/api/modules/:id/sharing', async (req) => {
    if (req.who.guest) refuse(403, 'Guests can’t see who else has access.')
    const a = await need(req.who.id, req.params.id, 1)
    const m = await row('SELECT title, private, parent_id, link_token, link_rank, review_first, no_snapshots FROM module WHERE id = $1', [req.params.id])
    const people = await rows(
      `SELECT u.id, u.name, u.email, mm.rank, mm.can_delete AS "canDelete", mm.can_manage AS "canManage"
       FROM member mm JOIN "user" u ON u.id = mm.user_id WHERE mm.module_id = $1 ORDER BY mm.rank DESC, u.name`, [req.params.id])
    // Asked, but not answered yet.
    const waiting = await rows(
      `SELECT u.id, u.name, u.email, r.rank, r.can_delete AS "canDelete", r.can_manage AS "canManage"
       FROM share_request r JOIN "user" u ON u.id = r.user_id WHERE r.module_id = $1 ORDER BY u.name`, [req.params.id])
    // People who get in through a parent, so the list never looks emptier than it is.
    const above = await rows(
      `WITH RECURSIVE up AS (
         SELECT parent_id AS id FROM module WHERE id = $1
         UNION ALL SELECT p.parent_id FROM module p JOIN up ON p.id = up.id WHERE p.parent_id IS NOT NULL)
       SELECT DISTINCT u.id, u.name, u.email FROM up JOIN member mm ON mm.module_id = up.id JOIN "user" u ON u.id = mm.user_id
       WHERE u.id NOT IN (SELECT user_id FROM member WHERE module_id = $1) ORDER BY u.name`, [req.params.id])
    const inherited = []
    for (const p of above) {
      const s = await access(p.id, req.params.id)
      if (s.rank) inherited.push({ ...p, rank: s.rank })
    }
    inherited.sort((x, y) => y.rank - x.rank)
    return {
      access: { rank: a.rank, canEdit: a.canEdit, canDelete: a.canDelete, canManage: a.canManage, canSnapshot: a.canSnapshot },
      reviewFirst: m.review_first, snapshots: !m.no_snapshots,
      // Going private here would take the module out of someone else's tree.
      leaves: !!m.parent_id && !(await access(req.who.id, m.parent_id)).above,
      title: m.title, private: m.private, nested: !!m.parent_id, people, waiting, inherited,
      link: a.canManage && m.link_token ? { token: m.link_token, rank: m.link_rank as Rank } : null,
    }
  })

  /** Add someone or change their role. Owners add co-owners; nobody demotes an owner but themselves. */
  app.put<{ Params: { id: string; user: string }; Body: any }>('/api/modules/:id/people/:user', async (req) => {
    const { who, params } = req
    const b = body(req)
    const self = params.user === who.id
    const rank: Rank = [1, 2, 3, 4].includes(b.rank) ? b.rank : refuse(400, 'Pick a role.')
    if (!(await row('SELECT 1 FROM "user" WHERE id = $1 AND banned IS NOT TRUE', [params.user]))) refuse(404, 'That person has no active account.')
    const news = await tx(async (c): Promise<'joined' | 'asked' | null> => {
      const me = await need(who.id, params.id, 3, 'canManage', c)
      const now = await row('SELECT rank, can_delete, can_manage FROM member WHERE module_id = $1 AND user_id = $2 FOR UPDATE', [params.id, params.user], c)
      const asked = await row('SELECT rank, can_delete, can_manage FROM share_request WHERE module_id = $1 AND user_id = $2 FOR UPDATE', [params.id, params.user], c)
      const was = now ?? asked
      if (rank === 4 && me.rank < 4) refuse(403, 'Only an owner can add another owner.')
      if (was?.rank === 4 && rank < 4) {
        if (now && !self) refuse(403, 'Owners can’t demote each other. They can only step down themselves.')
        if (me.rank < 4) refuse(403, 'Only an owner can change an invited owner.')
        if (now) await stepDown(params.id, who.id, c)
      }
      if (me.rank < 4 && was?.can_manage && !self) refuse(403, 'Only an owner can change someone who manages people.')
      const extras = rank === 3 && me.rank === 4
      const role = {
        rank,
        canDelete: extras ? b.canDelete === true : rank === 3 && !!was?.can_delete,
        canManage: extras ? b.canManage === true : rank === 3 && !!was?.can_manage,
      }
      // People who can already open it just get the new role. Everyone else is asked first.
      if (now || (await access(params.user, params.id, c)).rank) {
        await grant(params.id, params.user, role, me.owners, c)
        await rows('DELETE FROM share_request WHERE module_id = $1 AND user_id = $2', [params.id, params.user], c)
        return null
      }
      const joined = await offer(params.id, params.user, who.id, role, me.owners, c)
      return joined ? 'joined' : asked ? null : 'asked'
    })
    if (news) {
      const { title } = await row('SELECT title FROM module WHERE id = $1', [params.id])
      if (news === 'joined') await notify([params.user], `${who.name} shared “${title}” with you. It’s on your canvas.`, params.id)
      else await notify([params.user], `${who.name} wants to share “${title}” with you.`, null, '/settings/sharing')
    }
    log('share', who.id, params.id)
    void accessChanged()
    return { waiting: news === 'asked' }
  })

  /** Remove someone, leave, or withdraw a request they haven't answered. */
  app.delete<{ Params: { id: string; user: string } }>('/api/modules/:id/people/:user', async (req) => {
    const { who, params } = req
    const self = params.user === who.id
    await tx(async (c) => {
      const me = await need(who.id, params.id, 1, undefined, c)
      const now = await row('SELECT rank, can_manage FROM member WHERE module_id = $1 AND user_id = $2 FOR UPDATE', [params.id, params.user], c)
      if (!now && !self) {
        const asked = await row('SELECT rank, can_manage FROM share_request WHERE module_id = $1 AND user_id = $2 FOR UPDATE', [params.id, params.user], c)
        if (!me.canManage || (me.rank < 4 && (asked?.rank === 4 || asked?.can_manage))) refuse(403, "Your role in this module doesn't allow that.")
        await rows('DELETE FROM share_request WHERE module_id = $1 AND user_id = $2', [params.id, params.user], c)
        return
      }
      if (!self) {
        if (!me.canManage) refuse(403, "Your role in this module doesn't allow that.")
        if (now?.rank === 4) refuse(403, 'Owners can’t remove each other. They can only step down themselves.')
        if (me.rank < 4 && now?.can_manage) refuse(403, 'Only an owner can remove someone who manages people.')
      } else if (now?.rank === 4) await stepDown(params.id, who.id, c)
      await rows('DELETE FROM member WHERE module_id = $1 AND user_id = $2', [params.id, params.user], c)
      await rows('DELETE FROM shelf WHERE module_id = $1 AND user_id = $2', [params.id, params.user], c)
      if (self) await rows('DELETE FROM link_grant WHERE module_id = $1 AND subject = $2', [params.id, who.id], c)
    })
    void accessChanged()
    return {}
  })

  /** Check that a module still has an active owner once this one steps down. */
  async function stepDown(moduleId: string, userId: string, c: Sql) {
    const m = await row('SELECT parent_id, private FROM module WHERE id = $1 FOR UPDATE', [moduleId], c)
    const others = await row('SELECT 1 FROM member JOIN "user" u ON u.id = user_id WHERE module_id = $1 AND rank = 4 AND user_id <> $2 AND u.banned IS NOT TRUE', [moduleId, userId], c)
    // Without owners of its own, a nested module goes back to its parent's owners.
    if (!others && (!m.parent_id || m.private)) refuse(400, 'You’re the only owner. Add another owner before stepping down.')
  }

  /**
   * Private: hidden from everyone but the owners above and people added directly.
   * Whoever owns a tree sees all of it, so making your module private inside
   * someone else's tree means it leaves that tree for your own top level.
   */
  app.put<{ Params: { id: string }; Body: any }>('/api/modules/:id/privacy', async (req) => {
    const { who, params } = req
    const on = body(req).private === true
    const me = await need(who.id, params.id, 4)
    const m = await row('SELECT parent_id, private, place FROM module WHERE id = $1', [params.id])
    if (!m.parent_id) refuse(400, 'Top-level modules are already private until you share them.')
    if (m.private === on) return { moved: false }
    const inTheirs = !(await access(who.id, m.parent_id)).above
    const place = on && !inTheirs ? (await lift(m.parent_id, params.id)).map(slim) : null
    await rows(
      `UPDATE module SET private = $2, place = $3, link_token = CASE WHEN $2 THEN NULL ELSE link_token END, link_rank = CASE WHEN $2 THEN NULL ELSE link_rank END WHERE id = $1`,
      [params.id, on, place && JSON.stringify(place)])
    if (on && inTheirs) await moveOut(who, params.id, me.owners, (title, space) => `${who.name} made “${title}” private, so it moved out of “${space}”.`)
    if (!on && m.place) {
      await edit(m.parent_id, who, (objects) => {
        for (const o of m.place.map(clean)) if (o) objects.set(o.id, toY(o))
      })
    }
    log(on ? 'private' : 'unprivate', who.id, params.id)
    void accessChanged()
    return { moved: on && inTheirs }
  })

  /** Whether contributors work live, and whether people may take snapshots. */
  app.put<{ Params: { id: string }; Body: any }>('/api/modules/:id/rules', async (req) => {
    await need(req.who.id, req.params.id, 4)
    const b = body(req)
    await rows('UPDATE module SET review_first = COALESCE($2, review_first), no_snapshots = COALESCE($3, no_snapshots) WHERE id = $1', [
      req.params.id,
      typeof b.reviewFirst === 'boolean' ? b.reviewFirst : null,
      typeof b.snapshots === 'boolean' ? !b.snapshots : null,
    ])
    void accessChanged()
    return {}
  })

  /** Public link. `fresh` replaces the address, which locks out everyone who used the old one. */
  app.put<{ Params: { id: string }; Body: any }>('/api/modules/:id/link', async (req) => {
    const { who, params } = req
    await need(who.id, params.id, 3, 'canManage')
    const rank = body(req).rank === 2 ? 2 : 1
    if (!(await row('SELECT link_token FROM module WHERE id = $1', [params.id])).link_token) await roomFor(who, params.id, { links: 1 })
    const r = await row(
      `UPDATE module SET link_rank = $2, link_token = CASE WHEN link_token IS NULL OR $4 THEN $3 ELSE link_token END
       WHERE id = $1 AND kind = 'module' RETURNING link_token`,
      [params.id, rank, newId(24), body(req).fresh === true])
    if (!r) refuse(400, "Your home can't be shared.")
    log('link', who.id, params.id)
    void accessChanged()
    return { token: r.link_token, rank }
  })

  app.delete<{ Params: { id: string } }>('/api/modules/:id/link', async (req) => {
    await need(req.who.id, req.params.id, 3, 'canManage')
    await rows('UPDATE module SET link_token = NULL, link_rank = NULL WHERE id = $1', [req.params.id])
    await rows('DELETE FROM link_grant WHERE module_id = $1', [req.params.id])
    void accessChanged()
    return {}
  })
}
