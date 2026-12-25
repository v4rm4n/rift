import type { ComponentType } from 'react'

/**
 * Where this Rift is served. Everywhere but in the demo that is the top of its address; on
 * GitHub Pages it is a folder, such as `/rift`. Paths inside the app never include it.
 */
const FOLDER = (import.meta.env?.BASE_URL ?? '/').replace(/\/+$/, '')
/** What to put in front of a path to share it. */
export const SITE = (globalThis.location?.origin ?? '') + FOLDER
/** The page we are on, as the app writes it. */
export const pathNow = () => location.pathname.slice(location.pathname.startsWith(`${FOLDER}/`) ? FOLDER.length : 0) || '/'
/** A path of the app as the browser needs it. */
export const pathOf = (path: string) => FOLDER + path

/** The path that an address of this site stands for, or null for any other address. */
export const pathIn = (u: URL | null) => (u && u.origin === globalThis.location?.origin && u.pathname.startsWith(`${FOLDER}/`) ? u.pathname.slice(FOLDER.length) : null)

/** What the demo adds to the page. It puts it here itself, so nothing else has to know the demo's code. */
export const extras: { badge?: ComponentType } = {}

/** Set by `vite.demo.config.ts`: there is no server, and one person who is always signed in. */
export const DEMO = import.meta.env?.MODE === 'demo'
