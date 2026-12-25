import type { BetterAuthOptions } from 'better-auth'
import { seatFree } from './controls.ts'
import { row, rows } from './db.ts'
import { SITE } from './http.ts'
import { log } from './metrics.ts'
import { joinTeam } from './teams.ts'

const env = (k: string) => process.env[k]?.trim() || ''

const clientId = env('RIFT_GOOGLE_ID')
const clientSecret = env('RIFT_GOOGLE_SECRET')
/** Besides people who were invited, everyone in these Google Workspace domains may join. */
const DOMAINS = env('RIFT_GOOGLE_DOMAINS').toLowerCase().split(/[\s,]+/).map((d) => d.replace(/^@/, '')).filter(Boolean)

/** Google is on once both of its keys are set. */
const on = !!clientId && !!clientSecret
/** Google only sends people back to an https address, or to localhost on the machine itself. */
const reachable = (origin: string) => { const u = URL.parse(origin); return u?.protocol === 'https:' || u?.hostname === 'localhost' }
/** Whether signing in with Google can work for someone who opened Rift at this address. */
export const google = (host: string | undefined) => on && reachable(SITE ?? `http://${host}`)

if (on && SITE && !reachable(SITE)) console.warn(`  Google sign-in stays off: Google needs https, and ${SITE} is not.`)
else if (on) console.log(`  Google sign-in is on${SITE ? `. Redirect URI to register: ${SITE}/api/auth/callback/google` : ', on this machine only until RIFT_DOMAIN is set'}`)
else if (clientId || clientSecret) console.warn('  Google sign-in stays off: set both RIFT_GOOGLE_ID and RIFT_GOOGLE_SECRET.')

/** Whether an invite is waiting for this address. */
const invited = async (email: string) => !!(await row('SELECT 1 FROM invite WHERE email = $1 AND expires_at > now()', [email.toLowerCase()]))
/** Someone has joined, so their invite is spent. Whoever was invited as admin becomes one. */
async function settle(user: { id: string; email: string }) {
  const i = await row('DELETE FROM invite WHERE email = $1 RETURNING admin, team_id, expires_at > now() AS good', [user.email.toLowerCase()])
  if (i?.admin && i.good) await rows(`UPDATE "user" SET role = 'admin' WHERE id = $1`, [user.id])
  if (i?.team_id && i.good) await joinTeam(user.id, i.team_id)
}

export const social: Pick<BetterAuthOptions, 'socialProviders' | 'account' | 'databaseHooks' | 'user' | 'onAPIError'> = {
  onAPIError: { errorURL: '/login' },
  socialProviders: on ? { google: { clientId, clientSecret, prompt: 'select_account' } } : {},
  account: {
    updateAccountOnSignIn: false,
    // Accounts here are made by an admin and nobody can change their own address,
    // so an address Google vouches for is enough to recognise its owner.
    accountLinking: { enabled: true, requireLocalEmailVerified: false },
  },
  user: {
    async validateUserInfo({ user, source }) {
      if (source.method !== 'oauth' || source.action === 'sign-in') return
      // `hd` is the Workspace the account belongs to. Google sets it, so unlike the ending of an
      // address it can't be had by opening a personal account under a company address.
      const hd = String(source.oauth?.profile?.hd ?? '').toLowerCase()
      const email = String(user.email).toLowerCase()
      // Google only vouches for addresses it hosts itself.
      if (user.emailVerified !== true || !(hd || email.endsWith('@gmail.com'))) return { error: 'email_not_verified' }
      if (source.action === 'create-user' && !DOMAINS.includes(hd) && !(await invited(email))) return { error: 'not_invited' }
      if (source.action === 'create-user' && !(await seatFree())) return { error: 'full' }
    },
  },
  databaseHooks: {
    // Rift only needs to know who someone is, so Google's tokens are never kept.
    account: { create: { before: async (a) => ({ data: { ...a, accessToken: null, refreshToken: null, idToken: null } }) } },
    user: { create: { after: async (u, ctx) => {
      await settle(u)
      if (ctx?.path?.startsWith('/callback')) log('user-joined', u.id)
    } } },
  },
}
