import { createHash, randomBytes, timingSafeEqual } from 'node:crypto'
import { betterAuth } from 'better-auth'
import { getMigrations } from 'better-auth/db/migration'
import { admin } from 'better-auth/plugins'
import { newId, type Identity } from '../shared/model.ts'
import { pool, row, rows, setting } from './db.ts'
import { SITE, sameOrigin } from './http.ts'
import { petName } from '../shared/names.ts'
import { colorOf } from './names.ts'
import { social } from './oauth.ts'

const secret = process.env.RIFT_SECRET || (await setting('secret', () => randomBytes(32).toString('hex')))

export const auth = betterAuth({
  database: pool,
  secret,
  baseURL: SITE,
  basePath: '/api/auth',
  trustedOrigins: (req) => {
    const origin = req?.headers.get('origin')
    return origin && sameOrigin(origin, req!.headers.get('host') ?? undefined) ? [origin] : []
  },
  ...social,
  // Password accounts are made by an admin.
  emailAndPassword: { enabled: true, disableSignUp: true, minPasswordLength: 8 },
  session: { expiresIn: 60 * 60 * 24 * 30, updateAge: 60 * 60 * 24 },
  rateLimit: {
    enabled: process.env.RIFT_RATE_LIMIT !== 'off',
    window: 60,
    max: 300,
    customRules: { '/sign-in/email': { window: 60, max: 10 } },
  },
  advanced: { useSecureCookies: SITE?.startsWith('https://') ?? false, cookiePrefix: 'rift' },
  plugins: [admin({ bannedUserMessage: 'This account has been deactivated. Ask your admin to turn it back on.' })],
  telemetry: { enabled: false },
  logger: { level: 'error' },
})

export async function migrateAuth() {
  await (await getMigrations(auth.options)).runMigrations()
}

/** Create the first admin on an empty install. */
export async function bootstrapAdmin() {
  if (await row('SELECT 1 FROM "user" LIMIT 1')) return
  const email = process.env.RIFT_ADMIN_EMAIL || 'admin@rift.local'
  const given = process.env.RIFT_ADMIN_PASSWORD
  const password = given || randomBytes(9).toString('base64url')
  await auth.api.createUser({ body: { email, password, name: process.env.RIFT_ADMIN_NAME || 'Admin', role: 'admin' } })
  console.log(`\n  First admin created: ${email}${given ? '' : `\n  Password (shown once): ${password}`}\n`)
}

export async function setPassword(userId: string, password: string) {
  const ctx = await auth.$context
  const hashed = await ctx.password.hash(password)
  // People who joined through Google have no password to replace yet.
  if (await row(`SELECT 1 FROM account WHERE "userId" = $1 AND "providerId" = 'credential'`, [userId])) await ctx.internalAdapter.updatePassword(userId, hashed)
  else await ctx.internalAdapter.linkAccount({ userId, providerId: 'credential', accountId: userId, password: hashed })
}

/** People who have to choose a password of their own before anything else. */
const renewing = new Set<string>()
export const mustRenew = (id: string) => renewing.has(id)
export async function loadTemporary() { for (const r of await rows('SELECT user_id FROM temp_password')) renewing.add(r.user_id) }
export async function temporary(id: string, on: boolean) {
  if (on) await rows('INSERT INTO temp_password VALUES ($1) ON CONFLICT DO NOTHING', [id])
  else await rows('DELETE FROM temp_password WHERE user_id = $1', [id])
  renewing[on ? 'add' : 'delete'](id)
}

export type Who = Identity & { email: string | null; admin: boolean }

const hash = (s: string) => createHash('sha256').update(s).digest('hex')
const GUEST = 'rift_guest'

export function cookie(headers: Headers, name: string): string | undefined {
  for (const part of (headers.get('cookie') ?? '').split(';')) {
    const i = part.indexOf('=')
    if (part.slice(0, i).trim() === name) return part.slice(i + 1).trim()
  }
}

/** The signed-in member or the guest behind a request, if any. */
export async function identify(headers: Headers): Promise<Who | null> {
  const s = await auth.api.getSession({ headers }).catch(() => null)
  if (s && !s.user.banned) {
    const u = s.user
    return { id: u.id, name: u.name, color: colorOf(u.id), guest: false, email: u.email, admin: u.role === 'admin' }
  }
  const [id, key] = cookie(headers, GUEST)?.split('.') ?? []
  if (!id || !key) return null
  const g = await row('SELECT id, name, secret_hash FROM guest WHERE id = $1', [id])
  if (!g || !timingSafeEqual(Buffer.from(g.secret_hash), Buffer.from(hash(key)))) return null
  return { id: g.id, name: g.name, color: colorOf(g.id), guest: true, email: null, admin: false }
}

/** Make a guest with a name nobody else has. Returns the cookie that identifies them. */
export async function newGuest(): Promise<{ who: Who; setCookie: string }> {
  const id = `g_${newId()}`
  const key = randomBytes(24).toString('base64url')
  for (let attempt = 0; ; attempt++) {
    const name = petName(attempt)
    const made = await row(
      `INSERT INTO guest(id, secret_hash, name)
       SELECT $1, $2, $3 WHERE NOT EXISTS (SELECT 1 FROM "user" WHERE lower(name) = lower($3))
       ON CONFLICT (name) DO NOTHING RETURNING id`,
      [id, hash(key), name],
    )
    if (!made) continue
    const secure = SITE?.startsWith('https://') ? '; Secure' : ''
    return {
      who: { id, name, color: colorOf(id), guest: true, email: null, admin: false },
      setCookie: `${GUEST}=${id}.${key}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${60 * 60 * 24 * 30}${secure}`,
    }
  }
}
