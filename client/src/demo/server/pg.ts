import { IdbFs, PGlite, types, type Results } from '@electric-sql/pglite'
import { Buffer } from 'buffer/index.js'
import { DATA } from './data.ts'

/**
 * The part of `pg` that the server uses, on PostgreSQL compiled for the browser. It has one
 * connection, so transactions take turns. Questions from outside a transaction are still
 * answered while one is open, as the server's own code asks some from inside of one.
 */
/**
 * PGlite copies its files to IndexedDB after every question, without waiting for the copy. The next
 * question can then change a file halfway, so copies are made here, between questions.
 */
class Kept extends IdbFs {
  async syncToFs() { changed() }
  copy() { return super.syncToFs() }
}
const kept = new Kept(DATA)
/** Copying takes the database a moment, so it waits for a short pause, but not for long. */
const [PAUSE, MOST] = [120, 800]
let since = 0
let timer: ReturnType<typeof setTimeout> | undefined
function changed() {
  since ||= performance.now()
  clearTimeout(timer)
  timer = setTimeout(() => void save().catch((e) => console.error('saving', e)), Math.max(0, Math.min(PAUSE, since + MOST - performance.now())))
}
export const save = () => inTurn(async () => {
  clearTimeout(timer)
  since = 0
  await kept.copy()
})

type Answer = { rows: any[]; rowCount: number }
const answer = (r: Results<any> | undefined): Answer => ({ rows: r?.rows ?? [], rowCount: r?.affectedRows || r?.rows.length || 0 })
/** One thing at a time. */
let queue: Promise<unknown> = Promise.resolve()
function inTurn<T>(run: () => Promise<T>): Promise<T> {
  const now = queue.then(run)
  queue = now.catch(() => {})
  return now
}
const raw = async (sql: string, args?: unknown[]) => answer(args ? await db.query(sql, args.map((a) => a ?? null)) : (await db.exec(sql)).at(-1))
const ask = (sql: string, args?: unknown[]) => inTurn(() => raw(sql, args))

const bytes = (v: string) => Buffer.from(v.slice(2), 'hex')
const db = await PGlite.create({ fs: kept, relaxedDurability: true, parsers: { [types.INT8]: Number, [types.BYTEA]: bytes } })

/** Whether a transaction is open, and the end of the last one that was asked for. */
let open = false
let last = Promise.resolve()

/** A question that fails must not spoil a transaction it isn't part of. */
const aside = (sql: string, args?: unknown[]) => inTurn(async () => {
  if (!open) return raw(sql, args)
  await db.exec('SAVEPOINT aside')
  try {
    const out = await raw(sql, args)
    await db.exec('RELEASE aside')
    return out
  } catch (e) {
    await db.exec('ROLLBACK TO aside; RELEASE aside')
    throw e
  }
})

class Client {
  #done: (() => void) | null = null
  async query(sql: string, args?: unknown[]): Promise<Answer> {
    if (sql === 'BEGIN') {
      const before = last
      last = new Promise((r) => { this.#done = r })
      await before
      return inTurn(async () => { const out = await raw(sql); open = true; return out })
    }
    if (sql !== 'COMMIT' && sql !== 'ROLLBACK') return ask(sql, args)
    try { return await inTurn(() => raw(sql).finally(() => { open = false })) } finally { this.#done?.(); this.#done = null }
  }
  release() {}
}
class Pool {
  query(sql: string, args?: unknown[]) { return aside(sql, args) }
  async connect() { return new Client() }
  on() {}
  async end() { await db.close() }
}
export default { Pool, types: { setTypeParser() {} } }
