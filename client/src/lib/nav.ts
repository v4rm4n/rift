import { pathNow, pathOf } from './site.ts'
import { Store } from './store.ts'

export const nav = new Store({ path: pathNow() })
addEventListener('popstate', () => nav.set({ path: pathNow() }))
export function go(path: string, replace = false) {
  if (path !== pathNow()) history[replace ? 'replaceState' : 'pushState'](null, '', pathOf(path))
  nav.set({ path })
}
