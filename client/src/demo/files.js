/*
 * Pictures and videos in docs, and uploads of videos, are asked for by the browser itself, so the
 * page can't answer them. This service worker catches them and passes them to the page.
 */
addEventListener('install', () => skipWaiting())
addEventListener('activate', (e) => e.waitUntil(clients.claim()))
addEventListener('message', (e) => e.waitUntil(clients.claim()))

addEventListener('fetch', (e) => {
  const url = new URL(e.request.url)
  if (url.origin === location.origin && url.pathname.startsWith('/api/')) e.respondWith(answer(e, url))
})
async function answer(e, url) {
  const page = (e.clientId && await clients.get(e.clientId)) || (await clients.matchAll({ type: 'window' }))[0]
  if (!page) return Response.error()
  const { method, headers } = e.request
  const body = method === 'GET' || method === 'HEAD' ? null : new Uint8Array(await e.request.arrayBuffer())
  const reply = await new Promise((done) => {
    const { port1, port2 } = new MessageChannel()
    port1.onmessage = (m) => done(m.data)
    page.postMessage({ method, url: url.pathname + url.search, headers: { ...Object.fromEntries(headers), ...(body && { 'content-length': String(body.length) }) }, body }, [port2])
  })
  return new Response(reply.body, { status: reply.status, headers: reply.headers })
}
