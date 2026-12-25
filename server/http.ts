import type { FastifyRequest } from 'fastify'

export class Refused extends Error {
  statusCode: number
  constructor(statusCode: number, message: string) {
    super(message)
    this.statusCode = statusCode
  }
}
export const refuse = (code: number, message: string): never => {
  throw new Refused(code, message)
}

/** The site's own address, when configured. */
export const SITE = process.env.RIFT_URL?.replace(/\/+$/, '') || undefined

/** True when a browser request comes from Rift's own pages. */
export function sameOrigin(origin: string | undefined | null, host: string | undefined): boolean {
  if (!origin) return true // not a browser cross-site request
  if (SITE && origin === new URL(SITE).origin) return true
  try {
    return new URL(origin).host === host
  } catch {
    return false
  }
}

export function toHeaders(req: { headers: FastifyRequest['headers']; ip?: string }): Headers {
  const h = new Headers()
  for (const [k, v] of Object.entries(req.headers)) if (v != null) h.set(k, Array.isArray(v) ? v.join(', ') : v)
  if (req.ip) h.set('x-forwarded-for', req.ip) // what sign-in rate limiting keys on
  return h
}

export const text = (v: unknown, max: number, what = 'Text'): string => {
  const s = typeof v === 'string' ? v.trim() : ''
  if (!s) refuse(400, `${what} can't be empty.`)
  return s.slice(0, max)
}

/** A JSON request body. Everything read from it must be checked before use. */
export const body = (req: FastifyRequest<any>): any => (req.body && typeof req.body === 'object' ? req.body : {})
