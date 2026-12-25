import { useSyncExternalStore } from 'react'

/** A value that components and the canvas engine can both read and watch. */
export class Store<T extends object> {
  private value: T
  private subs = new Set<() => void>()
  constructor(value: T) { this.value = value }
  get = () => this.value
  set = (patch: Partial<T> | ((v: T) => Partial<T>)) => {
    const p = typeof patch === 'function' ? patch(this.value) : patch
    if (Object.entries(p).every(([k, v]) => Object.is((this.value as any)[k], v))) return
    this.value = { ...this.value, ...p }
    for (const s of [...this.subs]) s()
  }
  on = (fn: () => void) => { this.subs.add(fn); return () => { this.subs.delete(fn) } }
}

/** `pick` must return a stable value: a field, a primitive, or something cached. */
export function useStore<T extends object, R>(store: Store<T>, pick: (v: T) => R): R {
  return useSyncExternalStore(store.on, () => pick(store.get()))
}
