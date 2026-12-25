import type { FastifyInstance } from 'fastify'
import * as Y from 'yjs'
import {
  assetsOf, clean, newId, relink, slim,
  type Change, type ChangeSet, type Choices, type Group, type Obj, type RiftModule, type Timeline, type TreeModule,
} from '../shared/model.ts'
import { relinkBody } from '../shared/body.ts'
import { fromY } from '../shared/live.ts'
import { unshape } from '../shared/shapes.ts'
import { access, need, treeOf } from './access.ts'
import type { Who } from './auth.ts'
import { row, rows, tx } from './db.ts'
import { edit, notify, readModule, toY, treeChanged, type Content } from './docs.ts'
import { body, refuse, text } from './http.ts'
import { log } from './metrics.ts'
import { roomFor, roomForCopy } from './limits.ts'
import { copyOut, imagesOf, plant, visibleTo } from './modules.ts'

/**
 * Snapshots, versions and merging.
 *
 * A snapshot is someone's own copy of a module (and everything nested in it that
 * they could see). Objects keep their ids, and every copied module remembers its
 * original and what the original looked like when they were last in step (`base`).
 * Comparing base, original and snapshot object by object says who changed what:
 * a change on one side only is carried over, and an object changed on both sides
 * is a conflict that a person settles.
 *
 * Nested modules are matched to their originals, so their cards are compared
 * under the original's id. Merging never deletes a nested module: one removed on
 * a side is simply left alone on the other.
 */

type Slim = Record<string, unknown>
type Saved = { objects: Slim[]; groups: Group[]; background: string }

const save = (c: Content): Saved => ({ objects: c.objects.map(slim), groups: c.groups, background: c.background })
const load = (s: Saved): Content => {
  const { objects, groups } = unshape(s.objects, s.groups ?? [])
  return { objects: objects.map(clean).filter((o): o is Obj => !!o), groups: groups as Group[], background: s.background ?? 'paper' }
}

const stable = (v: any): string =>
  Array.isArray(v) ? `[${v.map(stable).join()}]`
    : v && typeof v === 'object' ? `{${Object.keys(v).sort().map((k) => `${k}:${stable(v[k])}`).join()}}`
      : JSON.stringify(v) ?? 'null'
/** Compared without `holds`, which is only undo bookkeeping. */
const same = (a: Obj | undefined, b: Obj | undefined) =>
  a === b || (!!a && !!b && stable({ ...slim(a), holds: 0 }) === stable({ ...slim(b), holds: 0 }))

export function compare(base: Obj[], ours: Obj[], theirs: Obj[]): Change[] {
  const [b, o, t] = [base, ours, theirs].map((l) => new Map(l.map((x) => [x.id, x])))
  const out: Change[] = []
  for (const id of new Set([...o.keys(), ...t.keys(), ...b.keys()])) {
    const [vb, vo, vt] = [b.get(id), o.get(id), t.get(id)]
    if (same(vo, vt) || same(vb, vt)) continue
    if ((vo ?? vt)!.type === 'module' && (!vo || !vt) && vb) continue // removed on one side only
    const kind = !same(vb, vo) ? 'conflict' : !vt ? 'removed' : vo ? 'changed' : 'added'
    out.push({ id, kind, ours: vo ?? null, theirs: vt ?? null })
  }
  return out
}

/** Rewrite nested module cards (and connectors to them) from one side's ids to the other's. */
function renameModules(objects: Obj[], names: Map<string, string>): Obj[] {
  const card = (id: string) => (id.startsWith('p:') && names.has(id.slice(2)) ? `p:${names.get(id.slice(2))}` : id)
  return objects.map((o) => ({
    ...o,
    id: card(o.id),
    module: o.module && (names.get(o.module) ?? o.module),
    from: o.from && { ...o.from, id: card(o.from.id) },
    to: o.to && { ...o.to, id: card(o.to.id) },
    href: relink(o.href, names),
    body: o.body && relinkBody(o.body, names),
  }))
}

/** Everything one side offers the other. Object and module ids are the original's wherever it has them. */
type Bundle = {
  pairs: { origin: string; copy: string; title: string; base: Saved; theirs: Saved }[]
  /** Whole modules the receiving side doesn't have, by the id their card uses. */
  added: RiftModule[]
}

const strip = (m: RiftModule): RiftModule | null => (m.private ? null : { ...m, modules: m.modules.map(strip).filter((x): x is RiftModule => !!x) })

type Linked = { id: string; origin: string; base: Saved }
/** A snapshot's modules that still have an original, top one first. */
async function linked(tree: TreeModule[], rootId: string): Promise<Linked[]> {
  const inside = new Set([rootId])
  for (let grew = true; grew;) {
    grew = false
    for (const t of tree) if (t.parentId && inside.has(t.parentId) && !inside.has(t.id)) { inside.add(t.id); grew = true }
  }
  const r = await rows('SELECT id, origin_id, base FROM module WHERE id = ANY($1) AND origin_id IS NOT NULL AND base IS NOT NULL', [[...inside]])
  return r.map((x) => ({ id: x.id, origin: x.origin_id, base: x.base })).sort((a, b) => Number(b.id === rootId) - Number(a.id === rootId))
}

/** What the snapshot has to offer its original. Private modules inside the snapshot stay out of it. */
async function outgoing(who: Who, snapshotId: string): Promise<Bundle> {
  const tree = await treeOf(who.id)
  const pairs = await linked(tree, snapshotId)
  const names = new Map(pairs.map((p) => [p.id, p.origin]))
  const bundle: Bundle = { pairs: [], added: [] }
  for (const p of pairs) {
    if (!tree.some((t) => t.id === p.origin)) continue
    const c = await readModule(p.id)
    const hidden = new Set(tree.filter((t) => t.parentId === p.id && t.private).map((t) => t.id))
    const objects = visibleTo(tree, p.id, c.objects).filter((o) => !o.module || !hidden.has(o.module))
    for (const k of tree.filter((t) => t.parentId === p.id && !t.private && !names.has(t.id))) {
      const m = strip(await copyOut(who, k.id))
      if (m) bundle.added.push(m)
    }
    bundle.pairs.push({
      origin: p.origin, copy: p.id, title: tree.find((t) => t.id === p.origin)!.title, base: p.base,
      theirs: save({ ...c, objects: renameModules(objects, names) }),
    })
  }
  return bundle
}

/** What the original has that the snapshot doesn't. */
async function incoming(who: Who, snapshotId: string): Promise<Bundle> {
  const tree = await treeOf(who.id)
  const pairs = await linked(tree, snapshotId)
  const known = new Set(pairs.map((p) => p.origin))
  const bundle: Bundle = { pairs: [], added: [] }
  for (const p of pairs) {
    const m = tree.find((t) => t.id === p.origin)
    if (!m) continue
    const c = await readModule(p.origin)
    const objects = visibleTo(tree, p.origin, c.objects)
    for (const k of tree.filter((t) => t.parentId === p.origin && !t.private && !known.has(t.id))) {
      if (objects.some((o) => o.module === k.id)) bundle.added.push(strip(await copyOut(who, k.id))!)
    }
    bundle.pairs.push({ origin: p.origin, copy: p.id, title: m.title, base: p.base, theirs: save({ ...c, objects }) })
  }
  return bundle
}

/** The receiving side as it is now, with cards under the original's ids. */
async function receiving(b: Bundle, into: 'origin' | 'copy') {
  const names = new Map(b.pairs.map((p) => [p.copy, p.origin]))
  return Promise.all(b.pairs.map(async (p) => {
    const now = await readModule(p[into])
    const objects = into === 'copy' ? renameModules(now.objects, names) : now.objects
    return { pair: p, now: { ...now, objects }, changes: compare(load(p.base).objects, objects, load(p.theirs).objects) }
  }))
}

/** For the review screen. `can` leaves out modules this person may not merge into. */
async function review(b: Bundle, into: 'origin' | 'copy', can: (id: string) => Promise<boolean>): Promise<ChangeSet[]> {
  const out: ChangeSet[] = []
  for (const { pair, now, changes } of await receiving(b, into)) {
    if (!(await can(pair[into]))) continue
    const modules = b.added.filter((m) => changes.some((c) => c.kind === 'added' && c.theirs?.module === m.id)).map((m) => ({ id: m.id, title: m.title }))
    if (changes.length) out.push({ into: pair.origin, title: pair.title, background: now.background, changes, modules })
  }
  return out
}

async function keepVersion(moduleId: string, name: string, by: string | null, auto: boolean, content?: Content) {
  await rows('INSERT INTO version(id, module_id, name, by, auto, content) VALUES ($1, $2, $3, $4, $5, $6)', [
    newId(), moduleId, name, by, auto, JSON.stringify(save(content ?? (await readModule(moduleId))))])
}

/** Carry the chosen changes over. `author` becomes the owner of whole modules that get added. */
async function apply(b: Bundle, into: 'origin' | 'copy', choices: Choices, by: Who, author: Who, label: string, can: (id: string) => Promise<boolean>) {
  const back = new Map(b.pairs.map((p) => [p.origin, p.copy]))
  let count = 0
  for (const { pair, changes } of await receiving(b, into)) {
    const target = pair[into]
    if (!(await can(target))) continue
    const from = pair[into === 'origin' ? 'copy' : 'origin']
    const images = new Set((await rows('SELECT asset_id FROM asset_use WHERE module_id = $1', [from])).map((r) => r.asset_id))
    const put: Obj[] = []
    const drop: string[] = []
    const planted = new Map<string, string>()
    for (const c of changes) {
      const pick = choices[`${pair.origin}/${c.id}`] ?? (c.kind === 'conflict' ? 'ours' : 'theirs')
      if (pick === 'ours') continue
      if (!c.theirs) { drop.push(c.id); continue }
      let o = c.theirs
      if (o.type === 'module' && c.kind === 'added') {
        const m = b.added.find((x) => x.id === o.module)
        if (!m) continue
        const ok = await imagesOf(m)
        const made = await plant(author, m, target, (a) => (ok.has(a) ? a : undefined))
        planted.set(m.id, made.id)
        // Remember which original each half belongs to, so later merges line up.
        for (const [old, fresh] of made.ids) {
          const [snap, origin] = into === 'copy' ? [fresh, old] : [old, fresh]
          await rows('UPDATE module SET origin_id = $2, base = $3 WHERE id = $1', [
            snap, origin, JSON.stringify(save(await readModule(origin)))])
        }
      }
      if (o.asset && !images.has(o.asset)) continue
      for (const a of assetsOf(o)) if (images.has(a)) await rows('INSERT INTO asset_use(asset_id, module_id) VALUES ($1, $2) ON CONFLICT (asset_id, module_id) DO UPDATE SET idle_since = NULL', [a, target])
      if (pick === 'both' && c.ours && o.type !== 'module') o = { ...o, id: newId(), x: o.x + 24, y: o.y + 24 }
      put.push(o)
      count++
    }
    count += drop.length
    const theirs = load(pair.theirs)
    if (put.length || drop.length) {
      await keepVersion(target, label, by.id, true)
      const names = into === 'copy' ? new Map([...back, ...planted]) : planted
      const final = renameModules(put, names)
      const gone = into === 'copy' ? drop.map((id) => (id.startsWith('p:') ? `p:${back.get(id.slice(2)) ?? id.slice(2)}` : id)) : drop
      await edit(target, by, (objects, doc) => {
        for (const id of gone) objects.delete(id)
        for (const o of final) objects.set(o.id, toY(o))
        const groups = doc.getMap('groups')
        for (const g of theirs.groups) if (!groups.has(g.id) && final.some((o) => o.group === g.id)) groups.set(g.id, g)
        if (theirs.background !== pair.base.background) doc.getMap('meta').set('background', theirs.background)
      })
    }
    // Both sides now know everything in `theirs`, which makes it the new common ground.
    const known = theirs.objects.map((o) => (o.module && planted.has(o.module) && into === 'origin' ? renameModules([o], planted)[0] : o))
    await rows('UPDATE module SET base = $2 WHERE id = $1 AND origin_id = $3', [pair.copy, JSON.stringify(save({ ...theirs, objects: known })), pair.origin])
  }
  treeChanged()
  return count
}

const choicesOf = (v: any): Choices =>
  Object.fromEntries(Object.entries(v && typeof v === 'object' ? v : {}).filter(([, c]) => ['ours', 'theirs', 'both'].includes(c as string))) as Choices

export function historyRoutes(app: FastifyInstance) {
  app.get<{ Params: { id: string } }>('/api/modules/:id/timeline', async (req): Promise<Timeline> => {
    const { who, params: { id } } = req
    const a = await need(who.id, id, 1)
    const versions = await rows(
      `SELECT v.id, v.name, v.auto, u.name AS by, v.at FROM version v LEFT JOIN "user" u ON u.id = v.by
       WHERE v.module_id = $1 ORDER BY v.at DESC LIMIT 200`, [id])
    const m = await row('SELECT origin_id, base IS NOT NULL AS snapshot FROM module WHERE id = $1', [id])
    let origin: Timeline['origin'] = null
    let counts = [0, 0]
    if (m.snapshot && m.origin_id && a.rank >= 2) {
      const o = await access(who.id, m.origin_id)
      if (o.rank && !o.trashed) {
        origin = { id: m.origin_id, title: (await row('SELECT title FROM module WHERE id = $1', [m.origin_id])).title }
        const all = async () => true
        const size = (l: ChangeSet[]) => l.reduce((n, s) => n + s.changes.length, 0)
        counts = [size(await review(await incoming(who, id), 'copy', all)), size(await review(await outgoing(who, id), 'origin', all))]
      }
    }
    const proposals = await rows(
      `SELECT p.id, u.name AS by, p.by AS uid, p.note, p.at FROM proposal p JOIN "user" u ON u.id = p.by
       WHERE p.state = 'open' AND (p.origin_id = $1 OR p.source_id = $1) ORDER BY p.at`, [id])
    return {
      versions: versions.map((v) => ({ ...v, at: +v.at })),
      origin, incoming: counts[0], outgoing: counts[1],
      proposals: proposals.filter((p) => a.rank >= 3 || p.uid === who.id).map((p) => ({ id: p.id, by: p.by, note: p.note, at: +p.at, mine: p.uid === who.id })),
    }
  })

  // ── Versions ───────────────────────────────────────────────────────────────

  app.post<{ Params: { id: string }; Body: any }>('/api/modules/:id/versions', async (req) => {
    await need(req.who.id, req.params.id, 2, 'canEdit')
    const { size } = await row('SELECT COALESCE(octet_length(doc), 0) AS size FROM module WHERE id = $1', [req.params.id])
    await roomFor(req.who, req.params.id, { bytes: size + 1 })
    await keepVersion(req.params.id, text(body(req).name, 120, 'The name'), req.who.id, false)
    return {}
  })

  const version = async (who: Who, id: string) => {
    const v = await row('SELECT module_id, name, at, content FROM version WHERE id = $1', [id])
    if (!v) return refuse(404, 'That version is gone.')
    await need(who.id, v.module_id, 1)
    const c = load(v.content)
    return { ...v, content: { ...c, objects: visibleTo(await treeOf(who.id), v.module_id, c.objects) } as Content }
  }

  app.get<{ Params: { id: string } }>('/api/versions/:id', async (req) => {
    const v = await version(req.who, req.params.id)
    return { name: v.name, ...save(v.content) }
  })

  app.post<{ Params: { id: string } }>('/api/versions/:id/restore', async (req) => {
    const { who } = req
    const v = await version(who, req.params.id)
    await need(who.id, v.module_id, 2, 'canEdit')
    await keepVersion(v.module_id, `Before going back to “${v.name}”`, who.id, true)
    // Cards of nested modules that are private now must not return to the shared canvas.
    const secret = new Set((await rows('SELECT id FROM module WHERE parent_id = $1 AND private', [v.module_id])).map((r) => `p:${r.id}`))
    const want = v.content.objects.filter((o: Obj) => ![o.id, o.from?.id, o.to?.id].some((i) => i && secret.has(i)))
    await edit(v.module_id, who, (objects, doc) => {
      const keep = new Set(want.map((o: Obj) => o.id))
      for (const [id, m] of [...objects]) if (!keep.has(id) && m.get('type') !== 'module') objects.delete(id)
      for (const o of want) {
        const now = objects.get(o.id)
        if (!(now instanceof Y.Map) || !same(clean(fromY(now, o.id)) ?? undefined, o)) objects.set(o.id, toY(o))
      }
      const groups = doc.getMap('groups')
      for (const g of v.content.groups) groups.set(g.id, g)
      doc.getMap('meta').set('background', v.content.background)
    })
    return {}
  })

  app.delete<{ Params: { id: string } }>('/api/versions/:id', async (req) => {
    const v = await version(req.who, req.params.id)
    await need(req.who.id, v.module_id, 3)
    await rows('DELETE FROM version WHERE id = $1', [req.params.id])
    return {}
  })

  // ── Snapshots ──────────────────────────────────────────────────────────────

  app.post<{ Params: { id: string } }>('/api/modules/:id/snapshot', async (req) => {
    const { who, params } = req
    await need(who.id, params.id, 2, 'canSnapshot')
    const copy = await copyOut(who, params.id)
    const ok = await imagesOf(copy)
    await roomForCopy(who, null, [copy], ok)
    copy.title = `${copy.title} (snapshot)`.slice(0, 120)
    const id = await tx(async (c) => {
      const made = await plant(who, copy, null, (a) => (ok.has(a) ? a : undefined), c)
      const base = async (m: RiftModule): Promise<void> => {
        const content = load({ objects: m.objects, groups: m.groups, background: m.background })
        // Private cards never travel through a merge, so they are not part of the common ground.
        const hidden = new Set(m.modules.filter((k) => k.private).map((k) => `p:${k.id}`))
        content.objects = content.objects.filter((o) => ![o.id, o.from?.id, o.to?.id].some((i) => i && hidden.has(i)))
        await rows('UPDATE module SET origin_id = $2, base = $3 WHERE id = $1', [made.ids.get(m.id), m.id, JSON.stringify(save(content))], c)
        for (const k of m.modules) await base(k)
      }
      await base(copy)
      return made.id
    })
    log('snapshot', who.id, id)
    treeChanged()
    return { id }
  })

  const snapshot = async (who: Who, id: string) => {
    await need(who.id, id, 2, 'canEdit')
    const m = await row('SELECT origin_id, title FROM module WHERE id = $1 AND base IS NOT NULL', [id])
    if (!m) return refuse(400, "This module isn't a snapshot.")
    const o = m.origin_id ? await access(who.id, m.origin_id) : null
    if (!o?.rank || o.trashed) return refuse(400, 'The original is gone or no longer shared with you. Your snapshot is still yours to keep.')
    return { origin: m.origin_id as string }
  }
  const mayEdit = (who: Who) => async (id: string) => {
    const a = await access(who.id, id)
    return a.canEdit && !a.trashed
  }
  const mayMerge = (who: Who) => async (id: string) => {
    const a = await access(who.id, id)
    return a.rank >= 3 && !a.trashed
  }

  app.get<{ Params: { id: string } }>('/api/modules/:id/sync', async (req) => {
    await snapshot(req.who, req.params.id)
    return review(await incoming(req.who, req.params.id), 'copy', mayEdit(req.who))
  })
  app.post<{ Params: { id: string }; Body: any }>('/api/modules/:id/sync', async (req) => {
    const { who, params } = req
    await snapshot(who, params.id)
    const news = await incoming(who, params.id)
    await roomForCopy(who, null, news.added)
    const count = await apply(news, 'copy', choicesOf(body(req).choices), who, who, 'Before syncing', mayEdit(who))
    log('sync', who.id, params.id)
    return { count }
  })

  app.get<{ Params: { id: string } }>('/api/modules/:id/contribute', async (req) => {
    await snapshot(req.who, req.params.id)
    return review(await outgoing(req.who, req.params.id), 'origin', async () => true)
  })
  app.post<{ Params: { id: string }; Body: any }>('/api/modules/:id/contribute', async (req) => {
    const { who, params } = req
    const { origin } = await snapshot(who, params.id)
    const bundle = await outgoing(who, params.id)
    if (!(await review(bundle, 'origin', async () => true)).length) refuse(400, 'There is nothing new to contribute yet.')
    const id = newId()
    await rows(`UPDATE proposal SET state = 'withdrawn' WHERE source_id = $1 AND state = 'open'`, [params.id])
    await rows('INSERT INTO proposal(id, origin_id, source_id, by, note, bundle) VALUES ($1, $2, $3, $4, $5, $6)', [
      id, origin, params.id, who.id, text(body(req).note, 500, 'The note'), JSON.stringify(bundle)])
    const o = await access(who.id, origin)
    const title = (await row('SELECT title FROM module WHERE id = $1', [origin])).title
    await notify(o.owners.filter((u) => u !== who.id), `${who.name} offered changes to “${title}”.`, origin)
    log('contribute', who.id, origin)
    treeChanged()
    return { id }
  })

  // ── Reviewing contributions ────────────────────────────────────────────────

  const proposal = async (id: string) =>
    (await row(`SELECT p.*, u.name AS author, m.title FROM proposal p JOIN "user" u ON u.id = p.by JOIN module m ON m.id = p.origin_id
      WHERE p.id = $1 AND p.state = 'open'`, [id])) ?? refuse(404, 'That contribution has already been handled.')

  app.get<{ Params: { id: string } }>('/api/proposals/:id', async (req) => {
    const p = await proposal(req.params.id)
    await need(req.who.id, p.origin_id, 3)
    return { note: p.note, by: p.author, title: p.title, sets: await review(p.bundle, 'origin', mayMerge(req.who)) }
  })

  app.post<{ Params: { id: string }; Body: any }>('/api/proposals/:id/merge', async (req) => {
    const { who } = req
    const p = await proposal(req.params.id)
    await need(who.id, p.origin_id, 3)
    // Claim it first, so two reviewers can't merge the same thing twice.
    const mine = await row(`UPDATE proposal SET state = 'merged', decided_by = $2, decided_at = now() WHERE id = $1 AND state = 'open' RETURNING id`, [p.id, who.id])
    if (!mine) refuse(409, 'Someone else just handled that contribution.')
    const author: Who = { id: p.by, name: p.author, color: '', guest: false, email: null, admin: false }
    const count = await apply(p.bundle, 'origin', choicesOf(body(req).choices), who, author, `Before merging ${p.author}’s changes`, mayMerge(who))
    await notify([p.by].filter((u) => u !== who.id), `${who.name} merged your changes into “${p.title}”.`, p.origin_id)
    log('merge', who.id, p.origin_id)
    return { count }
  })

  app.post<{ Params: { id: string } }>('/api/proposals/:id/decline', async (req) => {
    const { who } = req
    const p = await proposal(req.params.id)
    if (p.by !== who.id) {
      await need(who.id, p.origin_id, 3)
      await notify([p.by], `${who.name} declined your changes to “${p.title}”. Your snapshot still has them.`, p.source_id)
    }
    await rows('UPDATE proposal SET state = $2, decided_by = $3, decided_at = now() WHERE id = $1', [p.id, p.by === who.id ? 'withdrawn' : 'declined', who.id])
    treeChanged()
    return {}
  })

  app.get('/api/notices', async (req) => {
    if (req.who.guest) return []
    const n = await rows('DELETE FROM notice WHERE user_id = $1 RETURNING id, text, module_id AS module, link', [req.who.id])
    return n.sort((a, b) => a.id - b.id).slice(-20)
  })
}
