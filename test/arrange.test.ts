import assert from 'node:assert/strict'
import { test } from 'node:test'
import { clean, type Obj } from '../shared/model.ts'
import { arrange } from '../client/src/engine/arrange.ts'
import { bounds, grow, meets } from '../client/src/engine/geom.ts'

const thing = (id: string, x: number, y: number, more: object = {}) => clean({ id, type: 'rect', x, y, w: 140, h: 70, ...more })!
const arrow = (from: string, to: string, more: object = {}) => clean({ id: `${from}-${to}`, type: 'link', from: { id: from, u: 0, v: 1 }, to: { id: to, u: 0.5, v: 0.5 }, ...more })!
/** The canvas after arranging `ids` of it. */
function after(all: Obj[], ids = all.map((o) => o.id)) {
  const get = (l: Obj[]) => (id: string) => l.find((o) => o.id === id)
  const moves = arrange(all.filter((o) => ids.includes(o.id)), all, get(all))
  const now = all.map((o) => ({ ...o, ...moves?.[o.id] }))
  return { moves, now, at: (id: string) => get(now)(id)!, box: (id: string) => bounds(get(now)(id)!, get(now)) }
}
const clear = (list: Obj[], find: (id: string) => Obj) => {
  const l = list.filter((o) => o.type !== 'link')
  for (const [i, a] of l.entries()) for (const b of l.slice(i + 1)) assert.ok(!meets(grow(bounds(a, find), 5), bounds(b, find)), `${a.id} and ${b.id} are apart`)
}

test('connected things follow their arrows, without covering each other, and a second time changes nothing', () => {
  const all = [thing('d', 0, 20), thing('b', 30, 0), thing('a', 500, 60), thing('c', 420, 90), arrow('a', 'b'), arrow('a', 'c'), arrow('b', 'd'), arrow('c', 'd'), arrow('d', 'a')]
  const r = after(all)
  clear(r.now, r.at)
  const forward = r.now.filter((o) => o.type === 'link').filter((o) => { const [f, t] = [r.box(o.from!.id), r.box(o.to!.id)]; return f.x + f.w < t.x || f.y + f.h < t.y })
  assert.equal(forward.length, 4, 'only the arrow that closes the circle goes back')
  for (const o of r.now) { const was = all.find((x) => x.id === o.id)!; if (o.type !== 'link') assert.deepEqual([o.w, o.h], [was.w, was.h]) }
  assert.deepEqual(after(r.now).moves, {})
})

test('things without arrows become an even grid, in the order they are read', () => {
  const r = after(([['a', 0, 0], ['b', 90, 10], ['c', 200, -8], ['d', 10, 300], ['e', 120, 310], ['f', 260, 290]] as const).map(([id, x, y]) => thing(id, x, y, { w: 120, h: 120 })))
  clear(r.now, r.at)
  assert.deepEqual(new Set(r.now.map((o) => o.y)).size, 2)
  assert.deepEqual(['a', 'b', 'c'].map((i) => r.at(i).x), ['d', 'e', 'f'].map((i) => r.at(i).x))
  assert.ok(r.at('a').x < r.at('b').x && r.at('b').x < r.at('c').x && r.at('a').y < r.at('d').y)
})

test('groups and frames move as one piece, and the rest of the canvas is left alone and in sight', () => {
  const all = [thing('f', 0, 0, { w: 400, h: 300 }), thing('in', 40, 40), thing('g1', 100, 200, { group: 'g', x: 700 }), thing('g2', 760, 260, { group: 'g' }), thing('x', 380, 10), thing('wall', 300, 340, { w: 500, h: 60 }), arrow('x', 'wall')]
  const r = after(all, ['f', 'in', 'g1', 'g2', 'x'])
  const shift = (id: string) => { const was = all.find((o) => o.id === id)!; return [r.at(id).x - was.x, r.at(id).y - was.y] }
  assert.deepEqual(shift('f'), shift('in'))
  assert.deepEqual(shift('g1'), shift('g2'))
  assert.deepEqual([shift('wall'), r.moves!['x-wall']], [[0, 0], undefined])
  for (const id of ['f', 'g1', 'g2', 'x']) assert.ok(!meets(r.box(id), r.box('wall')), `${id} doesn’t cover what wasn’t selected`)
  // One group by itself is taken apart, and one thing alone is nothing to arrange.
  assert.ok(Object.keys(after(all, ['g1', 'g2']).moves!).length)
  assert.equal(after(all, ['x']).moves, null)
})

test('many things with many arrows are done in no time', () => {
  const all = [...Array.from({ length: 200 }, (_, i) => thing(`n${i}`, (i * 7919) % 3000, (i * 104729) % 2000)), ...Array.from({ length: 300 }, (_, i) => arrow(`n${(i * 31) % 200}`, `n${(i * 17 + 3) % 200}`, { id: `l${i}` })).filter((o) => o.from!.id !== o.to!.id)]
  const from = performance.now()
  const r = after(all)
  assert.ok(performance.now() - from < 1500, `${Math.round(performance.now() - from)} ms`)
  clear(r.now, r.at)
})
