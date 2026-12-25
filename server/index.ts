import { build } from './app.ts'

const app = await build()
const port = Number(process.env.PORT ?? 3000)
await app.listen({ port, host: process.env.HOST ?? '0.0.0.0' })
console.log(`Rift is running on ${process.env.RIFT_URL || `http://localhost:${port}`}`)

for (const s of ['SIGINT', 'SIGTERM'] as const) {
  process.once(s, () => {
    setTimeout(() => process.exit(1), 10_000).unref()
    void app.close().then(() => process.exit(0))
  })
}
