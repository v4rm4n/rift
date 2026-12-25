import about from '../package.json' with { type: 'json' }

/**
 * Where people who use this Rift find its source code. The licence, AGPL-3.0, asks whoever runs a
 * changed Rift for others to offer them the changed source, so RIFT_SOURCE_URL can point to it.
 */
const { repository } = about as { repository?: string | { url?: string } }
const given = process.env.RIFT_SOURCE_URL?.trim() || (typeof repository === 'string' ? repository : repository?.url) || ''
const address = given.replace(/^git\+/, '').replace(/\.git$/, '')
export const SOURCE = /^https?:\/\//.test(address) ? address : null
