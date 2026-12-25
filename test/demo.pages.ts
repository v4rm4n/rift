import { readFileSync } from 'node:fs'
import { expect, test, type Page } from '@playwright/test'

/** The demo as GitHub Pages serves it: static files in a folder, and nothing that answers. */
const problems: string[] = []
function watch(page: Page) {
  page.on('pageerror', (e) => problems.push(String(e.stack || e)))
  page.on('console', (m) => { if (m.type() === 'error') problems.push(m.text()) })
}
test.beforeEach(({ page }) => watch(page))
test.afterEach(() => expect(problems.splice(0)).toEqual([]))

const here = (page: Page) => page.getByRole('navigation', { name: 'Path' }).getByRole('textbox')
const ask = (page: Page, method: string, path: string, body?: unknown) => page.evaluate(async ([method, path, body]) => {
  const r = await fetch(`/api${path}`, { method: method as string, ...(body ? { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) } : {}) })
  return { status: r.status, body: await r.json() }
}, [method, path, body] as const)
async function open(page: Page) {
  await page.goto('./')
  await expect(here(page)).toHaveValue('Golden template', { timeout: 30_000 })
}
/** Where the demo has written down what was drawn. */
const settled = (page: Page) => page.waitForTimeout(1500)

test('opens on the example, and what is drawn is there after a reload, also from a link to a module', async ({ page }) => {
  await open(page)
  await expect(page).toHaveURL(/\/rift\/m\/[\w-]+$/)
  const { id } = (await ask(page, 'POST', '/modules', { title: 'Mine', color: 'blue' })).body
  await settled(page)
  await page.goto(`./m/${id}`)
  await expect(here(page)).toHaveValue('Mine')
  await page.keyboard.press('r')
  await page.mouse.move(400, 300)
  await page.mouse.down()
  await page.mouse.move(700, 450, { steps: 5 })
  await page.mouse.up()
  await settled(page)
  await page.reload()
  await expect(here(page)).toHaveValue('Mine')
  const file = (await ask(page, 'GET', `/modules/${id}/export`)).body
  expect(file.root.objects.map((o: any) => o.type)).toEqual(['rect'])
})

test('tasks, versions, snapshots and lessons work as they do with a server', async ({ page }) => {
  await open(page)
  const at = page.url().split('/').at(-1)!
  const tasks = (await ask(page, 'GET', '/tasks')).body
  expect(tasks.length).toBeGreaterThan(5)
  expect((await ask(page, 'PATCH', `/tasks/${tasks[0].id}`, { state: 'done' })).status).toBe(200)
  expect((await ask(page, 'POST', `/modules/${at}/versions`, { name: 'Before' })).status).toBe(200)
  expect((await ask(page, 'POST', `/modules/${at}/snapshot`)).status).toBe(200)
  await page.getByRole('button', { name: 'Settings' }).click()
  await page.getByRole('button', { name: 'Learn' }).click()
  await page.getByRole('button', { name: /^Try: / }).first().click()
  await expect(page).toHaveURL(/\/rift\/m\//)
  await page.keyboard.press('Shift+Q')
  await expect(page.locator('.planfull')).toBeVisible()
})

test('pictures and videos reach the page, videos in parts', async ({ page }) => {
  await open(page)
  const at = page.url().split('/').at(-1)!
  const film = [...readFileSync('client/src/learn/media/film.webm')]
  const seen = await page.evaluate(async ([at, film]) => {
    const sent = await new Promise<any>((done) => {
      const x = new XMLHttpRequest()
      x.open('POST', `/api/modules/${at}/films`)
      x.setRequestHeader('content-type', 'video/webm')
      x.responseType = 'json'
      x.onload = () => done(x.response)
      x.send(new Blob([new Uint8Array(film as number[])]))
    })
    const v = document.createElement('video')
    v.muted = true
    v.src = `/api/assets/${sent.id}`
    await new Promise((done, fail) => { v.onloadeddata = done; v.onerror = () => fail(new Error(v.error?.message)) })
    v.currentTime = v.duration / 2
    await new Promise((done) => { v.onseeked = done })
    const part = await fetch(`/api/assets/${sent.id}`, { headers: { range: 'bytes=10-19' } })
    const head = await fetch(`/api/assets/${sent.id}`, { method: 'HEAD' })
    return { width: v.videoWidth, part: part.status, bytes: (await part.arrayBuffer()).byteLength, type: head.headers.get('content-type'), size: Number(head.headers.get('content-length')) }
  }, [at, film] as const)
  expect(seen).toEqual({ width: expect.any(Number), part: 206, bytes: 10, type: 'video/webm', size: film.length })
  expect(seen.width).toBeGreaterThan(0)
})

test('what needs a server says so', async ({ page }) => {
  await open(page)
  const at = page.url().split('/').at(-1)!
  await page.getByRole('button', { name: 'Demo' }).click()
  await expect(page.getByRole('dialog')).toContainText('With a server you also get')
  await page.keyboard.press('Escape')
  await page.getByRole('button', { name: 'Settings' }).click()
  const needs = page.locator('main').getByText('Needs a server')
  for (const tab of ['Profile', 'People', 'Integrations']) {
    await page.getByRole('navigation', { name: 'Settings' }).getByRole('button', { name: tab, exact: true }).click()
    await expect(needs.first()).toBeVisible()
  }
  for (const tab of ['Appearance', 'Modules and sharing', 'Trash', 'Limits', 'Monitoring']) {
    await page.getByRole('navigation', { name: 'Settings' }).getByRole('button', { name: tab, exact: true }).click()
    await expect(page.locator('main .card').first()).toBeVisible()
  }
  await page.goto(`./settings/sharing/${at}`)
  await expect(needs).toBeVisible()
  await expect(page.getByLabel('Add someone')).toHaveCount(0)
  await page.goto('./settings/integrations/gitlab')
  await expect(needs).toBeVisible()
  await page.goto('./')
  await expect(page.getByRole('button', { name: 'Settings' })).toBeVisible({ timeout: 20_000 })
  const link = await ask(page, 'PUT', `/modules/${at}/link`, { rank: 1 })
  expect(link).toEqual({ status: 403, body: { error: 'A public link needs a server. This demo runs only in your browser.' } })
})

test('a second tab takes over, and nothing is lost', async ({ page, context }) => {
  await open(page)
  await ask(page, 'POST', '/modules', { title: 'From the first tab', color: 'red' })
  const second = await context.newPage()
  watch(second)
  await second.goto('./')
  await expect(page.getByRole('heading', { name: 'Open in another tab' })).toBeVisible({ timeout: 20_000 })
  await expect(second.getByRole('button', { name: 'Settings' })).toBeVisible({ timeout: 20_000 })
  expect((await ask(second, 'GET', '/tree')).body.map((m: any) => m.title)).toContain('From the first tab')
  await page.getByRole('button', { name: 'Use it here' }).click()
  await expect(page.getByRole('button', { name: 'Settings' })).toBeVisible({ timeout: 20_000 })
  await expect(second.getByRole('heading', { name: 'Open in another tab' })).toBeVisible()
})

test('starting over brings the example back', async ({ page }) => {
  await open(page)
  await ask(page, 'POST', '/modules', { title: 'Gone soon', color: 'red' })
  await page.getByRole('button', { name: 'Demo' }).click()
  await page.getByRole('button', { name: 'Start over' }).click()
  await expect(page.getByRole('dialog', { name: 'Start over?' })).toBeVisible()
  await Promise.all([page.waitForEvent('load'), page.getByRole('dialog', { name: 'Start over?' }).getByRole('button', { name: 'Start over' }).click()])
  await expect(here(page)).toHaveValue('Golden template', { timeout: 30_000 })
  const titles = (await ask(page, 'GET', '/tree')).body.map((m: any) => m.title)
  expect(titles).toContain('Golden template')
  expect(titles).not.toContain('Gone soon')
})
