/** Writes .br and .gz next to the built files, so the server never compresses on the fly. */
import { globSync, readFileSync, writeFileSync } from 'node:fs'
import { brotliCompressSync, constants, gzipSync } from 'node:zlib'

for (const file of globSync('dist/**/*.{js,css,html,svg}')) {
  const raw = readFileSync(file)
  if (raw.length < 1024) continue
  writeFileSync(`${file}.br`, brotliCompressSync(raw, { params: { [constants.BROTLI_PARAM_QUALITY]: 11 } }))
  writeFileSync(`${file}.gz`, gzipSync(raw, { level: 9 }))
}
