import { readFileSync } from 'node:fs'
import { expect, test, type Browser, type BrowserContext, type Page } from '@playwright/test'
import { GitLab, user } from './gitlab.ts'

const problems: string[] = []
function watch(page: Page) {
  page.on('pageerror', (e) => problems.push(String(e)))
  page.on('console', (m) => { if (m.type() === 'error') problems.push(m.text()) })
}
const visitors: BrowserContext[] = []
async function visitor(browser: Browser) {
  visitors.push(await browser.newContext())
  return visitors.at(-1)!.newPage()
}
async function signIn(page: Page) {
  watch(page)
  await page.goto('/')
  await page.getByLabel('Email').fill('admin@test.dev')
  await page.getByLabel('Password').fill('admin-password')
  await page.getByRole('button', { name: 'Dive in' }).click()
  await expect(page.getByRole('button', { name: 'Settings' })).toBeVisible()
}
/** The first sign-in with a password an admin made ends in choosing one's own. */
async function firstTime(page: Page, email: string, password: string) {
  await page.goto('/')
  await page.getByLabel('Email').fill(email)
  await page.getByLabel('Password').fill(password)
  await page.getByRole('button', { name: 'Dive in' }).click()
  await page.getByLabel('Pick a password').fill('my-own-password')
  await page.getByRole('button', { name: 'Save and dive in' }).click()
}
async function drag(page: Page, x1: number, y1: number, x2: number, y2: number) {
  await page.mouse.move(x1, y1)
  await page.mouse.down()
  await page.mouse.move(x2, y2, { steps: 6 })
  await page.mouse.up()
}
/** Dive into a new module with this name; returns its id. */
async function newModule(page: Page, title: string) {
  const id = await page.evaluate(async (title) => (await (await fetch('/api/modules', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ title, color: 'blue' }),
  })).json()).id as string, title)
  await page.goto(`/m/${id}`)
  await expect(here(page)).toHaveValue(title)
  return id
}
const here = (page: Page) => page.getByRole('navigation', { name: 'Path' }).getByRole('textbox')
const objects = (page: Page, id: string) => page.evaluate(async (id) => {
  const file = await (await fetch(`/api/modules/${id}/export`)).json()
  return file.root.objects as { type: string; text?: string }[]
}, id)

test.afterEach(async () => {
  await Promise.all(visitors.splice(0).map((c) => c.close()))
  expect(problems.splice(0)).toEqual([])
})

test('draw, label, turn into a module, dive in and back out', async ({ page }) => {
  await signIn(page)
  const id = await newModule(page, 'Drawing')
  await page.keyboard.press('r')
  await drag(page, 300, 250, 500, 380)
  await page.keyboard.press('Enter')
  await page.getByRole('textbox', { name: 'Text' }).fill('Engine')
  await page.keyboard.press('Escape')
  await page.keyboard.press('t')
  await page.mouse.click(700, 500)
  await page.getByRole('textbox', { name: 'Text' }).fill('a note to self')
  await page.keyboard.press('Escape')
  await expect.poll(async () => (await objects(page, id)).map((o) => o.text)).toEqual(['Engine', 'a note to self'])

  await page.mouse.click(302, 300)
  await page.getByRole('button', { name: 'Make module' }).click()
  await page.getByRole('button', { name: 'Dive in' }).click()
  await expect(here(page)).toHaveValue('Engine')
  await page.keyboard.press('Escape')
  await expect(here(page)).toHaveValue('Drawing')

  // Zooming keeps going through the module's walls, both ways.
  const zoomTo = async (by: number, name: string) => {
    await page.mouse.move(400, 315)
    await page.keyboard.down('Control')
    await expect.poll(async () => { await page.mouse.wheel(0, by); return here(page).inputValue() }, { intervals: [60] }).toBe(name)
    await page.keyboard.up('Control')
  }
  await zoomTo(-100, 'Engine')
  await page.waitForTimeout(600)
  await zoomTo(100, 'Drawing')
  await page.waitForTimeout(600)
  await page.keyboard.press('Control+z')
  await expect.poll(async () => (await objects(page, id)).map((o) => o.type).sort()).toEqual(['rect', 'text'])
})

test('a guest joins by link, sees live changes and cannot edit', async ({ page, browser }) => {
  await signIn(page)
  const id = await newModule(page, 'Shared')
  await page.goto(`/settings/sharing/${id}`)
  await page.getByRole('switch', { name: 'Public link' }).click()
  const link = await page.getByLabel('Link', { exact: true }).inputValue()
  await page.getByRole('button', { name: 'Open', exact: true }).click()

  const guest = await visitor(browser)
  watch(guest)
  await guest.goto(link)
  await expect(guest.getByText('Looking only')).toBeVisible()
  await expect(guest.getByRole('button', { name: 'Rectangle' })).toHaveCount(0)
  const before = await guest.locator('.board-canvas').first().screenshot()
  await page.keyboard.press('r')
  await drag(page, 400, 300, 600, 420)
  await expect.poll(async () => (await guest.locator('.board-canvas').first().screenshot()).equals(before)).toBe(false)
})

test('settings: theme sticks, admin adds a person', async ({ page }) => {
  await signIn(page)
  await page.goto('/settings/appearance')
  await page.getByRole('button', { name: 'Carbon' }).click()
  await page.waitForTimeout(500)
  await page.reload()
  await expect(page.getByRole('button', { name: 'Carbon' })).toHaveAttribute('aria-pressed', 'true')
  await page.goto('/settings/people')
  await page.getByLabel('Name').fill('Someone New')
  await page.getByLabel('Email').fill(`someone${Date.now()}@test.dev`)
  await page.getByRole('button', { name: 'Add', exact: true }).click()
  await expect(page.getByText('Shown only once.')).toBeVisible()
  await page.goto('/settings/stats')
  await expect(page.getByText('Usual response')).toBeVisible()
})

const call = (page: Page, method: string, path: string, body?: object) => page.evaluate(async ([method, path, body]) => {
  const r = await fetch(`/api${path}`, { method, headers: body ? { 'content-type': 'application/json' } : {}, body: body && JSON.stringify(body) })
  return r.json()
}, [method, path, body] as const)

test('a shared module waits, is accepted, taken off the canvas and brought back', async ({ page, browser }) => {
  await signIn(page)
  const email = `friend${Date.now()}@test.dev`
  const { id: friendId, password } = await call(page, 'POST', '/admin/users', { name: 'Fay Friend', email })
  const title = `Gift ${Date.now()}`
  const id = await newModule(page, title)
  await page.goto(`/settings/sharing/${id}`)
  // Nothing typed is everyone, by alphabet. Typing narrows it down, also by address.
  const who = page.getByRole('combobox', { name: 'Add someone' })
  await who.click()
  const names = await page.getByRole('option').locator('span').allTextContents()
  expect(names).toEqual([...names].sort((a, b) => a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' })))
  await who.fill('fay fr')
  await expect(page.getByRole('option').first()).toContainText('Fay Friend')
  await who.fill(email.split('@')[0])
  await expect(page.locator('.choices [role=option]')).toHaveCount(1)
  await page.keyboard.press('Enter')
  await expect(who).toHaveValue('Fay Friend')
  await page.getByRole('button', { name: 'Add', exact: true }).click()
  await expect(page.getByText('hasn’t answered yet')).toBeVisible()

  const friend = await visitor(browser)
  watch(friend)
  await firstTime(friend, email, password)
  await friend.getByRole('button', { name: '1 waiting' }).click()
  await friend.getByLabel(/^Next time/).selectOption('week')
  await friend.getByRole('button', { name: 'Accept' }).click()
  await expect(friend.getByRole('switch', { name: new RegExp(title) })).toBeChecked()
  await expect(page.getByText('hasn’t answered yet')).toHaveCount(0)
  // Trusted for a week: the next one is simply there.
  const second = await newModule(page, 'Second')
  await call(page, 'PUT', `/modules/${second}/people/${friendId}`, { rank: 1 })
  await expect(friend.getByRole('switch', { name: /Second/ })).toBeChecked()
  await call(page, 'POST', `/modules/${second}/trash`)
  await expect(friend.getByRole('switch', { name: /Second/ })).toHaveCount(0)

  await friend.getByRole('button', { name: 'Back to canvas' }).click()
  await friend.getByRole('button', { name: 'Fit everything' }).click()
  await friend.waitForTimeout(700)
  await friend.mouse.click(640, 400)
  await expect(friend.getByRole('textbox', { name: 'Module title' })).toHaveValue(title)
  await friend.keyboard.press('Delete')
  await expect(friend.getByText(/is off your canvas/)).toBeVisible()
  await friend.goto('/settings/sharing')
  const flip = friend.getByRole('switch', { name: new RegExp(title) })
  await expect(flip).not.toBeChecked()
  await flip.click()
  await expect(flip).toBeChecked()
})

test('an invited person opens their link, picks a password and is in', async ({ page, browser }) => {
  await signIn(page)
  await page.goto('/settings/people')
  const email = `newbie${Date.now()}@test.dev`
  await page.getByLabel('Addresses').fill(`${email}, second-${email}`)
  await page.getByRole('button', { name: 'Make links' }).click()
  await expect(page.getByText('2 people invited.')).toBeVisible()
  const { list } = await call(page, 'GET', '/admin/invites')
  const { link } = list.find((i: { email: string }) => i.email === email)

  const person = await visitor(browser)
  watch(person)
  await person.goto(link)
  await expect(person.getByText('Admin invited you.')).toBeVisible()
  await expect(person.getByLabel('Email')).toHaveValue(email)
  await person.getByLabel('Your name').fill(`Bee ${email}`)
  await person.getByLabel('Pick a password').fill('long-enough')
  await person.getByRole('button', { name: 'Join Rift' }).click()
  await expect(person.getByRole('button', { name: 'Settings' })).toBeVisible()
  await expect(person).toHaveURL(/\/$/)

  await page.reload()
  await expect(page.getByText(`Bee ${email}`)).toBeVisible()
  await page.getByLabel(`Cancel the invite for second-${email}`).click()
  await expect(page.getByText('The link no longer works.')).toBeVisible()
})

test('hover labels sit on top of everything around them', async ({ page }) => {
  await signIn(page)
  await page.keyboard.press('r')
  await page.getByRole('button', { name: 'All colours' }).first().click()
  const swatch = page.locator('.style .sw').nth(6)
  await swatch.hover()
  const tip = page.locator('.tip.on')
  await expect(tip).toHaveText((await swatch.getAttribute('data-tip'))!)
  const covered = await tip.evaluate((el) => {
    el.style.pointerEvents = 'auto'
    const b = el.getBoundingClientRect()
    return [0.1, 0.5, 0.9].some((k) => document.elementFromPoint(b.left + b.width * k, b.top + b.height / 2) !== el)
  })
  expect(covered).toBe(false)
})

test('fade the rest, point with the laser, and find each other', async ({ page, browser }) => {
  await signIn(page)
  const id = await newModule(page, 'Together')
  await page.keyboard.press('r')
  await drag(page, 300, 250, 500, 380)
  await page.keyboard.press('r')
  await drag(page, 700, 250, 900, 380)
  await page.keyboard.press('f')
  await expect(page.getByText('Only the selection')).toBeVisible()
  await page.keyboard.press('Control+a')
  await page.keyboard.press('Escape') // drops the selection
  await page.keyboard.press('Escape') // brings the rest back
  await expect(page.getByText('Only the selection')).toHaveCount(0)
  await expect(here(page)).toHaveValue('Together')

  const { token } = await call(page, 'PUT', `/modules/${id}/link`, { rank: 1 })
  const guest = await visitor(browser)
  watch(guest)
  await guest.goto(`/g/${token}`)
  await expect(guest.getByText('Looking only')).toBeVisible()
  await guest.mouse.move(400, 600)
  await expect(page.getByRole('button', { name: '1 person around' })).toBeVisible()
  const top = page.locator('.board-canvas').last()
  await page.waitForTimeout(400)
  const before = await top.screenshot()
  await guest.keyboard.press('k') // spectators may point too
  await drag(guest, 300, 600, 600, 640)
  await expect.poll(async () => (await top.screenshot()).equals(before)).toBe(false)

  // From somewhere else, the list leads to their module and cursor.
  await page.getByRole('button', { name: 'Home' }).click()
  await expect(here(page)).toHaveCount(0)
  await page.getByRole('button', { name: '1 person around' }).click()
  await page.getByRole('button', { name: /in Together/ }).click()
  await expect(here(page)).toHaveValue('Together')
})

test('the laser trail ends where the button is let go', async ({ page }) => {
  await signIn(page)
  await newModule(page, 'Pointing')
  await page.mouse.move(300, 300)
  await page.waitForTimeout(400)
  // Halfway between where one stroke ends and the next begins.
  const between = { x: 560, y: 300, width: 80, height: 200 }
  const clean = await page.screenshot({ clip: between })
  await page.keyboard.press('k')
  await drag(page, 300, 300, 400, 400)
  await page.mouse.move(800, 400)
  expect((await page.screenshot({ clip: between })).equals(clean)).toBe(true)
  await drag(page, 800, 400, 900, 300)
  expect((await page.screenshot({ clip: between })).equals(clean)).toBe(true)
  // Holding the button across it does leave light there.
  await drag(page, 800, 400, 420, 380)
  expect((await page.screenshot({ clip: between })).equals(clean)).toBe(false)
})

test('pick several: trash, restore, delete for good, and take off the canvas', async ({ page }) => {
  await signIn(page)
  const tag = `Pile${Date.now()}`
  for (const n of [1, 2, 3, 4, 5]) await call(page, 'POST', '/modules', { title: `${tag} ${n}`, color: 'red' })
  await call(page, 'POST', '/modules', { title: `Keep ${tag.slice(4)}`, color: 'red' })
  await page.goto('/settings/sharing')
  const bar = page.getByRole('group', { name: 'Picked' })
  const find = page.getByLabel('Find a module')
  await page.getByLabel(`Pick Keep ${tag.slice(4)}`).check()
  await find.fill(tag)
  // What the filter hides is never acted on.
  await expect(bar.getByText('Pick all')).toBeVisible()
  await bar.getByRole('checkbox').check()
  await expect(bar.getByText('5 of 5')).toBeVisible()
  await bar.getByRole('button', { name: 'Take off canvas' }).click()
  await expect(page.getByRole('switch', { checked: false })).toHaveCount(5)
  await bar.getByRole('checkbox').check()
  await bar.getByRole('button', { name: 'Move to trash' }).click()
  await page.getByRole('dialog').getByRole('button', { name: 'Move to trash' }).click()
  await expect(page.getByText('5 modules moved to the trash.')).toBeVisible()
  await expect(page.getByText('No module by that name.')).toBeVisible()
  await find.fill('')
  await expect(page.getByLabel(`Pick Keep ${tag.slice(4)}`)).toBeChecked()

  await page.getByRole('button', { name: 'Trash', exact: true }).click()
  await page.getByLabel('Find in the trash').fill(tag)
  await page.getByLabel('Order').selectOption('name')
  await page.getByLabel(`Pick ${tag} 1`).click()
  await page.getByLabel(`Pick ${tag} 3`).click({ modifiers: ['Shift'] })
  await expect(bar.getByText('3 of 5')).toBeVisible()
  await bar.getByRole('button', { name: 'Restore' }).click()
  await expect(page.getByText('3 modules are back.')).toBeVisible()
  await bar.getByRole('checkbox').check()
  await bar.getByRole('button', { name: 'Delete for good' }).click()
  await page.getByRole('dialog').getByRole('button', { name: 'Delete for good' }).click()
  await expect(page.getByText('Nothing in the trash matches.').or(page.getByText('The trash is empty.'))).toBeVisible()
  const left = ((await call(page, 'GET', '/tree')) as { title: string }[]).filter((m) => m.title.startsWith(tag)).map((m) => m.title).sort()
  expect(left).toEqual([1, 2, 3].map((n) => `${tag} ${n}`))
})

test('new things come with a pet name, picked so that typing replaces it', async ({ page }) => {
  await signIn(page)
  const id = await newModule(page, 'Pets')
  const pet = /^[A-Z][a-z]+ [A-Z][a-z]+$/
  const titles = async () => ((await call(page, 'GET', '/tree')) as { title: string; parentId: string }[]).filter((m) => m.parentId === id).map((m) => m.title)
  // A module.
  await page.keyboard.press('m')
  await drag(page, 200, 250, 420, 400)
  const field = page.locator('.cardbar').getByRole('textbox', { name: 'Module title' })
  await expect(field).toBeFocused()
  await expect(field).toHaveValue(pet)
  await page.keyboard.press('Enter')
  expect((await titles())[0]).toMatch(pet)
  await page.mouse.click(700, 600)
  await page.keyboard.press('m')
  await drag(page, 500, 250, 720, 400)
  await expect(field).toBeFocused()
  await page.keyboard.type('Named')
  await page.keyboard.press('Enter')
  await expect.poll(async () => (await titles()).includes('Named')).toBe(true)
  // A doc.
  await page.mouse.click(700, 600)
  await page.keyboard.press('w')
  const title = page.getByRole('textbox', { name: 'Title', exact: true })
  await expect(title).toBeFocused()
  await expect(title).toHaveValue(pet)
  expect(await title.evaluate((e: HTMLInputElement) => e.selectionEnd! - e.selectionStart! === e.value.length)).toBe(true)
  await page.keyboard.type('Read me')
  await expect(title).toHaveValue('Read me')
  await page.getByRole('button', { name: 'Close', exact: true }).first().click()
  // A plan is asked for by name, and has one to start from.
  await page.keyboard.press('q')
  await page.locator('.side.plan').getByRole('button', { name: 'This module' }).click()
  await page.locator('.side.plan').getByRole('button', { name: 'New plan' }).click()
  const name = page.getByRole('dialog').getByRole('textbox', { name: 'Name' })
  await expect(name).toHaveValue(pet)
  expect(await name.evaluate((e: HTMLInputElement) => e.selectionEnd! - e.selectionStart! === e.value.length)).toBe(true)
})

test('pick several groups and lock, hide or ungroup them together', async ({ page }) => {
  await signIn(page)
  await newModule(page, 'Grouped')
  for (const x of [200, 400, 600]) {
    await page.keyboard.press('r')
    await drag(page, x, 250, x + 100, 350)
    await page.keyboard.press('Control+g')
  }
  const panel = page.getByRole('region', { name: 'Groups' })
  for (const n of [1, 2, 3]) {
    const name = panel.getByRole('textbox', { name: 'Group name' }).nth(n - 1)
    await name.click()
    await page.keyboard.type(`Group ${n}`)
    await page.keyboard.press('Enter')
  }
  await page.mouse.click(700, 560)
  const bar = panel.getByRole('group', { name: 'Picked' })
  await panel.getByLabel('Pick Group 1').check()
  await panel.getByLabel('Pick Group 2').check()
  await bar.getByRole('button', { name: 'Hide' }).click()
  await expect(panel.locator('li.off')).toHaveCount(2)
  await page.keyboard.press('Control+z') // one step for all of them
  await expect(panel.locator('li.off')).toHaveCount(0)
  await bar.getByRole('button', { name: 'Lock', exact: true }).click()
  await expect(panel.locator('.item').getByRole('button', { name: 'Unlock' })).toHaveCount(2)
  await bar.getByRole('button', { name: 'Unlock' }).click()
  await bar.getByRole('button', { name: 'Ungroup' }).click()
  await expect(panel.locator('li')).toHaveCount(1)
})

test('comment on an object, answer from elsewhere, resolve', async ({ page, browser }) => {
  await signIn(page)
  const id = await newModule(page, 'Talk')
  await page.keyboard.press('r')
  await drag(page, 300, 250, 500, 380)
  await page.keyboard.press('Escape')
  await page.keyboard.press('Control+a')
  await expect.poll(async () => (await objects(page, id)).length).toBe(1)
  await page.keyboard.press('c')
  await page.getByRole('textbox', { name: 'Write a comment' }).fill('Is this box needed?')
  await page.keyboard.press('Enter')
  const talk = page.getByRole('group', { name: 'Conversation' })
  await expect(talk.getByText('Is this box needed?')).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(talk).toHaveCount(0)
  await expect(here(page)).toHaveValue('Talk')

  // A guest who may contribute answers, and it shows up by itself.
  const { token } = await call(page, 'PUT', `/modules/${id}/link`, { rank: 2 })
  const guest = await visitor(browser)
  watch(guest)
  await guest.goto(`/g/${token}`)
  await guest.getByRole('button', { name: /^Comment on Rectangle/ }).click()
  await guest.getByRole('textbox', { name: 'Reply' }).fill('Yes, it holds the rest')
  await guest.getByRole('button', { name: 'Send' }).click()
  await expect(guest.getByText('Yes, it holds the rest')).toBeVisible()

  await page.getByRole('button', { name: 'Comments, 1 open' }).click()
  await page.getByRole('region', { name: 'Comments' }).getByText('Is this box needed?').click()
  await expect(talk.getByText('Yes, it holds the rest')).toBeVisible()
  await talk.getByRole('button', { name: 'Resolve' }).click()
  await expect(page.getByRole('button', { name: /^Comment on/ })).toHaveCount(0)
  await expect(guest.getByRole('button', { name: 'Comments', exact: true })).toBeVisible()

  // An address can lead straight to a conversation.
  const [t] = await call(page, 'GET', `/modules/${id}/comments`)
  await page.goto(`/m/${id}/c/${t.id}`)
  await expect(talk.getByText('Is this box needed?')).toBeVisible()
  await expect(page).toHaveURL(new RegExp(`/m/${id}$`))
})

test('the rabbit hole goes down and comes back up, drawings and all', async ({ page }) => {
  watch(page)
  await page.goto('/')
  await drag(page, 250, 560, 420, 620)
  await page.mouse.click(1080, 400)
  await expect(page.getByText('1 level down')).toBeVisible()
  await page.waitForTimeout(700)
  await page.mouse.click(1080, 400)
  await expect(page.getByText('2 levels down')).toBeVisible()
  await page.getByRole('button', { name: 'Back up' }).click()
  await expect(page.getByText('1 level down')).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(page.getByText(/levels? down/)).toHaveCount(0)
  await page.getByLabel('Email').fill('admin@test.dev')
  await page.getByLabel('Password').fill('admin-password')
  await page.getByRole('button', { name: 'Dive in' }).click()
  await expect(page.getByRole('button', { name: 'Settings' })).toBeVisible()
})

test('carry things into a module, up the path and onto the tree, and take it back', async ({ page }) => {
  await signIn(page)
  const outer = await newModule(page, 'Outer')
  const inner = await page.evaluate(async (parentId) => (await (await fetch('/api/modules', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ title: 'Inner', color: 'red', parentId }),
  })).json()).id as string, outer)
  const kinds = async (id: string) => (await objects(page, id)).map((o) => o.type === 'module' ? 'card' : o.text || o.type).sort()
  await expect.poll(() => kinds(outer)).toEqual(['card'])
  await page.keyboard.press('Shift+Digit1')
  await page.waitForTimeout(600)
  // Two boxes and the connector between them, left of the card, and one that stays connected to them.
  const box = async (x: number, y: number, name: string) => {
    await page.keyboard.press('r')
    await drag(page, x, y, x + 90, y + 60)
    await page.keyboard.press('Enter')
    await page.getByRole('textbox', { name: 'Text' }).fill(name)
    await page.keyboard.press('Escape')
    await page.keyboard.press('Escape')
  }
  await box(150, 200, 'one')
  await box(150, 400, 'two')
  await box(330, 560, 'stay')
  const connect = async (x1: number, y1: number, x2: number, y2: number) => { await page.keyboard.press('a'); await drag(page, x1, y1, x2, y2); await page.keyboard.press('Escape') }
  await connect(195, 250, 195, 410)
  await connect(230, 440, 340, 580)
  const start = ['card', 'link', 'link', 'one', 'stay', 'two']
  await expect.poll(() => kinds(outer)).toEqual(start)

  await drag(page, 120, 170, 270, 490)
  const card = { x: 640, y: 360 }
  const pick = async () => { await page.mouse.move(170, 220); await page.mouse.down(); await page.mouse.move(300, 300, { steps: 4 }) }

  // Without holding still, things just land on top of the module.
  await pick()
  await page.mouse.move(card.x, card.y, { steps: 4 })
  await page.mouse.up()
  await page.waitForTimeout(300)
  await expect(here(page)).toHaveValue('Outer')
  await page.keyboard.press('Control+z')

  // Escape while carrying goes back and changes nothing.
  await pick()
  await page.mouse.move(card.x, card.y, { steps: 4 })
  await expect(here(page)).toHaveValue('Inner')
  await page.waitForTimeout(700)
  await page.keyboard.press('Escape')
  await expect(here(page)).toHaveValue('Outer')
  await page.mouse.up()
  await page.waitForTimeout(700)
  expect(await kinds(outer)).toEqual(start)

  // Holding still dives in.
  await drag(page, 120, 170, 270, 490)
  await pick()
  await page.mouse.move(card.x, card.y, { steps: 4 })
  await expect(here(page)).toHaveValue('Inner')
  await page.mouse.move(500, 400, { steps: 4 })
  await page.mouse.up()
  await expect.poll(() => kinds(inner)).toEqual(['link', 'one', 'two'])
  expect(await kinds(outer)).toEqual(['card', 'link', 'stay'])
  const file = await objects(page, outer) as any[]
  const left = file.find((o) => o.type === 'link')
  expect([left.from?.id, left.to?.id].filter((x) => x?.startsWith('p:'))).toEqual([`p:${inner}`])

  // Undo works from inside, redo too.
  await page.keyboard.press('Control+z')
  await expect.poll(() => kinds(outer)).toEqual(start)
  expect(await kinds(inner)).toEqual([])
  await page.keyboard.press('Control+Shift+z')
  await expect.poll(() => kinds(inner)).toEqual(['link', 'one', 'two'])

  // Up: onto the name in the path. Undo from the other end.
  await page.keyboard.press('Control+a')
  await page.mouse.move(500, 400)
  await page.mouse.down()
  const crumb = (await page.getByRole('navigation', { name: 'Path' }).getByRole('button', { name: 'Outer' }).boundingBox())!
  await page.mouse.move(crumb.x + 10, crumb.y + 60, { steps: 4 })
  await page.mouse.move(crumb.x + crumb.width / 2, crumb.y + crumb.height / 2, { steps: 3 })
  await page.mouse.up()
  await expect(page.getByRole('status').getByText('Moved 3 things to “Outer”.')).toBeVisible()
  await expect.poll(() => kinds(outer)).toEqual(start)
  expect(await kinds(inner)).toEqual([])
  await page.keyboard.press('Escape')
  await expect(here(page)).toHaveValue('Outer')
  await page.waitForTimeout(700)
  await page.keyboard.press('Control+z')
  await expect.poll(() => kinds(inner)).toEqual(['link', 'one', 'two'])

  // The tree takes drops as well, and Undo is in the message.
  await page.keyboard.press('\\')
  await box(860, 150, 'late')
  const item = page.locator(`[data-level="${inner}"][role=treeitem]`)
  await expect(item).toBeInViewport()
  await page.waitForTimeout(300)
  const row = (await item.boundingBox())!
  await page.mouse.move(870, 165)
  await page.mouse.down()
  await page.mouse.move(row.x + 80, row.y + row.height / 2, { steps: 5 })
  await page.mouse.up()
  await expect.poll(() => kinds(inner)).toEqual(['late', 'link', 'one', 'two'])
  await page.getByRole('status').getByRole('button', { name: 'Undo' }).last().click()
  await expect.poll(() => kinds(outer)).toEqual(['card', 'late', 'link', 'stay'])

  // A nested module moves with everything in it, and comes back to the same spot.
  const parent = () => page.evaluate(async (id) => (await (await fetch('/api/tree')).json()).find((m: { id: string }) => m.id === id).parentId, inner)
  await page.keyboard.press('\\')
  await page.mouse.click(620, 480, { button: 'right' })
  await page.getByRole('menuitem', { name: 'Move up to home' }).click()
  await expect.poll(parent).toBe(null)
  await expect.poll(() => kinds(outer)).not.toContain('card')
  await page.keyboard.press('Control+z')
  await expect.poll(parent).toBe(outer)
  await expect.poll(() => kinds(outer)).toEqual(['card', 'late', 'link', 'stay'])
  expect(await kinds(inner)).toEqual(['link', 'one', 'two'])
})

test('someone asks for an invite and an admin sends it', async ({ page, browser }) => {
  await signIn(page)
  const n = Date.now()
  const { password } = await call(page, 'POST', '/admin/users', { name: 'Asker', email: `asker${n}@test.dev` })
  const them = await visitor(browser)
  watch(them)
  await firstTime(them, `asker${n}@test.dev`, password)
  await them.getByRole('button', { name: 'Settings' }).click()
  await them.getByRole('button', { name: 'Invite people' }).click()
  await them.getByLabel('Addresses').fill(`new${n}@test.dev, no${n}@test.dev`)
  await them.getByRole('button', { name: 'Ask an admin' }).click()
  await expect(them.getByText('Waiting', { exact: true })).toHaveCount(2)
  await page.getByRole('button', { name: /to invite/ }).click()
  const row = (who: string) => page.locator('.person').filter({ hasText: who })
  await row(`new${n}`).getByRole('button', { name: 'Invite' }).click()
  await expect(row(`new${n}`).getByRole('button', { name: 'Copy link' })).toBeVisible()
  await row(`no${n}`).getByRole('button', { name: 'Decline' }).click()
  await expect(them.getByText('Invited', { exact: true })).toBeVisible()
  await expect(them.getByText('Declined', { exact: true })).toBeVisible()
})

test('links join objects, and back and forward retrace the way', async ({ page }) => {
  await signIn(page)
  const box = (id: string, x: number, text: string) => ({ id, type: 'rect', x, y: 0, w: 160, h: 100, z: id, text })
  const [far, near] = [`Far ${Date.now()}`, `Near ${Date.now()}`]
  const { id: there } = await call(page, 'POST', '/modules', { title: far, color: 'red', objects: [box('goal', 5000, 'The goal'), box('zero', 0, 'Zero')] })
  const { id: from } = await call(page, 'POST', '/modules', { title: near, color: 'blue', objects: [box('start', 0, 'Start')] })
  await page.goto(`/m/${from}`)
  await expect(here(page)).toHaveValue(near)
  const href = async () => (await objects(page, from) as any[])[0].href

  // The middle of the screen is the middle of the only object.
  await page.waitForTimeout(500)
  const { width, height } = page.viewportSize()!
  await page.mouse.click(width / 2, height / 2)
  await page.keyboard.press('u')
  await page.getByPlaceholder(/Paste an address/).fill('google.com')
  await page.keyboard.press('Enter')
  await expect.poll(href).toBe('https://google.com/')
  await expect(page.getByRole('button', { name: 'google.com' })).toBeVisible()

  const paste = (text: string) => page.evaluate((text) => {
    const clipboardData = new DataTransfer()
    clipboardData.setData('text/plain', text)
    document.dispatchEvent(new ClipboardEvent('paste', { clipboardData }))
  }, text)
  await paste(new URL(`/m/${there}/o/goal`, page.url()).href)
  await expect.poll(href).toBe(`/m/${there}/o/goal`)

  // Ctrl click follows it, right to the object.
  await page.keyboard.press('Escape')
  await page.keyboard.down('Control')
  await page.mouse.click(width / 2, height / 2)
  await page.keyboard.up('Control')
  await expect(here(page)).toHaveValue(far)
  await expect(page).toHaveURL(new RegExp(`/m/${there}$`))
  await page.waitForTimeout(900)
  await page.mouse.click(width / 2, height / 2)
  await page.keyboard.press('Enter')
  await expect(page.getByRole('textbox', { name: 'Text' })).toHaveValue('The goal')
  await page.keyboard.press('Escape')

  await page.keyboard.press('Alt+ArrowLeft')
  await expect(here(page)).toHaveValue(near)
  await page.waitForTimeout(600)
  await page.getByRole('button', { name: 'Forward' }).click()
  await expect(here(page)).toHaveValue(far)

  // The address works on its own, and says so when there is nothing to find.
  await page.goto(`/m/${there}/o/goal`)
  await expect(here(page)).toHaveValue(far)
  await expect(page).toHaveURL(new RegExp(`/m/${there}$`))
  problems.length = 0
  await page.goto(`/m/${there}/o/nothing`)
  await expect(page.getByText('isn’t there any more')).toBeVisible()
  problems.length = 0 // the 404 behind that message
})

test('a row in the tree is dragged onto another module, after a word about who sees it', async ({ page }) => {
  await signIn(page)
  const now = Date.now()
  const { id: to } = await call(page, 'POST', '/modules', { title: `To ${now}`, color: 'red' })
  await call(page, 'PUT', `/modules/${to}/link`, { rank: 1 })
  const id = await newModule(page, `Moves ${now}`)
  await page.keyboard.press('\\')
  const row = (name: string) => page.getByRole('treeitem').filter({ hasText: name })
  await row(`Moves ${now}`).scrollIntoViewIfNeeded()
  const [a, b] = [(await row(`Moves ${now}`).boundingBox())!, (await row(`To ${now}`).boundingBox())!]
  await drag(page, a.x + 90, a.y + 12, b.x + 90, b.y + 12)
  await expect(page.getByRole('dialog')).toContainText('Anyone with the public link will be able to open it.')
  await page.getByRole('dialog').getByRole('button', { name: 'Move' }).click()
  await expect.poll(async () => ((await call(page, 'GET', '/tree')) as any[]).find((t) => t.id === id).parentId).toBe(to)
  await expect(page.getByRole('navigation', { name: 'Path' })).toContainText(`To ${now}`)
})

test('comments can be hidden one by one or all together', async ({ page }) => {
  await signIn(page)
  const { id } = await call(page, 'POST', '/modules', { title: 'Hush', color: 'red', objects: ['one', 'two'].map((id, i) => ({ id, type: 'rect', x: i * 300, y: 0, w: 160, h: 100, z: id, text: id })) })
  for (const object of ['one', 'two']) await call(page, 'POST', `/modules/${id}/comments`, { object, text: `About ${object}` })
  await page.goto(`/m/${id}`)
  const pin = (name: string) => page.getByRole('button', { name: `Comment on ${name}` })
  await expect(pin('one')).toBeVisible()
  await pin('one').click()
  await page.getByRole('button', { name: 'Hide for me' }).click()
  await expect(pin('one')).toHaveCount(0)
  await expect(pin('two')).toBeVisible()
  await page.keyboard.press('Shift+C')
  await expect(pin('two')).toHaveCount(0)
  await page.waitForTimeout(300)
  await page.reload()
  await page.getByRole('button', { name: 'Comments, hidden' }).click()
  await page.getByRole('button', { name: 'Show them on the canvas' }).click()
  await expect(pin('two')).toBeVisible()
  await page.getByRole('button', { name: 'Hidden', exact: true }).click()
  await page.getByRole('button', { name: 'Show again' }).click()
  await expect(pin('one')).toBeVisible()
})

test('an admin sees what deactivating someone does, and that person’s choice decides', async ({ page, browser }) => {
  await signIn(page)
  const n = Date.now()
  await call(page, 'POST', '/admin/users', { name: `Heir ${n}`, email: `heir${n}@test.dev` })
  const { password } = await call(page, 'POST', '/admin/users', { name: `Leaver ${n}`, email: `leaver${n}@test.dev` })
  const them = await visitor(browser)
  watch(them)
  await firstTime(them, `leaver${n}@test.dev`, password)
  await expect(them.getByRole('button', { name: 'Settings' })).toBeVisible()
  await call(them, 'POST', '/modules', { title: 'Mine', color: 'blue' })
  await page.goto('/settings/people')
  await page.getByLabel('Find someone').fill(`Leaver ${n}`)
  const row = page.locator('.person').filter({ hasText: `Leaver ${n}` })
  await row.getByRole('button', { name: 'Deactivate' }).click()
  await expect(page.getByRole('dialog')).toContainText('1 module disappears for everyone')
  await page.keyboard.press('Escape')
  await them.goto('/settings/profile')
  await them.getByRole('combobox', { name: 'Give my modules to' }).fill(`heir ${n}`)
  await them.getByRole('option').first().click()
  await expect(them.getByText('Saved.')).toBeVisible()
  await row.getByRole('button', { name: 'Deactivate' }).click()
  await expect(page.getByRole('dialog')).toContainText('1 module goes to the person they chose')
  await expect(page.getByRole('dialog')).not.toContainText('Heir')
  await expect(page.getByRole('button', { name: 'Ownership' })).toHaveCount(0)
})

const cells = (o: any) => {
  const line = (k: string) => Object.entries<any>(o).filter(([x]) => x.startsWith(`${k}:`)).sort((a, b) => (a[1][0] < b[1][0] ? -1 : 1)).map(([x]) => x.slice(2))
  return line('r').map((r) => line('c').map((c) => o[`x:${r}:${c}`] ?? ''))
}
const find = async (page: Page, id: string, type: string) => (await objects(page, id)).find((o) => o.type === type) as any

test('a table is filled in, grows, feeds a chart, and the chart outlives it', async ({ page }) => {
  await signIn(page)
  const id = await newModule(page, 'Numbers')
  await page.keyboard.press('x')
  await page.getByRole('button', { name: '2 columns, 2 rows' }).click()
  const text = page.getByRole('textbox', { name: 'Text' })
  await expect(text).toBeFocused()
  for (const t of ['Month', 'Sold', 'Jan', '12']) { await page.keyboard.type(t); await page.keyboard.press('Tab') }
  await page.keyboard.type('Feb') // Tab in the last cell made a new row
  await page.keyboard.press('Escape')
  await expect.poll(async () => cells(await find(page, id, 'table'))).toEqual([['Month', 'Sold'], ['Jan', '12'], ['Feb', '']])

  await page.getByRole('button', { name: 'Add a column' }).click()
  await page.getByRole('button', { name: 'Column 3' }).click()
  await page.getByRole('menuitem', { name: 'Bold', exact: true }).click()
  await page.getByRole('button', { name: 'Row 2' }).click()
  await page.getByRole('menuitem', { name: 'Delete row' }).click()
  await expect.poll(async () => cells(await find(page, id, 'table'))).toEqual([['Month', 'Sold', ''], ['Feb', '', '']])
  await page.keyboard.press('Control+z')
  await expect.poll(async () => cells(await find(page, id, 'table'))).toEqual([['Month', 'Sold', ''], ['Jan', '12', ''], ['Feb', '', '']])
  const bold = (o: any) => Object.entries<any>(o).filter(([k, v]) => k.startsWith('c:') && v[2]).length
  expect(bold(await find(page, id, 'table'))).toBe(1)

  await page.getByRole('button', { name: 'Put in a frame' }).click()
  await expect.poll(async () => (await find(page, id, 'table')).framed).toBe(true)
  await page.getByRole('button', { name: 'Make a chart of this' }).click()
  await expect(page.getByRole('combobox', { name: 'Numbers from' })).not.toHaveValue(/own numbers|^$/)
  await page.getByRole('group', { name: 'Kind of chart' }).getByRole('button', { name: 'Line' }).click()
  await expect.poll(async () => { const c = await find(page, id, 'chart'); return [c.chart, c.source, cells(c)] }).toEqual(['line', (await find(page, id, 'table')).id, []])

  await page.getByRole('button', { name: 'Go to table' }).click()
  await page.keyboard.press('Delete')
  await expect.poll(async () => { const c = await find(page, id, 'chart'); return [c.source ?? null, cells(c)] }).toEqual([null, [['Month', 'Sold', ''], ['Jan', '12', ''], ['Feb', '', '']]])
  await page.keyboard.press('Control+z')
  await expect.poll(async () => { const c = await find(page, id, 'chart'); return [!!c.source, cells(c)] }).toEqual([true, []])
})

test('a checklist takes items, ticks and pasted lines', async ({ page }) => {
  await signIn(page)
  const id = await newModule(page, 'To do')
  await page.keyboard.press('x')
  await page.getByRole('button', { name: 'Checklist', exact: true }).click()
  await expect(page.getByRole('textbox', { name: 'Text' })).toBeFocused()
  for (const t of ['Buy paint', 'Sand the door']) { await page.keyboard.type(t); await page.keyboard.press('Enter') }
  await page.keyboard.press('Escape')
  const items = async () => { const o = await find(page, id, 'list'); return cells(o).flat() }
  await expect.poll(items).toEqual(['Buy paint', 'Sand the door'])
  await page.getByRole('button', { name: 'Item 1' }).click()
  await page.getByRole('menuitem', { name: 'Done' }).click()
  await expect.poll(async () => Object.entries<any>(await find(page, id, 'list')).filter(([k, v]) => k.startsWith('r:') && v[2]).length).toBe(1)
  await page.getByRole('button', { name: 'Item 1' }).click()
  await page.getByRole('menuitem', { name: 'Move down' }).click()
  await expect.poll(items).toEqual(['Sand the door', 'Buy paint'])
})

test('snapping is switched off with the magnet and stays off', async ({ page }) => {
  await signIn(page)
  await page.getByRole('button', { name: 'Snapping is on' }).click()
  await expect(page.getByRole('button', { name: 'Snapping is off' })).toBeVisible()
  await page.waitForTimeout(300)
  await page.reload()
  await expect(page.getByRole('button', { name: 'Snapping is off' })).toBeVisible()
  await page.keyboard.press('s')
  await expect(page.getByRole('button', { name: 'Snapping is on' })).toBeVisible()
})

test('a task: made on the canvas, given a date, split into steps, dragged to a day, kept in the record', async ({ page }) => {
  await signIn(page)
  const id = await newModule(page, 'Planning')
  await page.keyboard.press('n')
  await page.mouse.click(700, 260)
  await page.getByRole('textbox', { name: 'Text' }).fill('Write the text')
  await page.keyboard.press('Escape')
  await expect.poll(async () => (await objects(page, id)).length).toBe(1)
  await page.keyboard.press('Shift+T')
  const card = page.getByRole('group', { name: 'Write the text' })
  await expect(card).toBeVisible()
  await card.getByRole('button', { name: 'Tomorrow' }).click()
  for (const step of ['Outline', 'Draft']) {
    await card.getByLabel('Add a step').fill(step)
    await card.getByLabel('Add a step').press('Enter')
  }
  await expect(card.getByText('0 of 2')).toBeVisible()
  await expect(page.getByRole('button', { name: 'Plan: Write the text' })).toContainText('0 of 2')
  await card.getByRole('button', { name: 'Close' }).click()

  // The plan sits beside the canvas. A row dropped on a day takes that date.
  await page.keyboard.press('q')
  const panel = page.locator('.side.plan')
  await panel.getByRole('button', { name: 'This module' }).click()
  const row = panel.locator('.task').filter({ hasText: 'Write the text' })
  await expect(row).toContainText('Tomorrow')
  await panel.getByRole('button', { name: 'Later' }).click()
  const day = panel.locator('[data-day]').nth(3)
  const [from, to] = [(await row.locator('.what').boundingBox())!, (await day.boundingBox())!]
  await drag(page, from.x + 40, from.y + 12, to.x + to.width / 2, to.y + to.height / 2)
  const want = await day.getAttribute('data-day')
  const task = () => page.evaluate(async (id) => (await (await fetch('/api/tasks')).json()).find((t: any) => t.module === id && !t.parent), id)
  await expect.poll(async () => (await task()).due).toBe(want)

  // Finished from the list, and it is all in the record.
  await row.locator('.ringing').click()
  await expect.poll(async () => (await task()).state).toBe('doing')
  await page.keyboard.press('Escape')
  await page.keyboard.press('Shift+Q')
  const full = page.getByRole('dialog', { name: 'Rift Sprints' })
  // Looking closer and wider stays where one is, in the plan and in the record alike.
  for (const view of ['Tasks', 'Record']) {
    await full.getByRole('button', { name: view, exact: true }).click()
    await full.getByRole('button', { name: 'Month', exact: true }).click()
    const month = await full.locator('.period').innerText()
    if (view === 'Tasks') await expect(full.locator(`[data-day="${want}"] .entry`).filter({ hasText: 'Write the text' }).first()).toBeVisible()
    for (const span of ['Week', 'Month', 'Day', 'Year', 'Decade', 'Week', 'Month']) await full.getByRole('button', { name: span, exact: true }).click()
    expect(await full.locator('.period').innerText()).toBe(month)
  }
  await expect(full.locator('.record')).toContainText('made it a task')
  await expect(full.locator('.record')).toContainText('moved it from')
  await page.keyboard.press('Escape')
  await expect(full).toBeHidden()
})

test('the middle button moves the canvas without pasting, Ctrl+V still pastes', async ({ page }) => {
  await signIn(page)
  const id = await newModule(page, 'Middle')
  const paste = () => page.evaluate(() => {
    const clipboardData = new DataTransfer()
    clipboardData.setData('text/plain', 'copied words')
    document.dispatchEvent(new ClipboardEvent('paste', { clipboardData, bubbles: true, cancelable: true }))
  })
  await page.mouse.move(600, 400)
  await page.mouse.down({ button: 'middle' })
  await page.mouse.move(680, 440, { steps: 4 })
  await page.mouse.up({ button: 'middle' })
  await paste()
  await page.waitForTimeout(400)
  expect(await objects(page, id)).toEqual([])
  await paste()
  await expect.poll(async () => (await objects(page, id)).map((o) => o.text)).toEqual(['copied words'])
})

test('a lesson is tried on a practice module, ticks itself off, and leaves nothing behind', async ({ page }) => {
  await signIn(page)
  await expect(page.locator('.coach')).toHaveCount(0)
  const mine = () => page.evaluate(async () => ((await (await fetch('/api/tree')).json()) as { title: string; off: boolean }[]).filter((m) => m.title.startsWith('Practice')))
  const before = (await mine()).length
  await page.goto('/settings/learn')
  await page.getByRole('button', { name: 'Try: Connect things' }).click()
  await expect(here(page)).toHaveValue('Practice: Connect things')
  const coach = page.getByRole('region', { name: 'Lesson' }).or(page.locator('.coach')).first()
  await expect(coach).toContainText('drag from “Idea” to “Draft”')
  expect((await mine()).length).toBe(before + 1)
  expect((await mine()).every((m) => m.off)).toBe(true)
  await page.waitForTimeout(900) // until the view has settled
  const { width, height } = page.viewportSize()!
  // The drawing is 560 by 310 and sits in the middle.
  const at = (x: number, y: number) => ({ x: width / 2 - 280 + x, y: height / 2 - 155 + y })
  const [idea, draft] = [at(90, 45), at(470, 45)]
  const two = async () => {
    await page.keyboard.press('a')
    await drag(page, idea.x, idea.y, draft.x, draft.y)
    await expect(coach).toContainText('The arrow comes along')
    await page.keyboard.press('v')
    await drag(page, draft.x, draft.y + 15, draft.x, draft.y - 85)
    await expect(coach).toContainText('drag its middle to bend it')
  }
  await two()

  // It is still there when coming back, and can be started over.
  await page.goto('/settings/learn')
  await expect(page.getByRole('button', { name: 'Continue: Connect things' })).toBeVisible()
  await page.getByRole('button', { name: 'Start “Connect things” over' }).click()
  await expect(coach).toContainText('drag from “Idea” to “Draft”')
  await expect.poll(async () => (await mine()).length).toBe(before + 1)
  await page.waitForTimeout(900)
  await two()
  await page.keyboard.press('Escape')
  const middle = at(280, -5)
  await page.waitForTimeout(500) // until the arrow has caught up
  await page.mouse.click(middle.x, middle.y)
  await page.waitForTimeout(500) // or it is a double-click
  await drag(page, middle.x, middle.y, middle.x, middle.y - 60)
  await expect(coach).toContainText('That’s it.')
  await coach.getByRole('button', { name: 'Delete practice and go on' }).click()
  await expect(page.getByRole('button', { name: 'Try: Connect things' })).toBeVisible()
  expect((await mine()).length).toBe(before)
})

test('templates arrive with nested modules, links between them and a plan', async ({ page }) => {
  await signIn(page)
  const id = await newModule(page, 'Desk')
  await page.keyboard.press('x')
  await page.getByRole('button', { name: 'Project', exact: true }).click()
  type M = { id: string; title: string; parentId: string | null }
  const kids = (parent: string) => page.evaluate(async (parent) => ((await (await fetch('/api/tree')).json()) as { id: string; title: string; parentId: string | null }[]).filter((m) => m.parentId === parent), parent) as Promise<M[]>
  await expect.poll(async () => (await kids(id)).map((m) => m.title)).toEqual(['Project'])
  const root = (await kids(id))[0]
  const parts = (await kids(root.id))
  expect(parts.map((m) => m.title).sort()).toEqual(['Find out', 'Make it', 'Send it out'])
  const tasks = () => page.evaluate(async () => (await (await fetch('/api/tasks')).json()) as any[])
  const last = parts.find((m) => m.title === 'Send it out')!.id
  await expect.poll(async () => (await tasks()).find((t) => t.module === last && !t.object)?.waits.length).toBe(1)
  await expect.poll(async () => (await objects(page, id)).filter((o) => o.type === 'module').length).toBe(1)

  // From Settings, one opens right away. Its links lead to its own pages.
  await page.goto('/settings/learn')
  await page.getByRole('button', { name: 'Add: Handbook' }).click()
  await expect(here(page)).toHaveValue('Handbook')
  const book = page.url().split('/').pop()!
  const pages = await kids(book)
  const how = pages.find((m) => m.title === 'How we work')!.id
  const first = pages.find((m) => m.title === 'Your first week')!.id
  expect((await objects(page, first)).map((o: any) => o.href).filter(Boolean)).toContain(`/m/${how}`)

  // Meetings carries a checklist whose items are steps.
  await page.goto('/settings/learn')
  await page.getByRole('button', { name: 'Add: Meetings' }).click()
  await expect(here(page)).toHaveValue('Meetings')
})

test('the golden template has everything in it, and nothing in it is broken', async ({ page }) => {
  test.setTimeout(60_000)
  await signIn(page)
  await page.goto('/settings/learn')
  await page.getByRole('button', { name: 'Add: Golden template' }).click()
  await expect(here(page)).toHaveValue('Golden template')
  const root = page.url().split('/').pop()!
  const { file, tree, tasks, plans, talk } = await page.evaluate(async (root) => {
    const get = async (path: string) => (await fetch(`/api${path}`)).json()
    const [file, tree, tasks, plans, talk] = await Promise.all([get(`/modules/${root}/export`), get('/tree'), get('/tasks'), get('/plans'), get(`/comments?module=${root}`)])
    return { file, tree, tasks, plans, talk }
  }, root) as any
  type M = { id: string; title: string; objects: any[]; modules: M[]; groups: any[] }
  const all: M[] = []
  const go = (m: M) => { all.push(m); m.modules.forEach(go) }
  go(file.root)
  const parent = new Map(tree.map((m: any) => [m.id, m.parentId]))
  const deep = (id: string): number => (parent.get(id) ? 1 + deep(parent.get(id) as string) : 1)
  expect(deep(all.find((m) => m.title === 'Signs')!.id)).toBe(4)
  expect(tree.find((m: any) => m.parentId === root && m.private)?.title).toBe('Only for you')
  expect([...new Set(all.flatMap((m) => m.objects.map((o) => o.type)))].sort()).toEqual(['chart', 'diamond', 'doc', 'draw', 'ellipse', 'image', 'link', 'list', 'module', 'note', 'rect', 'table', 'text'])
  expect(all.flatMap((m) => m.objects).filter((o) => o.film)).toHaveLength(1)
  expect(all.some((m) => m.groups.length)).toBe(true)

  // Every id is used once, connectors and charts have what they hold on to, and links lead to something in the copy.
  for (const m of all) {
    const ids = m.objects.map((o) => o.id)
    expect(new Set(ids).size, m.title).toBe(ids.length)
    for (const o of m.objects) for (const x of [o.from?.id, o.to?.id, o.source]) if (x) expect(ids, `${m.title}: ${o.id}`).toContain(x)
  }
  const links = [...JSON.stringify(all).matchAll(/"href":"\/m\/([\w-]+)(?:\/o\/([\w:-]+))?"/g)]
  expect(links.length).toBeGreaterThan(10)
  for (const [href, module, object] of links) {
    const m = all.find((x) => x.id === module)
    expect(m, href).toBeTruthy()
    if (object) expect(m!.objects.map((o) => o.id), href).toContain(object)
  }

  // Two plans, one of them running. Most tasks are free to take, so nobody's queue fills up with examples.
  const mine = plans.filter((p: any) => p.module === root)
  expect(mine.map((p: any) => [p.name, p.sprints.length])).toEqual([['First version', 1], ['Launch week', 0]])
  const here_ = tasks.filter((t: any) => all.some((m) => m.id === t.module) && !t.parent)
  expect(here_).toHaveLength(10)
  expect(here_.filter((t: any) => t.who)).toHaveLength(3)
  expect(new Set(here_.map((t: any) => t.state))).toEqual(new Set(['todo', 'doing', 'done']))
  expect(talk).toHaveLength(1)

  // A chart from another module shows in the first doc.
  await page.goto(`/m/${root}/o/start`)
  await expect(page.locator('.element canvas[aria-label="Planned and spent"]')).toHaveCount(1)
  // What is due later looks like any other task in the queue.
  await page.keyboard.press('Escape')
  await page.keyboard.press('q')
  const [soon, later] = [page.locator('.task', { hasText: 'The map flickers' }).first(), page.locator('.task', { hasText: 'A map that works' }).first()]
  await expect(later).toBeVisible()
  expect((await later.boundingBox())!.width).toBeCloseTo((await soon.boundingBox())!.width, 0)
})

test('the golden template goes without its video where videos are switched off', async ({ page }) => {
  await signIn(page)
  const n = Date.now()
  const made = await call(page, 'POST', '/admin/users', { name: `Quiet ${n}`, email: `quiet${n}@test.dev` })
  await call(page, 'PUT', `/admin/usage/${made.id}`, { video: 0 })
  await page.context().clearCookies()
  await firstTime(page, `quiet${n}@test.dev`, made.password)
  // It is offered on an empty home, and only there.
  await page.getByRole('button', { name: 'Start with an example project' }).click()
  await expect.poll(async () => (await call(page, 'GET', '/plans')).length).toBe(2)
  await expect(page.getByRole('button', { name: 'Start with an example project' })).toHaveCount(0)
  const launch = (await call(page, 'GET', '/tree')).find((m: any) => m.title === 'Launch').id
  const film = (await objects(page, launch) as any[]).find((o) => o.id === 'film')
  expect([film.type, film.film ?? null]).toEqual(['image', null])
  problems.splice(0) // the browser logs the refused try
})

test('an admin sets limits, for everyone and for one person, and the log settings stick', async ({ page }) => {
  await signIn(page)
  const n = Date.now()
  await call(page, 'POST', '/admin/users', { name: `Limited ${n}`, email: `limited${n}@test.dev` })
  await page.goto('/settings/limits')
  await expect(page.getByRole('button', { name: 'Accounts' })).toHaveCount(0)
  const all = page.locator('.card', { hasText: 'For each person' })
  await all.getByRole('combobox', { name: 'Space', exact: true }).selectOption('set')
  await all.getByRole('spinbutton', { name: 'Space, in GB' }).fill('5')
  await all.getByRole('button', { name: 'Save' }).click()
  await page.getByLabel('Find someone').fill(`Limited ${n}`)
  const row = page.locator('.person', { hasText: `Limited ${n}` })
  await expect(row).toContainText('of 5 GB')
  await row.getByRole('button', { name: 'Change' }).click()
  const own = page.getByRole('dialog')
  await own.getByRole('combobox', { name: 'Space', exact: true }).selectOption('set')
  await own.getByRole('spinbutton', { name: 'Space, in GB' }).fill('0.5')
  await own.getByRole('button', { name: 'Save' }).click()
  await expect(row).toContainText('of 500 MB')
  await expect(row).toContainText('Own limits')
  await page.goto('/settings/profile')
  await expect(page.getByText(/of 5 GB in/)).toBeVisible()
  await call(page, 'PUT', '/admin/limits', { storage: null })
  await page.goto('/settings/stats')
  await page.getByRole('button', { name: 'Accounts and sign-in trouble only' }).click()
  await page.reload()
  await expect(page.getByRole('button', { name: 'Accounts and sign-in trouble only' })).toHaveAttribute('aria-pressed', 'true')
  await call(page, 'PUT', '/admin/controls', { log: 'all' })
})

test('the sign-in page: numbers can be changed, items ticked, and it goes on for ever', async ({ page }) => {
  watch(page)
  await page.setViewportSize({ width: 1280, height: 800 })
  await page.goto('/')
  const down = page.getByRole('button', { name: 'Go down the rabbit hole' })
  const at = page.getByLabel('Rabbit hole')
  // The figure can be posed, and drawing still works around it.
  await drag(page, 993, 600, 1100, 640)
  await drag(page, 700, 60, 760, 100)
  await down.press('Enter')
  await expect(at).toContainText('1 level down')
  await page.mouse.move(230, 330)
  await expect(page.locator('.reading')).toContainText('Tea')
  // The table is a real one.
  await expect.poll(async () => { await page.mouse.click(150, 515); return page.locator('.board textarea').count() }).toBe(1)
  await page.keyboard.press('Escape')
  for (let n = 2; n <= 7; n++) {
    await down.press('Enter')
    await expect(at).toContainText(`${n} levels down`)
  }
  await page.getByRole('button', { name: 'Back up' }).click()
  await expect(at).toContainText('6 levels down')
})

test('two plans on one drawing, a sprint that runs twice, and linking by clicking through the levels', async ({ page }) => {
  await signIn(page)
  const shot = async (name: string) => { if (process.env.SHOTS) { await page.waitForTimeout(500); await page.screenshot({ path: `${process.env.SHOTS}/${name}.png` }) } }
  const id = await page.evaluate(async () => {
    const note = (id: string, x: number, text: string) => ({ id, z: `a${x / 260}`, type: 'note', x, y: 0, w: 190, h: 110, text, fill: 'yellow', fillStyle: 'solid', stroke: 'none' })
    const inner = { id: 'in', title: 'Workshop', color: 'green', background: 'paper', objects: [note('i1', 0, 'Build the stand')], groups: [], modules: [] }
    const root = { id: 'm', title: 'Fair', color: 'blue', background: 'paper', groups: [], modules: [inner],
      objects: [note('n1', 0, 'Book the room'), note('n2', 260, 'Print the flyers'), { id: 'p:in', z: 'a2', type: 'module', module: 'in', x: 520, y: -20, w: 260, h: 170 }] }
    const r = await fetch('/api/import', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ type: 'rift', version: 1, root, assets: {} }) })
    return (await r.json()).id as string
  })
  await page.goto(`/m/${id}`)
  await expect(here(page)).toHaveValue('Fair')
  await page.waitForTimeout(900)
  const { width, height } = page.viewportSize()!
  const at = (x: number, y: number) => [width / 2 - 390 + x, height / 2 - 65 + y] as const
  const api = (path: string) => page.evaluate(async (p) => (await fetch(`/api${p}`)).json(), path)
  const live = async () => ((await api(`/tasks?module=${id}`)) as any[])

  // A plan, and what is made while it is in view goes into it.
  await page.keyboard.press('q')
  const panel = page.locator('.side.plan')
  await panel.getByRole('button', { name: 'This module' }).click()
  const plan = async (name: string) => {
    await panel.getByRole('button', { name: 'New plan' }).click()
    await page.getByLabel('Name').fill(name)
    await page.getByRole('button', { name: 'Make it', exact: true }).click()
    await expect(page.getByRole('region', { name: 'Plan in view' }).or(page.locator('.strip.focus')).first()).toContainText(name)
  }
  await plan('Spring fair')
  const card = page.locator('.talk .taskcard')
  const make = async (x: number) => { await page.mouse.click(...at(x, 80)); await page.keyboard.press('Shift+T'); await expect(card).toBeVisible(); await card.getByRole('button', { name: 'Close' }).click() }
  await make(350)
  await plan('Autumn fair')
  await expect(page.locator('.mark')).toHaveCount(0)
  await make(350)
  expect((await live()).length).toBe(2)
  await panel.getByLabel('Plan', { exact: true }).click()
  await page.locator('.choices [role=option]').filter({ hasText: 'All plans' }).click()
  await expect(page.getByRole('button', { name: 'Plan: Print the flyers' })).toHaveCount(2)
  await shot('plan-all')
  await panel.getByLabel('Plan', { exact: true }).click()
  await page.locator('.choices [role=option]').filter({ hasText: 'Spring fair' }).click()

  // Link mode: a click on something that isn't a task yet, then one a level further down.
  await page.getByRole('button', { name: 'Plan: Print the flyers' }).click()
  await shot('plan-card')
  await card.getByRole('button', { name: 'Pick tasks to link' }).click()
  const bar = page.getByRole('region', { name: 'Linking tasks' })
  await expect(bar).toContainText('Linking to “Print the flyers”')
  await page.mouse.click(...at(170, 80))
  await page.getByRole('button', { name: 'Make it one and link it' }).click()
  await expect(bar).toContainText('1 linked')
  await shot('link-1')
  await page.mouse.click(...at(650, 90))
  await expect(here(page)).toHaveValue('Workshop')
  await page.waitForTimeout(900)
  await page.mouse.click(width / 2, height / 2)
  await page.getByRole('button', { name: 'Make it one and link it' }).last().click()
  await expect(bar).toContainText('2 linked')
  await shot('link-2')
  // Clicking one again takes it off, and once more puts it back.
  const stand = page.getByRole('button', { name: 'Plan: Build the stand' })
  await stand.click()
  await expect(bar).toContainText('1 linked')
  await stand.click()
  await expect(bar).toContainText('2 linked')
  await page.keyboard.press('Escape')
  await expect(bar).toBeHidden()
  await expect(here(page)).toHaveValue('Fair')
  await expect(card.getByText('Build the stand')).toBeVisible()
  await card.getByRole('button', { name: 'Close' }).click()

  // Carried out once, and once more. The first time stays as it was.
  await panel.getByRole('button', { name: 'Start a sprint' }).click()
  await shot('sprint-start')
  await page.getByRole('button', { name: 'Start', exact: true }).click()
  await expect(panel.locator('.going')).toContainText('13 days left')
  await expect(panel.locator('.going')).toContainText('0 of 3 done')
  const ring = panel.locator('.task').filter({ hasText: 'Print the flyers' }).locator('.ringing')
  await ring.click()
  await expect(ring).toHaveAttribute('aria-label', /In progress/)
  await ring.click()
  await expect(panel.locator('.going')).toContainText('1 of 3 done')
  await shot('sprint-on')
  await panel.getByRole('button', { name: 'Finish', exact: true }).click()
  await page.getByRole('button', { name: 'Put the rest back' }).click()
  await panel.getByRole('button', { name: 'Start a sprint' }).click()
  await page.getByLabel('Start with').click()
  await page.locator('.choices [role=option]').filter({ hasText: 'Everything from Sprint 1' }).click()
  await page.getByRole('button', { name: 'Start', exact: true }).click()
  await expect(panel.locator('.going')).toContainText('Sprint 2')
  await expect(panel.locator('.going')).toContainText('0 of 3 done')

  await panel.getByRole('button', { name: 'Open large' }).click()
  const full = page.getByRole('dialog', { name: 'Rift Sprints' })
  await full.getByRole('button', { name: 'Plans', exact: true }).click()
  await expect(full.locator('.plan-card')).toHaveCount(2)
  await shot('plans-tab')
  await full.getByRole('button', { name: 'Record of Sprint 1' }).click()
  await expect(full.locator('.was .good')).toContainText('Print the flyers')
  await expect(full.locator('.was .late')).toHaveCount(2)
  await shot('sprint-record')
  await full.getByRole('button', { name: 'Tasks', exact: true }).click()
  await shot('tasks-tab')
  await page.setViewportSize({ width: 390, height: 844 })
  await full.getByRole('button', { name: 'Plans', exact: true }).click()
  await shot('m-plans')
  await page.keyboard.press('Escape')
  await shot('m-canvas')
})

const inDoc = (page: Page) => page.getByRole('textbox', { name: 'Text of the doc' })
const bodyOf = (page: Page, id: string) => page.evaluate(async (id) => JSON.stringify((await (await fetch(`/api/modules/${id}/export`)).json()).root.objects.find((o: { type: string }) => o.type === 'doc')?.body), id)

test('a Riftdoc: written richly, with a table, columns and links dragged from the canvas, and as Markdown', async ({ page }) => {
  await signIn(page)
  const id = await newModule(page, 'Papers')
  await page.keyboard.press('n')
  await page.mouse.click(420, 350)
  await page.getByRole('textbox', { name: 'Text' }).fill('Buy soil')
  await page.keyboard.press('Escape')
  await page.keyboard.press('Escape')
  await page.keyboard.press('w')
  await expect(page.getByLabel('Title', { exact: true })).toBeFocused()
  await page.keyboard.type('Garden plan')
  await page.keyboard.press('Enter')
  await page.keyboard.type('## Why')
  await page.keyboard.press('Enter')
  await page.keyboard.type('Because it is **green** and we need ')
  await expect(inDoc(page).locator('h2')).toHaveText('Why')
  await expect(inDoc(page).locator('strong')).toHaveText('green')

  // Dropped on the text, a note becomes a link to it, and stays where it was.
  await page.waitForTimeout(600)
  const spot = (await page.evaluate(() => { const s = (document.querySelector('.space') as HTMLElement).clientWidth; return s }))!
  expect(spot).toBeLessThan(700)
  const line = (await inDoc(page).locator('p').first().boundingBox())!
  await page.mouse.move(40, 330)
  await page.mouse.down()
  await page.mouse.move(200, 330, { steps: 4 })
  await page.mouse.move(line.x + line.width - 10, line.y + line.height - 8, { steps: 8 })
  await page.mouse.up()
  await expect(inDoc(page).locator('a.rift')).toHaveText('Buy soil')
  expect((await objects(page, id)).length).toBe(2)

  await page.getByRole('button', { name: 'Write at the end' }).click()
  await page.keyboard.press('Enter')
  await page.keyboard.type('/tab')
  await page.keyboard.press('Enter')
  await inDoc(page).getByRole('textbox', { name: 'Row 1, column 1' }).fill('Bed')
  await inDoc(page).getByRole('textbox', { name: 'Row 1, column 1' }).press('Enter')
  await page.keyboard.type('North')
  await page.getByRole('button', { name: 'Write at the end' }).click()
  await page.keyboard.type('/two')
  await page.keyboard.press('Enter')
  await page.keyboard.type('Left')
  await expect(inDoc(page).locator('[data-column]')).toHaveCount(2)
  await expect.poll(async () => (await objects(page, id)).some((o) => o.type === 'table' && JSON.stringify(o).includes('North'))).toBe(true)

  // As Markdown, everything is still there, and what is written becomes the real thing.
  await page.getByRole('button', { name: 'Markdown', exact: true }).click()
  const source = page.getByLabel('Markdown of the doc')
  await expect(source).toHaveValue(/## Why[\s\S]*\*\*green\*\*[\s\S]*\[Buy soil\]\(\/m\/[\s\S]*"rift"\)[\s\S]*<!-- columns 50 50 -->/)
  await source.press('Control+End')
  await page.keyboard.type('\n- [x] Dig\n- [ ] Water\n\nThe end.')
  await page.getByRole('button', { name: 'Write', exact: true }).click()
  await expect(inDoc(page).getByRole('checkbox')).toHaveCount(2)
  await expect(inDoc(page).getByRole('checkbox', { name: 'Dig' })).toBeChecked()
  await inDoc(page).getByRole('checkbox', { name: 'Water' }).check()
  await expect(inDoc(page).locator('[data-column]')).toHaveCount(2)
  await expect(inDoc(page).locator('p', { hasText: 'The end.' })).toBeVisible()

  // Undo takes back what was written here.
  await inDoc(page).locator('p', { hasText: 'The end.' }).click()
  await page.keyboard.press('End')
  await page.keyboard.type(' Really')
  await page.waitForTimeout(700)
  await page.keyboard.press('Control+z')
  await expect(inDoc(page).locator('p', { hasText: 'Really' })).toHaveCount(0)

  // One step out at a time.
  await page.getByRole('button', { name: 'Cover the canvas' }).click()
  await page.getByRole('button', { name: 'Read', exact: true }).click()
  await expect(inDoc(page)).toHaveAttribute('contenteditable', 'false')
  await page.keyboard.press('Escape')
  await expect(page.getByRole('button', { name: 'Cover the canvas' })).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(inDoc(page)).toHaveCount(0)
  await expect.poll(() => bodyOf(page, id)).toContain('The end.')
})

test('two people write in one doc, and see each other’s carets', async ({ page, browser }) => {
  await signIn(page)
  const id = await newModule(page, 'Together')
  await page.keyboard.press('w')
  await expect(page.getByLabel('Title', { exact: true })).toBeFocused()
  await page.keyboard.type('Notes')
  await page.keyboard.press('Enter')
  await page.keyboard.type('one')
  await page.waitForTimeout(500)
  const other = await visitor(browser)
  await signIn(other)
  await other.goto(`/m/${id}`)
  await expect(here(other)).toHaveValue('Together')
  await other.keyboard.press('b')
  await other.getByRole('button', { name: /^Notes/ }).click()
  await expect(inDoc(other)).toHaveText(/one/)
  await inDoc(other).locator('p').last().click()
  await other.keyboard.press('End')
  await other.keyboard.press('Enter')
  await other.keyboard.type('two from elsewhere')
  await expect(inDoc(page)).toContainText('two from elsewhere')
  await expect(inDoc(page).locator('.caret')).toHaveCount(1)
  await page.keyboard.type(' and more')
  await expect(inDoc(other).locator('p').first()).toContainText('one and more')

  // While one sees the Markdown, the other's words come in there too.
  await page.getByRole('button', { name: 'Markdown', exact: true }).click()
  await other.keyboard.type('!')
  await expect(page.getByLabel('Markdown of the doc')).toHaveValue(/one and more\n\ntwo from elsewhere!/)
})

test('blocks are moved by their handle, and what a doc shows can go back to a link or be taken out', async ({ page }) => {
  await signIn(page)
  const id = await newModule(page, 'Handles')
  await page.keyboard.press('w')
  await expect(page.getByLabel('Title', { exact: true })).toBeFocused()
  await page.keyboard.type('Order')
  await page.keyboard.press('Enter')
  await page.keyboard.type('one')
  await page.keyboard.press('Enter')
  await page.keyboard.type('two')
  await page.keyboard.press('Enter')
  await page.keyboard.type('/tab')
  await page.keyboard.press('Enter')
  const embed = inDoc(page).locator('.embed')
  await expect(embed.locator('table')).toBeVisible()

  // The handle waits while the mouse travels to it, slowly.
  const block = inDoc(page).locator('p', { hasText: 'two' })
  const at = (await block.boundingBox())!
  await page.mouse.move(at.x + 60, at.y + 10)
  const handle = page.getByRole('button', { name: 'Move or change this' })
  const h = (await handle.boundingBox())!
  await page.mouse.move(h.x + 10, h.y + 12, { steps: 30 })
  await expect(handle).toBeVisible()
  const first = (await inDoc(page).locator('p', { hasText: 'one' }).boundingBox())!
  await page.mouse.down()
  await page.mouse.move(h.x + 30, h.y - 10, { steps: 4 })
  await page.mouse.move(first.x + 120, first.y + 1, { steps: 8 })
  await page.mouse.up()
  await expect(inDoc(page).locator('p').first()).toHaveText('two')

  // The plus opens the menu. Going elsewhere leaves no slash behind.
  const last = (await inDoc(page).locator('p', { hasText: 'one' }).boundingBox())!
  await page.mouse.move(last.x + 60, last.y + 10)
  await page.getByRole('button', { name: 'Add something below' }).click()
  await expect(page.getByRole('listbox', { name: 'Add something' })).toBeVisible()
  await page.getByLabel('Title', { exact: true }).click()
  await expect(inDoc(page)).not.toContainText('/')

  await embed.hover()
  await embed.getByRole('button', { name: 'Show as link' }).click()
  await expect(embed).toHaveCount(0)
  const link = inDoc(page).locator('a.rift')
  await expect(link).toHaveText('Table')
  // Resting on the link offers the way back.
  await link.hover()
  await page.getByRole('button', { name: 'Show it here' }).click()
  await expect(embed.locator('table')).toBeVisible()

  const table = (await objects(page, id)).find((o) => o.type === 'table') as unknown as { x: number }
  expect(table).toBeTruthy()
  await page.evaluate(() => (document.activeElement as HTMLElement).blur())
  await embed.hover()
  await embed.getByRole('button', { name: /on the canvas$/ }).click()
  await page.waitForTimeout(700)
  await page.mouse.click(320, 400)
  await page.keyboard.press('Delete')
  await expect(embed).toHaveText(/isn’t there any more/)
  await embed.getByRole('button', { name: 'Remove this' }).click()
  await expect(embed).toHaveCount(0)
  // Asking where it went has no better answer than that it is nowhere, which browsers note as an error.
  expect(problems.splice(0).every((p) => p.includes('404'))).toBe(true)
})

test('people are mentioned with @ and led to the spot, and links keep quiet about what someone can’t open', async ({ page, browser }) => {
  await signIn(page)
  const n = Date.now()
  const post = (path: string, method: string, body: object) => page.evaluate(async ([path, method, body]) => (await fetch(`/api${path}`, { method: method as string, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })).json(), [path, method, body] as const)
  const { id: friend, password } = await post('/admin/users', 'POST', { name: `Mia ${n}`, email: `mia${n}@test.dev` })
  const { id: secret } = await post('/modules', 'POST', { title: 'Hidden merger' })
  const id = await newModule(page, 'Shared notes')
  await post(`/modules/${id}/people/${friend}`, 'PUT', { rank: 2 })
  const other = await visitor(browser)
  watch(other)
  await firstTime(other, `mia${n}@test.dev`, password)
  await expect(other.getByRole('button', { name: 'Settings' })).toBeVisible()
  await other.evaluate(async (id) => { await fetch(`/api/shares/${id}/accept`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' }) }, id)

  await page.keyboard.press('w')
  await expect(page.getByLabel('Title', { exact: true })).toBeFocused()
  await page.keyboard.type('Agenda')
  await page.keyboard.press('Enter')
  await page.keyboard.type('Ask @mi')
  await page.getByRole('option', { name: `Mia ${n}` }).click()
  await page.keyboard.type('about ')
  await expect(inDoc(page).locator('.mention')).toHaveText(`@Mia ${n}`)
  await inDoc(page).evaluate((el, href) => { const d = new DataTransfer(); d.setData('text/plain', location.origin + href); el.dispatchEvent(new ClipboardEvent('paste', { clipboardData: d, bubbles: true, cancelable: true })) }, `/m/${secret}`)
  await expect(inDoc(page).locator('a.rift')).toHaveText('Hidden merger')

  await other.locator('.toast', { hasText: 'mentioned you in “Agenda”' }).getByRole('button', { name: 'Look' }).click({ timeout: 15_000 })
  await expect(inDoc(other).locator('.mention')).toHaveText(`@Mia ${n}`)
  await expect(inDoc(other).locator('a.rift')).toHaveText('Something you can’t open')
  expect(await other.evaluate(async (id) => await (await fetch(`/api/modules/${id}/export`)).text(), id)).not.toContain('Hidden merger')
  await other.getByRole('button', { name: 'Markdown', exact: true }).click()
  await expect(other.getByLabel('Markdown of the doc')).toHaveValue(/\[Something you can’t open\]\(\/m\/\w+ "rift link"\)/)
  await page.getByRole('button', { name: 'Markdown', exact: true }).click()
  await expect(page.getByLabel('Markdown of the doc')).toHaveValue(/\[Hidden merger\]/)
})

test('the docs of a module read like a book, chapter after chapter, in the order they are dragged into', async ({ page }) => {
  await signIn(page)
  const id = await newModule(page, 'Manual')
  const add = async (title: string) => {
    await page.keyboard.press('w')
    await expect(page.getByLabel('Title', { exact: true })).toBeFocused()
    await page.keyboard.type(title)
    await page.keyboard.press('Enter')
    await page.keyboard.type(`About ${title}`)
    await page.keyboard.press('Escape')
    await page.keyboard.press('Escape')
    await expect(inDoc(page)).toHaveCount(0)
  }
  await add('Second')
  await add('First')
  const kid = await page.evaluate(async (parentId) => (await (await fetch('/api/modules', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ title: 'Appendix', parentId }) })).json()).id as string, id)
  await page.goto(`/m/${kid}`)
  await expect(here(page)).toHaveValue('Appendix')
  await add('Sources')
  await page.goto(`/m/${id}`)
  await expect(here(page)).toHaveValue('Manual')
  await page.keyboard.press('b')
  const panel = page.getByRole('region', { name: 'Docs' })
  await expect(panel.getByRole('listitem')).toHaveCount(3)
  await expect(panel.getByRole('listitem').first()).toContainText('Second')
  await expect(panel.getByRole('heading', { name: 'Appendix' })).toBeVisible()
  const [a, b] = await Promise.all([0, 1].map((i) => panel.getByRole('listitem').nth(i).boundingBox()))
  await drag(page, b!.x + 60, b!.y + 14, a!.x + 60, a!.y + 3)
  await expect(panel.getByRole('listitem').first()).toContainText('First')

  await panel.getByRole('button', { name: 'Read as a book' }).click()
  const title = page.getByRole('complementary').getByRole('heading', { level: 1 })
  await expect(title).toHaveText('First')
  await page.getByRole('button', { name: /^Next Second/ }).click()
  await expect(title).toHaveText('Second')
  await page.keyboard.press('ArrowRight')
  await expect(title).toHaveText('Sources')
  await expect(page.getByRole('button', { name: 'Next doc' })).toBeDisabled()
  await page.keyboard.press('ArrowLeft')
  await expect(title).toHaveText('Second')
})

test('the lessons about docs can be followed to the end', async ({ page }) => {
  test.setTimeout(60_000)
  await signIn(page)
  const begin = async (title: string) => {
    await page.goto('/settings/learn')
    await page.getByRole('button', { name: `Try: ${title}` }).click()
    await expect(page.locator('.coach')).toBeVisible()
    await page.waitForTimeout(600)
  }
  const done = (n: number, of: number) => expect(page.getByRole('img', { name: `${n} of ${of} done` })).toBeVisible()
  await begin('Riftdoc: write a page')
  await page.mouse.dblclick(720, 400)
  await done(1, 7)
  await page.getByRole('button', { name: 'Write at the end' }).click()
  await page.keyboard.press('Enter')
  await page.keyboard.type('/table')
  await page.keyboard.press('Enter')
  await done(2, 7)
  const end = async () => (await inDoc(page).locator('p').last().boundingBox())!
  const carry = async (y: number, shift = false) => {
    const to = await end()
    await page.mouse.move(30, y)
    await page.mouse.down()
    await page.mouse.move(150, y, { steps: 4 })
    await page.mouse.move(to.x + 20, to.y + 10, { steps: 8 })
    if (shift) await page.keyboard.down('Shift')
    await page.mouse.up()
    if (shift) await page.keyboard.up('Shift')
  }
  await carry(270)
  await done(3, 7)
  await carry(460, true)
  await done(4, 7)
  await page.getByRole('button', { name: 'Write at the end' }).click()
  await page.keyboard.press('Enter')
  await page.keyboard.type('/two')
  await page.keyboard.press('Enter')
  await page.keyboard.type('One side')
  await inDoc(page).locator('[data-column]').last().click()
  await page.keyboard.type('The other')
  await done(5, 7)
  await page.getByRole('button', { name: 'Markdown', exact: true }).click()
  await page.waitForTimeout(1200)
  await page.getByRole('button', { name: 'Read', exact: true }).click()
  await done(6, 7)
  await page.getByRole('complementary').getByRole('button', { name: 'Close', exact: true }).click()
  await page.waitForTimeout(700)
  await page.mouse.dblclick(702, 400)
  await expect(page.getByRole('complementary').getByLabel('Title', { exact: true })).toHaveValue('Who can open what')
  await inDoc(page).locator('a.rift').click()
  await expect(page.getByRole('dialog', { name: 'You can’t open this' })).toBeVisible()
  await done(7, 7)
  await page.getByRole('button', { name: 'Ask for access' }).click()
  await expect(page.locator('.toast', { hasText: 'In a real module' })).toBeVisible()
  await page.getByRole('button', { name: 'Delete practice and go on' }).click()
  await expect(page.getByRole('heading', { name: 'Learn', exact: true })).toBeVisible()

  await begin('Docs: read it like a book')
  await page.keyboard.press('b')
  await done(1, 5)
  const panel = page.getByRole('region', { name: 'Docs' })
  await expect(panel.getByRole('listitem')).toHaveCount(4)
  const [a, b] = await Promise.all([0, 1].map((i) => panel.getByRole('listitem').nth(i).boundingBox()))
  await drag(page, b!.x + 60, b!.y + 14, a!.x + 60, a!.y + 3)
  await done(2, 5)
  await panel.getByRole('button', { name: 'Read as a book' }).click()
  await done(3, 5)
  await expect(page.getByRole('complementary')).toBeFocused()
  for (const t of ['Who waters when', 'North bed', 'South bed']) {
    await page.keyboard.press('ArrowRight')
    await expect(page.getByRole('complementary').getByRole('heading', { level: 1 })).toHaveText(t)
  }
  await done(4, 5)
  await page.keyboard.press('Escape')
  await page.keyboard.press('Escape')
  await done(5, 5)
  await page.getByRole('button', { name: 'Delete practice and go on' }).click()
  await expect(page.getByRole('heading', { name: 'Learn', exact: true })).toBeVisible()
})

test('the lessons about pictures and videos can be followed to the end', async ({ page }) => {
  test.setTimeout(60_000)
  await signIn(page)
  const begin = async (title: string) => {
    await page.goto('/settings/learn')
    await page.getByRole('button', { name: `Try: ${title}` }).click()
    await expect(page.locator('.coach')).toBeVisible()
    await page.waitForTimeout(700)
  }
  const done = (n: number, of: number) => expect(page.getByRole('img', { name: `${n} of ${of} done` })).toBeVisible()
  const pick = async (files: string, how: () => Promise<unknown>) => { const [c] = await Promise.all([page.waitForEvent('filechooser'), how()]); await c.setFiles(files) }
  page.on('filechooser', () => {})

  await begin('Pictures up close')
  const middle = { x: 720, y: 450 }
  await page.mouse.dblclick(middle.x, middle.y)
  const viewer = page.locator('.viewer')
  await expect(viewer.getByText('1440 × 900')).toBeVisible()
  await done(1, 4)
  await page.keyboard.press('1')
  await expect(viewer.getByText('100%')).toBeVisible()
  await page.keyboard.press('c')
  const corner = (await viewer.locator('.cutout b').first().boundingBox())!
  const all = (await viewer.locator('.cutout').boundingBox())!
  await drag(page, corner.x + 17, corner.y + 17, corner.x + 17 + all.width / 2, corner.y + 17)
  await expect(viewer.getByText('720 × 900')).toBeVisible()
  await viewer.getByRole('button', { name: 'Apply' }).click()
  await done(2, 4)
  const box = page.locator('.sheet-in')
  await expect(viewer.getByText('720 × 900')).toBeVisible()
  expect(await box.evaluate((e) => Math.round((e.clientWidth / e.clientHeight) * 10) / 10)).toBe(0.8)
  await viewer.getByRole('button', { name: 'Uncrop' }).click()
  await done(3, 4)
  await page.keyboard.press('Escape')
  await expect(viewer).toHaveCount(0)
  await page.keyboard.press('i')
  await pick('client/src/learn/media/film.webp', () => page.mouse.click(260, 640))
  await done(4, 4)
  await page.getByRole('button', { name: 'Delete practice and go on' }).click()

  await begin('Videos')
  const video = page.locator('.onsite video').first()
  await page.mouse.click(500, 400)
  await done(1, 5)
  await expect.poll(() => video.evaluate((v: HTMLVideoElement) => v.currentTime)).toBeGreaterThan(0.2)
  const bar = (await page.getByRole('slider', { name: 'Position' }).boundingBox())!
  await page.mouse.move(bar.x + bar.width * 0.3, bar.y + 10)
  await expect(page.locator('.peek')).toContainText('0:0')
  await page.mouse.down()
  await page.mouse.move(bar.x + bar.width * 0.68, bar.y + 10, { steps: 12 })
  await done(2, 5)
  await page.mouse.up()
  await page.keyboard.press('k')
  await page.keyboard.press('>')
  await done(3, 5)
  await expect(page.getByRole('button', { name: 'Speed, now 1.25×' })).toBeVisible()
  await page.locator('.onsite').getByRole('button', { name: 'Watch it large' }).click()
  await done(4, 5)
  // It goes on from where it was, as fast as before.
  const large = viewer.locator('video').first()
  await expect.poll(() => large.evaluate((v: HTMLVideoElement) => v.playbackRate === 1.25 && v.currentTime > 5), { timeout: 3000 }).toBe(true)
  await page.keyboard.press('Escape')
  await page.locator('.onsite').getByRole('button', { name: 'Stop' }).click()
  await done(5, 5)
  await page.getByRole('button', { name: 'Delete practice and go on' }).click()
  await expect(page.getByRole('heading', { name: 'Learn', exact: true })).toBeVisible()
})

test('pictures and videos go into docs, within the limits an admin sets', async ({ page }) => {
  test.setTimeout(60_000)
  await signIn(page)
  const film = readFileSync('client/src/learn/media/film.webm')
  const limits = (rules: object) => page.evaluate(async (r) => (await fetch('/api/admin/limits', { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify(r) })).status, rules)
  const id = await newModule(page, 'Show reel')
  page.on('filechooser', () => {})
  await page.keyboard.press('w')
  const text = inDoc(page)
  await expect(page.getByRole('textbox', { name: 'Title', exact: true })).toBeFocused()
  await page.keyboard.type('Reel')
  await page.keyboard.press('Enter')
  const add = async (files: string | { name: string; mimeType: string; buffer: Buffer }) => {
    await page.keyboard.type('/video')
    const [c] = await Promise.all([page.waitForEvent('filechooser'), page.keyboard.press('Enter')])
    await c.setFiles(files)
  }

  // Refused before anything is sent, and in words.
  await page.goto('/settings/limits')
  const row = page.getByRole('combobox', { name: 'Size of one video' }).first()
  await row.selectOption({ label: 'Limit to' })
  await page.getByRole('spinbutton', { name: 'Size of one video, in MB' }).fill('0.1')
  await page.getByRole('button', { name: 'Save' }).first().click()
  await expect(page.getByText('Limits saved.')).toBeVisible()
  await page.goto(`/m/${id}`)
  await page.getByRole('button', { name: 'Docs', exact: true }).click()
  await page.getByRole('button', { name: /^Reel/ }).first().click()
  await page.getByRole('button', { name: 'Write at the end' }).click()
  // The browser notes every refused request in its console.
  const quiet = problems.length
  await add('client/src/learn/media/film.webm')
  await expect(page.getByText('Videos can be up to 100 KB here.')).toBeVisible()
  problems.splice(quiet)
  expect(await limits({ video: 'inherit', picture: 200_000 })).toBe(200)

  await add({ name: 'Rifts.webm', mimeType: 'video/webm', buffer: film })
  const player = text.getByRole('group', { name: 'Video: Rifts' })
  await expect(player).toBeVisible()
  await player.getByRole('button', { name: 'Play Rifts' }).click()
  await expect.poll(() => player.locator('video').first().evaluate((v: HTMLVideoElement) => v.currentTime)).toBeGreaterThan(0.3)
  // Its keys are the player's, not the text's.
  await player.locator('video').first().click()
  await player.focus()
  await page.keyboard.press('5')
  await expect.poll(() => player.locator('video').first().evaluate((v: HTMLVideoElement) => Math.round(v.currentTime))).toBe(5)
  expect(await text.evaluate((t) => [...t.querySelectorAll('p')].some((p) => [...p.childNodes].some((n) => n.nodeType === 3 && n.textContent!.includes('5'))))).toBe(false)

  // A picture over the limit is made smaller.
  await page.getByRole('button', { name: 'Write at the end' }).click()
  const big = await page.evaluate(() => {
    const c = Object.assign(document.createElement('canvas'), { width: 1600, height: 1000 })
    const g = c.getContext('2d')!
    const d = g.createImageData(1600, 1000)
    for (let i = 0, r = 1; i < d.data.length; i++) d.data[i] = i % 4 === 3 ? 255 : (r = (r * 48271) % 2147483647) & 255
    g.putImageData(d, 0, 0)
    return c.toDataURL('image/png').split(',')[1]
  })
  await add({ name: 'noise.png', mimeType: 'image/png', buffer: Buffer.from(big, 'base64') })
  await expect(page.getByText(/made smaller to fit the 200 KB limit/)).toBeVisible()
  const img = text.locator('.media img')
  await expect(img).toHaveCount(1)
  await img.hover()
  await text.getByRole('button', { name: 'Crop' }).click()
  await page.getByRole('radio', { name: 'Square' }).click()
  await page.keyboard.press('Enter')
  await page.keyboard.press('Escape')
  await expect.poll(() => text.locator('.cut-in').evaluate((e) => Math.round((e.clientWidth / e.clientHeight) * 100))).toBe(100)

  // Markdown says it all in one line each, and reads it back.
  await page.getByRole('button', { name: 'Markdown', exact: true }).click()
  const source = page.getByRole('textbox', { name: 'Markdown of the doc' })
  await expect(source).toHaveValue(/!\[Rifts\]\(\/api\/assets\/[\w-]+\)\{\.video poster=[\w-]+\}/)
  await expect(source).toHaveValue(/!\[noise\]\(\/api\/assets\/[\w-]+\)\{crop=0\.1875,0,0\.625,1\}/)
  await source.press('End')
  await page.getByRole('button', { name: 'Read', exact: true }).click()
  await expect(text.getByRole('group', { name: 'Video: Rifts' })).toBeVisible()
  await text.locator('.media img').click()
  await expect(page.locator('.viewer').getByText('2 of 2')).toBeVisible()
  await page.keyboard.press('Escape')
  expect(await limits({ picture: 'inherit' })).toBe(200)
})

test('the lesson about arranging can be followed to the end', async ({ page }) => {
  await signIn(page)
  await page.goto('/settings/learn')
  await page.getByRole('button', { name: 'Try: Arrange a mess' }).click()
  await expect(page.locator('.coach')).toBeVisible()
  await page.waitForTimeout(700)
  const done = (n: number) => expect(page.getByRole('img', { name: `${n} of 3 done` })).toBeVisible()
  const round = async (kind: 'rect' | 'note') => {
    const b = await page.evaluate(async (kind) => {
      const id = location.pathname.split('/')[2]
      const l = (await (await fetch(`/api/modules/${id}/export`)).json()).root.objects.filter((o: { type: string }) => o.type === kind) as { x: number; y: number; w: number; h: number }[]
      return { x: Math.min(...l.map((o) => o.x)), y: Math.min(...l.map((o) => o.y)), r: Math.max(...l.map((o) => o.x + o.w)), b: Math.max(...l.map((o) => o.y + o.h)) }
    }, kind)
    return b
  }
  // The whole drawing is in view, so its corners tell where everything is on screen.
  const [boxes, notes] = [await round('rect'), await round('note')]
  const all = { x: boxes.x, y: boxes.y, r: Math.max(boxes.r, notes.r), b: notes.b }
  await page.keyboard.press('Control+a')
  const frame = await page.evaluate(() => { const c = document.querySelector('.cardbar')!.getBoundingClientRect(); return { mid: c.x + c.width / 2 } })
  await page.keyboard.press('Escape')
  const z = Number((await page.getByRole('button', { name: /^\d+%$/ }).textContent())!.replace('%', '')) / 100
  const height = page.viewportSize()!.height
  const on = (x: number, y: number) => ({ x: frame.mid + (x - (all.x + all.r) / 2) * z, y: height / 2 + (y - (all.y + all.b) / 2) * z })
  const pick = async (b: typeof boxes) => { const [p, q] = [on(b.x, b.y), on(b.r, b.b)]; await drag(page, p.x - 14, p.y - 14, q.x + 14, q.y + 14) }
  await pick(boxes)
  await page.keyboard.press('Shift+A')
  await done(1)
  await page.keyboard.press('Control+z')
  await done(2)
  await page.keyboard.press('Escape')
  await pick(notes)
  await page.keyboard.press('Shift+A')
  await done(3)
})

test('a link that someone here can’t open: a warning, asking for access, and a copy instead', async ({ page, browser }) => {
  await signIn(page)
  const n = Date.now()
  const post = (path: string, method: string, body: object) => page.evaluate(async ([path, method, body]) => (await fetch(`/api${path}`, { method: method as string, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })).json(), [path, method, body] as const)
  const { id: friend, password } = await post('/admin/users', 'POST', { name: `Noa ${n}`, email: `noa${n}@test.dev` })
  const secret = await newModule(page, `Budget ${n}`)
  await page.keyboard.press('n')
  await page.mouse.click(500, 400)
  await expect(page.locator('.board-text')).toBeFocused()
  await page.keyboard.type('Print costs 1200')
  await page.keyboard.press('Escape')
  await page.waitForTimeout(800)
  const { root } = await (await page.request.get(`/api/modules/${secret}/export`)).json()
  const link = `/m/${secret}/o/${root.objects[0].id}`
  const id = await newModule(page, `Press ${n}`)
  await post(`/modules/${id}/people/${friend}`, 'PUT', { rank: 2 })
  const other = await visitor(browser)
  watch(other)
  await firstTime(other, `noa${n}@test.dev`, password)
  await expect(other.getByRole('button', { name: 'Settings' })).toBeVisible()
  await other.evaluate(async (id) => { await fetch(`/api/shares/${id}/accept`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' }) }, id)

  const paste = (href: string) => inDoc(page).evaluate((el, href) => { const d = new DataTransfer(); d.setData('text/plain', location.origin + href); el.dispatchEvent(new ClipboardEvent('paste', { clipboardData: d, bubbles: true, cancelable: true })) }, href)
  await page.keyboard.press('w')
  await expect(page.getByLabel('Title', { exact: true })).toBeFocused()
  await page.keyboard.type('Release')
  await page.keyboard.press('Enter')
  await paste(link)
  const warned = page.locator('.toast', { hasText: `Noa ${n} can’t open what this leads to.` })
  await expect(warned).toBeVisible()

  // The other one asks, and is let in.
  await other.goto(`/m/${id}`)
  await other.locator('.space').waitFor()
  const doc = (await (await page.request.get(`/api/modules/${id}/export`)).json()).root.objects.find((o: { type: string }) => o.type === 'doc').id
  await other.goto(`/m/${id}/o/${doc}`)
  await expect(inDoc(other).locator('a.rift')).toHaveText('Something you can’t open')
  await inDoc(other).locator('a.rift').click()
  await other.getByLabel('A note, if you like').fill('For the text')
  await other.getByRole('button', { name: 'Ask for access' }).click()
  await expect(other.locator('.toast', { hasText: 'Asked. You’ll hear' })).toBeVisible()
  await page.getByRole('button', { name: /asking/ }).click()
  const row = page.locator('.person.ask', { hasText: `Noa ${n} would like to open “Budget ${n}”` })
  await expect(row).toContainText(`Press ${n}`)
  await expect(row).toContainText('For the text')
  await row.getByRole('button', { name: 'Let in' }).click()
  await expect(row).toHaveCount(0)
  await expect(inDoc(other).locator('a.rift')).toHaveText('Print costs 1200')

  // Without that, a copy would have done too.
  await post(`/modules/${secret}/people/${friend}`, 'DELETE', {})
  await page.goto(`/m/${id}/o/${doc}`)
  await inDoc(page).locator('a.rift').hover()
  await page.locator('.left-out').getByRole('button', { name: 'Put a copy here' }).click()
  await page.getByRole('dialog').getByRole('button', { name: 'Put a copy here' }).click()
  await expect(inDoc(page).locator('a.rift')).toHaveAttribute('href', new RegExp(`^/m/${id}/o/`))
  await expect(inDoc(other).locator('a.rift')).toHaveText('Print costs 1200')
  await expect(inDoc(other).locator('a.rift')).toHaveAttribute('href', new RegExp(`^/m/${id}/o/`))
  expect(problems.splice(0).every((p) => p.includes('404'))).toBe(true)
})

test('arranging glides to the end without falling back, and the record can be tidied', async ({ page }) => {
  await signIn(page)
  const id = await newModule(page, 'Glide')
  const things = [
    { id: 'a', type: 'note', x: 0, y: 0, w: 160, h: 90, z: 'a0', fill: '#ff00aa', fillStyle: 'solid', stroke: 'none', text: '' },
    { id: 'b', type: 'rect', x: 380, y: 260, w: 160, h: 90, z: 'a1' }, { id: 'c', type: 'rect', x: -200, y: 300, w: 160, h: 90, z: 'a2' },
    { id: 'l', type: 'link', x: 0, y: 0, w: 1, h: 1, z: 'a3', bend: [60, 80], from: { id: 'a', u: 0.5, v: 0.5 }, to: { id: 'b', u: 0.5, v: 0.5 } },
  ]
  await page.evaluate((objects) => { const d = new DataTransfer(); d.setData('application/x-rift', JSON.stringify({ from: 'x', cut: false, objects, groups: [] })); document.body.dispatchEvent(new ClipboardEvent('paste', { clipboardData: d, bubbles: true, cancelable: true })) }, things)
  await page.waitForTimeout(900)
  // Where the pink note is drawn, frame by frame.
  const path = page.evaluate(() => new Promise<number[][]>((done) => {
    const c = document.querySelector<HTMLCanvasElement>('.space canvas')!
    const g = Object.assign(document.createElement('canvas'), { width: c.width, height: c.height }).getContext('2d', { willReadFrequently: true })!
    const [out, start] = [[] as number[][], performance.now()]
    const look = () => {
      g.clearRect(0, 0, c.width, c.height)
      g.drawImage(c, 0, 0)
      const { data } = g.getImageData(0, 0, c.width, c.height)
      let [n, x, y] = [0, 0, 0]
      for (let i = 0; i < data.length; i += 16) if (data[i] > 250 && data[i + 1] < 6 && Math.abs(data[i + 2] - 170) < 6) { n++; x += (i / 4) % c.width; y += Math.floor(i / 4 / c.width) }
      if (n) out.push([x / n, y / n])
      if (performance.now() - start < 1100) requestAnimationFrame(look)
      else done(out)
    }
    look()
  }))
  await page.keyboard.press('Shift+A')
  const seen = await path
  const end = seen.at(-1)!
  const far = seen.map(([x, y]) => Math.hypot(x - end[0], y - end[1]))
  expect(far[0]).toBeGreaterThan(30)
  for (let i = 1; i < far.length; i++) expect(far[i], `frame ${i} of ${far.length}`).toBeLessThan(far[i - 1] + 3)

  const post = (path: string, body: object) => page.evaluate(async ([path, body]) => (await fetch(`/api${path}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })).json(), [path, body] as const)
  const name = `Release ${Date.now()}`
  const { id: plan } = await post('/plans', { module: id, name })
  const { id: sprint } = await post(`/plans/${plan}/sprints`, { from: '2030-01-01', to: '2030-01-14' })
  await post(`/sprints/${sprint}/finish`, {})
  await page.reload()
  await page.locator('.space').waitFor()
  await page.keyboard.press('Shift+Q')
  await page.getByRole('radio', { name: 'Record' }).or(page.getByRole('button', { name: 'Record', exact: true })).first().click()
  await page.getByRole('button', { name: 'Tidy up' }).click()
  await page.getByRole('checkbox', { name: `Pick Sprint 1 of ${name}` }).check()
  await page.getByRole('button', { name: 'Delete', exact: true }).click()
  await page.getByRole('dialog', { name: 'Delete Sprint 1' }).getByRole('button', { name: 'Delete', exact: true }).click()
  await expect(page.locator('.toast', { hasText: 'Moved to the trash.' })).toBeVisible()
  await page.goto('/settings/trash')
  const row = page.locator('.person', { hasText: `Sprint 1 of ${name}` }).first()
  await row.getByRole('button', { name: 'Restore' }).click()
  await expect(page.locator('.toast', { hasText: 'It is back in the record.' })).toBeVisible()
})

test('GitLab: connect a project, begin a task there, and see it move on the canvas', async ({ page }) => {
  test.setTimeout(60_000)
  const gl = await new GitLab().start(3199)
  try {
    const p = gl.add('acme/website')
    const [me, ravi] = [user(1, 'asha.rao', 'Asha Rao'), user(2, 'ravi', 'Ravi Menon')]
    await signIn(page)
    await newModule(page, 'Not connected')
    await page.keyboard.press('r')
    await drag(page, 300, 250, 500, 350)
    await page.keyboard.press('Shift+T')
    await expect(page.getByText('Not started').first()).toBeVisible()
    await expect(page.getByText('GitLab')).toHaveCount(0)

    const id = await newModule(page, 'Website')
    await page.goto('/settings/integrations')
    await expect(page.getByText('Coming soon').first()).toBeVisible()
    await page.getByRole('button', { name: /^GitLab/ }).click()
    await page.getByRole('button', { name: 'Connect a project' }).click()
    await page.getByRole('combobox', { name: 'Module' }).click()
    await page.getByRole('option', { name: 'Website' }).click()
    await page.getByLabel('Project', { exact: true }).fill(`${gl.url}/acme/website`)
    await page.getByLabel('Access token').fill('glpat-full')
    await expect(page.getByRole('button', { name: 'Connect', exact: true })).toBeDisabled()
    await page.getByLabel(/Everyone with a role/).check()
    await page.getByRole('button', { name: 'Connect', exact: true }).click()
    await expect(page.getByText(/Rift asks every minute/)).toBeVisible()

    await page.goto(`/m/${id}`)
    await expect(here(page)).toHaveValue('Website')
    await expect(page.getByRole('link', { name: 'website' })).toBeVisible()
    await page.keyboard.press('r')
    await drag(page, 300, 250, 500, 350)
    await page.keyboard.press('Enter')
    await page.getByRole('textbox', { name: 'Text' }).fill('Login page')
    await page.keyboard.press('Escape')
    await page.keyboard.press('Shift+T')
    await page.getByRole('button', { name: 'Create branch' }).click()
    await expect.poll(() => [...p.branches.keys()].at(-1)).toMatch(/^rift-\d+-login-page$/)
    const branch = [...p.branches.keys()].at(-1)!
    await expect(page.getByRole('link', { name: branch })).toBeVisible()

    const check = () => page.evaluate(async (id) => {
      const { links } = await (await fetch('/api/integrations/gitlab')).json()
      await fetch(`/api/git/${links.find((l: { module: string }) => l.module === id).id}/check`, { method: 'POST' })
    }, id)
    await p.push(branch, 'Begin')
    await check()
    await expect(page.locator('.git').filter({ hasText: 'Being written' }).first()).toBeVisible()
    const r = p.open(branch, 'Login page with email', ravi, { reviewers: [me] })
    await p.pipeline(branch, 'failed')
    await check()
    await expect(page.getByRole('link', { name: 'Checks failed' })).toBeVisible()
    await page.getByRole('button', { name: 'That’s me' }).click()
    await expect(page.getByText('You are asked to review')).toBeVisible()
    await page.keyboard.press('Escape')
    await page.keyboard.press('q')
    await expect(page.getByText('To review')).toBeVisible()
    await p.merge(r)
    await check()
    await expect(page.getByText('To review')).toHaveCount(0)
    await expect(page.locator('.git').filter({ hasText: 'Merged' }).first()).toBeVisible()

    await page.goto('/settings/integrations/gitlab')
    await page.getByRole('button', { name: 'Disconnect' }).click()
    await page.getByRole('dialog').getByRole('button', { name: 'Disconnect' }).click()
    await expect(page.getByText(/Rift asks every minute/)).toHaveCount(0)
  } finally { gl.stop() }
})

test('the lesson about GitLab can be followed to the end', async ({ page }) => {
  await signIn(page)
  await page.evaluate(() => fetch('/api/git/me', { method: 'PUT', headers: { 'content-type': 'application/json' }, body: '{"username":""}' }))
  await page.goto('/settings/learn')
  await page.getByRole('button', { name: 'Try: Sprint: follow the code' }).click()
  await expect(page.locator('.coach')).toBeVisible()
  await page.waitForTimeout(600)
  const done = (n: number) => expect(page.getByRole('img', { name: `${n} of 3 done` })).toBeVisible()
  await page.mouse.dblclick(720, 400)
  await done(1)
  await page.getByRole('button', { name: 'Close the doc' }).or(page.getByRole('button', { name: 'Close' })).first().click()
  await page.mouse.click(440, 400)
  await page.keyboard.press('Shift+T')
  await done(2)
  await page.goto('/settings/integrations/gitlab')
  await page.getByLabel('Username').fill('asha.rao')
  await page.locator('form').filter({ has: page.getByLabel('Username') }).getByRole('button', { name: 'Save' }).click()
  await expect(page.getByText('You are @asha.rao in GitLab.')).toBeVisible()
  await page.goto('/settings/learn')
  await page.getByRole('button', { name: 'Continue: Sprint: follow the code' }).click()
  await done(3)
})
