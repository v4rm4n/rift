import { existsSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import fastifyStatic from '@fastify/static'
import Fastify, { type FastifyInstance } from 'fastify'
import { loadControls } from './controls.ts'
import { bootstrapAdmin, identify, loadTemporary, migrateAuth, mustRenew, type Who } from './auth.ts'
import { assetRoutes } from './assets.ts'
import { commentRoutes } from './comments.ts'
import { exclusively, migrate, pool } from './db.ts'
import { closeDocs, upgrade, watch } from './docs.ts'
import { refuse, sameOrigin, toHeaders } from './http.ts'
import { countUse, usageRoutes } from './limits.ts'
import { gitlabDoor, gitlabRoutes } from './gitlab.ts'
import { flushLog, metrics, report } from './metrics.ts'
import { historyRoutes } from './history.ts'
import { heirRoutes } from './leaving.ts'
import { moduleRoutes } from './modules.ts'
import { shareRoutes } from './shares.ts'
import { binRoutes } from './bins.ts'
import { knockRoutes } from './knocks.ts'
import { planRoutes } from './plans.ts'
import { taskRoutes } from './tasks.ts'
import { measure } from './storage.ts'
import { teamRoutes } from './teams.ts'
import { closeMail } from './mail.ts'
import { healNames, keepPages, pageRoutes } from './pages.ts'
import { passwordRoutes } from './passwords.ts'
import { adminRoutes, doorRoutes, peopleRoutes, tidy } from './people.ts'

declare module 'fastify' {
  interface FastifyRequest { who: Who }
}

export async function build(): Promise<FastifyInstance> {
  await exclusively(async () => {
    await migrateAuth()
    await migrate()
    await bootstrapAdmin()
    // Rift works without it, and tries again at the next start.
    await healNames().catch((e) => report('docs', e))
  })
  await loadTemporary()
  await loadControls()
  void tidy().catch((e) => report('tidy', e))
  setInterval(() => void tidy().catch((e) => report('tidy', e)), 24 * 3600_000).unref()
  setInterval(() => void measure().then(countUse).catch((e) => report('storage', e)), 3600_000).unref()

  watch.pages = keepPages
  const app = Fastify({ trustProxy: process.env.RIFT_TRUST_PROXY === 'on', bodyLimit: 8 * 1024 * 1024 })
  app.decorateRequest('who', null as unknown as Who)

  app.addHook('onRequest', async (req, reply) => {
    reply.headers({ 'x-content-type-options': 'nosniff', 'referrer-policy': 'same-origin', 'x-frame-options': 'DENY' })
    if (req.method !== 'GET' && !sameOrigin(req.headers.origin, req.headers.host)) refuse(403, 'Cross-site request blocked.')
  })
  app.addHook('onResponse', async (req, reply) => {
    if (req.url.startsWith('/api/')) metrics.request(reply.elapsedTime, reply.statusCode >= 500)
  })
  app.setErrorHandler((e: any, req, reply) => {
    const code = e.statusCode ?? 500
    if (code >= 500) {
      report(`${req.method} ${req.routeOptions.url ?? ''}`, e)
    }
    reply.code(code).send({ error: code >= 500 ? 'Something went wrong on our side. Try again.' : e.message })
  })

  app.get('/healthz', async () => {
    await pool.query('SELECT 1')
    return { ok: true }
  })
  await app.register(async (a) => doorRoutes(a))
  await app.register(async (a) => gitlabDoor(a))
  await app.register(async (a) => {
    a.addHook('preHandler', async (req) => {
      req.who = (await identify(toHeaders(req))) ?? refuse(401, 'Please sign in.')
      if (mustRenew(req.who.id) && req.routeOptions.url !== '/api/password') refuse(403, 'Choose a password of your own first.')
    })
    moduleRoutes(a)
    shareRoutes(a)
    knockRoutes(a)
    binRoutes(a)
    historyRoutes(a)
    commentRoutes(a)
    taskRoutes(a)
    planRoutes(a)
    gitlabRoutes(a)
    pageRoutes(a)
    assetRoutes(a)
    peopleRoutes(a)
    usageRoutes(a)
    teamRoutes(a)
    heirRoutes(a)
    passwordRoutes(a)
    await a.register(async (b) => adminRoutes(b))
  })

  const dist = fileURLToPath(new URL('../dist', import.meta.url))
  if (existsSync(dist)) {
    await app.register(fastifyStatic, {
      root: dist,
      preCompressed: true,
      cacheControl: false,
      setHeaders(res: any, path: string) {
        res.header('cache-control', /[\\/]assets[\\/]/.test(path) ? 'public, max-age=31536000, immutable' : 'no-cache')
        if (/index\.html(\.\w+)?$/.test(path)) {
          res.header('content-security-policy',
            "default-src 'self'; img-src 'self' blob: data: https:; media-src 'self' blob: https:; style-src 'self' 'unsafe-inline'; connect-src 'self' ws: wss:; frame-ancestors 'none'; base-uri 'none'; form-action 'self'")
        }
      },
    })
  }
  app.setNotFoundHandler((req, reply) => {
    if (req.method !== 'GET' || req.url.startsWith('/api/') || !existsSync(dist)) return reply.code(404).send({ error: 'Not found.' })
    return reply.sendFile('index.html')
  })

  app.server.on('upgrade', (req, socket, head) => void upgrade(req, socket, head).catch(() => socket.destroy()))
  app.addHook('preClose', closeDocs)
  app.addHook('onClose', async () => { closeMail(); await flushLog(); await pool.end() })
  return app
}
