import type { Call, Reply } from './server/fastify.ts'

/** What the page and the server in its worker say to each other. */
export type ToHost =
  | { t: 'ask'; id: number; call: Call }
  | { t: 'open'; id: number } | { t: 'say'; id: number; data: Uint8Array } | { t: 'close'; id: number; code: number }
  | { t: 'save' }
export type ToPage =
  | { t: 'ready' } | { t: 'failed'; why: string } | { t: 'saved' }
  | { t: 'answer'; id: number; reply: Reply }
  | { t: 'opened'; id: number } | { t: 'said'; id: number; data: Uint8Array } | { t: 'closed'; id: number; code: number; reason: string }
