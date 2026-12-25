import type { Access, Rank, TreeModule } from '../shared/model.ts'
import { rows, type Sql } from './db.ts'
import { refuse } from './http.ts'

/**
 * Who can do what.
 *
 * Roles are given on a module, to a person (`member`) or through its public
 * link (`link_grant`), and flow down to everything nested in it:
 *
 *  - A role given deeper down can raise someone from that point on. It never
 *    changes anything above it.
 *  - A nested module either belongs to its parent's owners, or has owners of
 *    its own. In the second case the parent's owners are plain maintainers
 *    inside it: they can edit and organise it, but not delete it or manage its
 *    people. They can send it back to its owners.
 *  - Whoever owns a tree sees all of it. A private module lets in the owners
 *    above it and the people added to it directly, and nobody else.
 *  - When an account is deactivated, see leaving.ts. A module that went with its
 *    owner counts as trashed, and no one but time or their return can change that.
 *  - Trashing a module never takes other people's modules with it. Those live
 *    on at the top level for their owners until the parent is restored.
 */

type Node = {
  id: string; parent_id: string | null; private: boolean; created_by: string; archived_at: Date | null; gone_with: string | null
  review_first: boolean; no_snapshots: boolean
  rank: Rank; can_delete: boolean; can_manage: boolean; owners: string[]
}
export type Standing = Access & {
  trashed: boolean
  owners: string[]
  /** Owns this module or something above it. */
  above: boolean
  review: boolean
  frozen: boolean
}

const NOTHING = { rank: 0 as Rank, canDelete: false, canManage: false, above: false }
export const isGuest = (subject: string) => subject.startsWith('g_')

/** One step down the tree: what `subject` may do in `m`, given their standing in its parent. */
export function resolve(subject: string, m: Node, parent: Standing | null): Standing {
  const separate = m.owners.length > 0
  const survives = !!parent?.trashed && separate && !m.owners.every((o) => parent.owners.includes(o))
  let from = parent && !survives && (!m.private || parent.above) ? parent : NOTHING
  if (separate) from = { rank: Math.min(from.rank, 3) as Rank, canDelete: false, canManage: false, above: from.above }

  const rank = Math.max(from.rank, m.rank) as Rank
  const guest = isGuest(subject)
  // A module with owners of its own also decides these two for itself.
  const review = m.review_first || (!separate && !!parent?.review)
  const frozen = m.no_snapshots || (!separate && !!parent?.frozen)
  return {
    rank,
    canEdit: rank >= 3 || (rank === 2 && !review),
    // Guests own nothing, but may take back a module they added themselves.
    canDelete: rank === 4 || (rank === 3 && (from.canDelete || m.can_delete)) || (guest && rank === 2 && !separate && m.created_by === subject),
    canManage: !guest && (rank === 4 || (rank === 3 && (from.canManage || m.can_manage))),
    canSnapshot: !guest && (rank === 4 || (rank >= 2 && !frozen)),
    trashed: !!m.archived_at || !!m.gone_with || (!!parent?.trashed && !survives),
    owners: separate ? m.owners : parent?.owners ?? [],
    above: rank === 4 || from.above,
    review, frozen,
  }
}

const GRANTS = `
  GREATEST(COALESCE(mm.rank, 0), CASE WHEN g.token IS NOT NULL THEN COALESCE(m.link_rank, 0) ELSE 0 END) AS rank,
  COALESCE(mm.can_delete, false) AS can_delete, COALESCE(mm.can_manage, false) AS can_manage,
  ARRAY(SELECT user_id FROM member o WHERE o.module_id = m.id AND o.rank = 4) AS owners`
const JOINS = `
  LEFT JOIN member mm ON mm.module_id = m.id AND mm.user_id = $1
  LEFT JOIN link_grant g ON g.module_id = m.id AND g.subject = $1 AND g.token = m.link_token`

export async function access(subject: string, moduleId: string, on?: Sql): Promise<Standing> {
  const path = await rows<Node>(
    `WITH RECURSIVE up AS (
       SELECT id, parent_id, private, created_by, archived_at, gone_with, review_first, no_snapshots, link_token, link_rank, 0 AS depth FROM module WHERE id = $2
       UNION ALL
       SELECT m.id, m.parent_id, m.private, m.created_by, m.archived_at, m.gone_with, m.review_first, m.no_snapshots, m.link_token, m.link_rank, up.depth + 1
       FROM module m JOIN up ON m.id = up.parent_id)
     SELECT m.*, ${GRANTS} FROM up m ${JOINS} ORDER BY m.depth DESC`,
    [subject, moduleId],
    on,
  )
  let s: Standing | null = null
  for (const m of path) s = resolve(subject, m, s)
  return s ?? { ...NOTHING, canEdit: false, canSnapshot: false, trashed: false, owners: [], review: false, frozen: false }
}

/** Require at least `min` on a live module. Someone with no access isn't told whether it exists. */
export async function need(subject: string, moduleId: string, min: Rank, extra?: 'canEdit' | 'canDelete' | 'canManage' | 'canSnapshot', on?: Sql): Promise<Standing> {
  const a = await access(subject, moduleId, on)
  if (a.rank < 1 || a.trashed) refuse(404, "That module doesn't exist, or you don't have access to it.")
  if (a.rank < min || (extra && !a[extra])) refuse(403, "Your role in this module doesn't allow that.")
  return a
}

const same = (a: string[], b: string[]) => a.length === b.length && a.every((x) => b.includes(x))

/** Write `owners` onto a module, so they stay its owners whatever happens above it. */
export async function setOwners(moduleId: string, owners: string[], on: Sql) {
  for (const o of owners) {
    await rows('INSERT INTO member VALUES ($1, $2, 4) ON CONFLICT (module_id, user_id) DO UPDATE SET rank = 4', [moduleId, o], on)
  }
}

/** Drop a module's own owner list when it says the same as its parent's, so later co-owners flow down again. */
export async function followParent(moduleId: string, on: Sql) {
  const [m] = await rows('SELECT parent_id, private FROM module WHERE id = $1', [moduleId], on)
  if (!m?.parent_id) return
  const own = await rows<{ user_id: string }>('SELECT user_id FROM member WHERE module_id = $1 AND rank = 4', [moduleId], on)
  const above = await access('', m.parent_id, on)
  if (own.length && same(own.map((o) => o.user_id), above.owners)) {
    await rows('DELETE FROM member WHERE module_id = $1 AND rank = 4', [moduleId], on)
  }
}

type Seen = TreeModule & { trashedAt: number | null; dead: boolean }

/** Every module a subject can see, including those in the trash. */
async function everything(subject: string): Promise<Seen[]> {
  type Row = Node & {
    title: string; color: string; objects: number; updated_at: Date; link_token: string | null; people: string[]
    place: Record<string, unknown>[] | null; origin_id: string | null; is_snapshot: boolean; waiting: number
    off: boolean; owned_by: string | null
  }
  const all = await rows<Row>(
    // Only what their roles reach, what snapshots there were taken from, and everything above
    // those: enough to work out each of them, however many modules other people have.
    `WITH RECURSIVE down AS (
       SELECT module_id AS id FROM member WHERE user_id = $1 UNION SELECT module_id FROM link_grant WHERE subject = $1
       UNION SELECT m.id FROM module m JOIN down ON m.parent_id = down.id),
     near AS (
       SELECT id, parent_id FROM module WHERE id IN (SELECT id FROM down UNION SELECT origin_id FROM module WHERE id IN (SELECT id FROM down))
       UNION SELECT m.id, m.parent_id FROM module m JOIN near ON m.id = near.parent_id)
     SELECT m.id, m.parent_id, m.private, m.created_by, m.title, m.color, m.objects, m.updated_at, m.archived_at, m.gone_with, m.link_token,
       m.review_first, m.no_snapshots, m.place, m.origin_id, m.base IS NOT NULL AS is_snapshot, ${GRANTS},
       (SELECT count(*) FROM proposal p WHERE p.origin_id = m.id AND p.state = 'open')::int AS waiting,
       ARRAY(SELECT user_id FROM member x WHERE x.module_id = m.id) AS people,
       EXISTS (SELECT 1 FROM shelf s WHERE s.module_id = m.id AND s.user_id = $1) AS off,
       (SELECT string_agg(u.name, ', ' ORDER BY u.name) FROM member o JOIN "user" u ON u.id = o.user_id WHERE o.module_id = m.id AND o.rank = 4) AS owned_by
     FROM module m ${JOINS} WHERE m.kind = 'module' AND m.id IN (SELECT id FROM near) ORDER BY m.created_at, m.id`,
    [subject],
  )
  const byId = new Map(all.map((m) => [m.id, m]))
  type Visit = { s: Standing; people: Set<string>; above: Set<string>; linked: boolean }
  const done = new Map<string, Visit>()
  const visit = (m: Row): Visit => {
    const known = done.get(m.id)
    if (known) return known
    const parent = m.parent_id ? visit(byId.get(m.parent_id)!) : null
    const v = {
      s: resolve(subject, m, parent?.s ?? null),
      people: new Set([...m.people, ...((m.private ? parent?.above : parent?.people) ?? [])]),
      above: new Set([...m.owners, ...(parent?.above ?? [])]),
      linked: !!m.link_token || (!m.private && !!parent?.linked),
    }
    done.set(m.id, v)
    return v
  }
  return all.flatMap((m): Seen[] => {
    const { s, people, linked } = visit(m)
    if (!s.rank) return []
    const parent = m.parent_id ? visit(byId.get(m.parent_id)!).s : null
    const nested = !!parent && parent.rank > 0 && !parent.trashed
    const origin = m.origin_id ? byId.get(m.origin_id) : undefined
    const reach = origin && visit(origin).s
    return [{
      id: m.id, parentId: nested ? m.parent_id : null, title: m.title, color: m.color,
      rank: s.rank, canEdit: s.canEdit, canDelete: s.canDelete, canManage: s.canManage, canSnapshot: s.canSnapshot,
      canDetach: nested && parent.rank === 4 && !s.canDelete && m.owners.length > 0,
      private: m.private, place: nested && m.private ? m.place ?? [] : null,
      linked: !!m.link_token, shared: people.size > 1 || linked,
      snapshot: m.is_snapshot, origin: reach && reach.rank > 0 && !reach.trashed ? origin!.id : null,
      off: !nested && m.off, owner: nested || s.rank === 4 ? null : m.owned_by,
      waiting: s.rank >= 3 ? m.waiting : 0,
      objects: m.objects, updatedAt: +m.updated_at, trashedAt: m.archived_at && !m.gone_with ? +m.archived_at : null, dead: s.trashed,
    }]
  })
}

export async function treeOf(subject: string): Promise<TreeModule[]> {
  return (await everything(subject)).filter((m) => !m.dead).map(({ trashedAt: _t, dead: _d, ...m }) => m)
}

export async function trashOf(subject: string) {
  return (await everything(subject))
    .filter((m) => m.trashedAt && m.canDelete)
    .map((m) => ({ id: m.id, title: m.title, color: m.color, trashedAt: m.trashedAt! }))
}

/** The module and everything nested in it, whoever can see it. */
export async function subtree(moduleId: string, on?: Sql): Promise<string[]> {
  const r = await rows<{ id: string }>(
    `WITH RECURSIVE d AS (SELECT id FROM module WHERE id = $1 UNION ALL SELECT m.id FROM module m JOIN d ON m.parent_id = d.id)
     SELECT id FROM d`,
    [moduleId],
    on,
  )
  return r.map((x) => x.id)
}

/** A person's own modules space, made the first time it is needed. */
export async function homeOf(userId: string): Promise<string> {
  const id = `home_${userId}`
  await rows(`INSERT INTO module(id, kind, title, created_by) VALUES ($1, 'home', 'Modules', $2) ON CONFLICT DO NOTHING`, [id, userId])
  await rows('INSERT INTO member VALUES ($1, $2, 4) ON CONFLICT DO NOTHING', [id, userId])
  return id
}
