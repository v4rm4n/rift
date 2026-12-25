import { lazy } from 'react'
import '../styles.css'
import { extras, pathOf, SITE } from '../lib/site.ts'
import { DATA } from './server/data.ts'
import { catchFiles, saveAll, startServer, stopServer, takeOver } from './link.ts'

/** Starts the demo: first the server in its worker, then Rift as always. */
const root = document.getElementById('root')!

function tell(title: string, text: string, button?: [string, () => void]) {
  const box = document.createElement('div')
  box.className = 'waking'
  box.innerHTML = `<img src="${import.meta.env.BASE_URL}icon.svg" alt="" width="56" height="56"><h1></h1><p></p>`
  box.querySelector('h1')!.textContent = title
  box.querySelector('p')!.textContent = text
  if (button) {
    const b = document.createElement('button')
    b.className = 'btn main'
    b.textContent = button[0]
    b.onclick = button[1]
    box.append(b)
  }
  document.body.querySelector('.waking')?.remove()
  document.body.append(box)
}
const awake = () => document.body.querySelector('.waking')?.remove()

/** Only one tab can have the database. The newest one gets it. */
const tabs = new BroadcastChannel('rift-demo')
let running = false
tabs.onmessage = async () => {
  if (!running) return
  running = false
  await Promise.race([saveAll(), new Promise((r) => setTimeout(r, 3000))])
  stopServer()
  root.remove()
  tell('Open in another tab', 'The demo runs in one tab at a time. What you made is safe.', ['Use it here', () => location.reload()])
}

/** The first visit opens on the example project, made with the same calls as the button for it. */
const BEGUN = 'rift-demo-begun'
async function begin() {
  if (localStorage.getItem(BEGUN)) return
  const [{ api }, { loadTree, world }, { addTemplate, TEMPLATES }] = await Promise.all([import('../lib/api.ts'), import('../lib/world.ts'), import('../learn/templates.ts')])
  world.set({ me: await api.get('/me') })
  await loadTree()
  if (!world.get().tree.length) {
    tell('Rift', 'Setting up an example project.')
    await addTemplate(TEMPLATES.find((t) => t.id === 'golden')!)
  }
  localStorage.setItem(BEGUN, '1')
}

export async function startOver() {
  running = false
  stopServer()
  await new Promise<void>((done, fail) => {
    const r = indexedDB.deleteDatabase(`/pglite/${DATA}`)
    r.onsuccess = () => done()
    r.onerror = () => fail(r.error)
    // A closing connection can hold it up for a moment. It still goes through.
    r.onblocked = () => setTimeout(done, 1500)
  })
  for (const k of Object.keys(localStorage)) if (k.startsWith('rift')) localStorage.removeItem(k)
  location.assign(pathOf('/'))
}

async function wake() {
  tell('Rift', 'Getting ready. The first visit loads about 6 MB.')
  const slow = setTimeout(() => tell('Rift', 'Still getting ready. If the demo is open in another tab, close it there.'), 12_000)
  tabs.postMessage('mine')
  const files = catchFiles().catch(() => {})
  await startServer()
  clearTimeout(slow)
  takeOver()
  await files
  running = true
  // A phone may never come back to a tab that was left, so everything is saved right then.
  document.addEventListener('visibilitychange', () => { if (document.hidden && running) void saveAll() })
  // Links in docs are written as paths of the app. A second tab would only take this one's place.
  for (const t of ['click', 'auxclick'] as const) {
    addEventListener(t, (e) => {
      const a = (e.target as Element).closest?.('a[href]')
      if (a?.getAttribute('href')![0] !== '/' || !(e.ctrlKey || e.metaKey || e.button === 1)) return
      e.preventDefault()
      e.stopPropagation()
      location.assign(SITE + a.getAttribute('href'))
    }, true)
  }
  // Without the example Rift works too, and offers it on the empty canvas.
  await begin().catch(console.error)
  extras.badge = lazy(() => import('./About.tsx'))
  await import('../main.tsx')
  awake()
}
wake().catch((e) => {
  console.error(e)
  tell('The demo can’t start here', 'It needs a recent browser that lets this site keep data. Private windows often don’t.', ['Try again', () => location.reload()])
})
