import { readdir, readFile } from 'node:fs/promises'
import pg from 'pg'

pg.types.setTypeParser(20, Number) // bigint counts fit comfortably in a double

const { DATABASE_URL: address, PGHOST: host } = process.env
/** One address, or with PGHOST the parts by themselves (PGPORT, PGUSER, PGPASSWORD, PGDATABASE), where a password needs no escaping. */
export const pool = new pg.Pool({
  ...(address || !host ? { connectionString: address || 'postgres://rift:rift@localhost:5432/rift' } : {}),
  max: 12,
  // Rift asks many small questions. Compiling a plan for one takes far longer than running it.
  options: '-c jit=off',
})
pool.on('error', (e) => console.error('postgres:', e.message))

/** Why the database can't be used, in one line. Quotes nothing from DATABASE_URL: when that is malformed, any piece of it can be the password. */
function explain(e: any): string {
  const where = address ? 'the database in DATABASE_URL' : `the database at ${host || 'localhost'}`
  if (e.code === 'ERR_INVALID_URL' || e instanceof URIError) return 'DATABASE_URL is not a proper address. Symbols in its password have to be escaped, or set PGHOST, PGUSER, PGPASSWORD and PGDATABASE instead.'
  if (e.code === '28P01' || e.code === '28000') return `The user name or password for ${where} is wrong. With Docker Compose, a changed POSTGRES_PASSWORD has to be set in the database too: docker compose exec db psql -U rift -c '\\password rift'`
  if (e.code === '3D000') return 'The database server has no database by the name in the settings.'
  return `Can’t reach ${where} (${e.code || 'no answer'}).`
}
// Everything else needs the database, so this is where a wrong setting shows.
try { await pool.query('SELECT 1') } catch (e) {
  console.error(`  Rift can’t start. ${explain(e)}`)
  process.exit(1)
}

export type Sql = { query: pg.Pool['query'] }

export async function rows<T = any>(sql: string, args: unknown[] = [], on: Sql = pool): Promise<T[]> {
  return (await on.query(sql, args)).rows as T[]
}
export async function row<T = any>(sql: string, args: unknown[] = [], on: Sql = pool): Promise<T | undefined> {
  return (await rows<T>(sql, args, on))[0]
}

export async function tx<T>(fn: (c: pg.PoolClient) => Promise<T>): Promise<T> {
  const c = await pool.connect()
  try {
    await c.query('BEGIN')
    const out = await fn(c)
    await c.query('COMMIT')
    return out
  } catch (e) {
    await c.query('ROLLBACK')
    throw e
  } finally {
    c.release()
  }
}

const LOCK = 727_438

/** Run `fn` while holding a database-wide lock, so two servers never migrate at once. */
export async function exclusively<T>(fn: () => Promise<T>): Promise<T> {
  const c = await pool.connect()
  try {
    await c.query('SELECT pg_advisory_lock($1)', [LOCK])
    return await fn()
  } finally {
    await c.query('SELECT pg_advisory_unlock($1)', [LOCK]).catch(() => {})
    c.release()
  }
}

export async function migrate() {
  await pool.query('CREATE TABLE IF NOT EXISTS migration (name text PRIMARY KEY, at timestamptz DEFAULT now())')
  const done = new Set((await rows<{ name: string }>('SELECT name FROM migration')).map((r) => r.name))
  const dir = new URL('./db/', import.meta.url)
  for (const name of (await readdir(dir)).filter((f) => f.endsWith('.sql')).sort()) {
    if (done.has(name)) continue
    const sql = await readFile(new URL(name, dir), 'utf8')
    await tx(async (c) => {
      await c.query(sql)
      await c.query('INSERT INTO migration(name) VALUES ($1)', [name])
    })
  }
}

/** A value kept in the database and created on first use, such as the session secret. */
export async function setting(key: string, make: () => string): Promise<string> {
  await pool.query('CREATE TABLE IF NOT EXISTS setting (key text PRIMARY KEY, value text NOT NULL)')
  await pool.query('INSERT INTO setting VALUES ($1, $2) ON CONFLICT DO NOTHING', [key, make()])
  return (await row<{ value: string }>('SELECT value FROM setting WHERE key = $1', [key]))!.value
}
