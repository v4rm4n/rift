import { Buffer } from 'buffer/index.js'

/** What the server expects of Node, as far as a browser can give it. Has to be loaded before anything else. */
const began = performance.now()
Object.assign(globalThis, {
  Buffer,
  global: globalThis,
  process: {
    // The person trying Rift is its admin, so there is nothing to sign in to and nothing to set.
    env: { RIFT_SOURCE_URL: import.meta.env.VITE_SOURCE },
    uptime: () => (performance.now() - began) / 1000,
    memoryUsage: () => ({ rss: (performance as any).memory?.usedJSHeapSize ?? 0 }),
    on() {},
  },
})
// Timers are plain numbers here, and none of them keeps a process alive.
Object.defineProperty(Number.prototype, 'unref', { value() { return this }, configurable: true })
