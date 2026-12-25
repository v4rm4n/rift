import { copyFileSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import react from '@vitejs/plugin-react'
import { defineConfig, type Plugin } from 'vite'

/**
 * Builds the demo: a static site with no server behind it, for GitHub Pages or any other host.
 *
 *   npm run build:demo -- --base=/rift/
 *
 * The page is the ordinary one. The server is the ordinary one too, in a worker, with the
 * stand-ins below for what it can't have in a browser. So the demo never needs its own version
 * of anything Rift does.
 */
const here = (path: string) => join(import.meta.dirname, 'client/src/demo', path)
const NODE = ['node:crypto', 'node:fs', 'node:fs/promises', 'node:http', 'node:perf_hooks', 'node:stream', 'node:url', 'nodemailer', 'ws', 'crossws/adapters/node', '@fastify/static']
const standIns: Plugin = {
  name: 'rift-demo-server',
  enforce: 'pre',
  resolveId(id, from) {
    if (!from) return
    if (from.includes('/demo/')) return
    if (NODE.includes(id)) return here('server/node.ts')
    if (id === 'pg') return here('server/pg.ts')
    if (id === 'fastify') return here('server/fastify.ts')
    if (id === './auth.ts' && /\/server\/\w+\.ts$/.test(from)) return here('server/auth.ts')
  },
  // The bundler would look for this folder. The files in it come from `node.ts`.
  transform(code, id) { if (id.endsWith('/server/db.ts')) return code.replace("new URL('./db/', import.meta.url)", "new URL('file:///db/')") },
}
const page: Plugin = {
  name: 'rift-demo-page',
  transformIndexHtml: { order: 'pre', handler: (html) => html.replace('/src/main.tsx', '/src/demo/main.ts') },
  // A service worker only looks after what is below it, so it goes at the top under a fixed name.
  generateBundle() { this.emitFile({ type: 'asset', fileName: 'files.js', source: readFileSync(here('files.js')) }) },
  // GitHub Pages shows this for every address it has no file for, such as a link to a module.
  writeBundle({ dir }) { copyFileSync(join(dir!, 'index.html'), join(dir!, '404.html')) },
}

export default defineConfig({
  root: 'client',
  mode: 'demo',
  plugins: [page, react()],
  worker: { format: 'es', plugins: () => [standIns] },
  optimizeDeps: { exclude: ['@electric-sql/pglite'] },
  build: { outDir: '../dist-demo', emptyOutDir: true, target: 'es2022' },
})
