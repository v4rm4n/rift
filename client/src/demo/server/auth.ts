import type { Identity } from '../../../../shared/model.ts'
import { petName } from '../../../../shared/names.ts'
import { pool, row, rows } from '../../../../server/db.ts'
import { colorOf } from '../../../../server/names.ts'

/** Takes the place of `server/auth.ts`: there is one person here, and they are always signed in. */
export type Who = Identity & { email: string | null; admin: boolean }
const ME = 'you'

/** The tables that exist in a full Rift before its own migrations run, most of them made by Better Auth. */
export const migrateAuth = () => pool.query(`
  CREATE TABLE IF NOT EXISTS "user" (id text PRIMARY KEY, name text NOT NULL, email text NOT NULL UNIQUE, "emailVerified" boolean NOT NULL DEFAULT false, image text,
    "createdAt" timestamptz NOT NULL DEFAULT now(), "updatedAt" timestamptz NOT NULL DEFAULT now(), role text, banned boolean, "banReason" text, "banExpires" timestamptz);
  CREATE TABLE IF NOT EXISTS setting (key text PRIMARY KEY, value text NOT NULL);
  CREATE TABLE IF NOT EXISTS session (id text PRIMARY KEY, "userId" text NOT NULL REFERENCES "user" ON DELETE CASCADE);
  CREATE TABLE IF NOT EXISTS account (id text PRIMARY KEY, "userId" text NOT NULL REFERENCES "user" ON DELETE CASCADE, "providerId" text NOT NULL)`)

export const bootstrapAdmin = () => rows(`INSERT INTO "user"(id, name, email, role) VALUES ($1, $2, 'you@this.browser', 'admin') ON CONFLICT DO NOTHING`, [ME, petName(0)])

export async function identify(_: Headers): Promise<Who | null> {
  const u = (await row<{ name: string; email: string }>('SELECT name, email FROM "user" WHERE id = $1', [ME]))!
  return { id: ME, name: u.name, color: colorOf(ME), guest: false, email: u.email, admin: true }
}

const no = (): never => { throw new Error('Accounts need a server.') }
export const auth = {
  /** The only thing about an account that can be changed here is the name. */
  async handler(req: Request): Promise<Response> {
    const { name } = await req.json().catch(() => ({}))
    if (!req.url.endsWith('/update-user') || typeof name !== 'string' || !name.trim()) return Response.json({ error: 'That needs a server.' }, { status: 403 })
    await rows('UPDATE "user" SET name = $2 WHERE id = $1', [ME, name.trim().slice(0, 80)])
    return Response.json({ status: true })
  },
  api: { createUser: no, signInEmail: no },
}
export const setPassword = no
export const newGuest = no
export const temporary = no
export const mustRenew = () => false
export async function loadTemporary() {}
