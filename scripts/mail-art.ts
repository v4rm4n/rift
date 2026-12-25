/**
 * Draws the pictures in Rift's emails, in the same colours and lettering as the app:
 * CHROMIUM_PATH=/path/to/chromium node scripts/mail-art.ts
 */
import { readFileSync } from 'node:fs'
import { chromium } from '@playwright/test'

const font = readFileSync('client/public/fonts/excalifont-latin.woff2').toString('base64')
const mark = readFileSync('client/public/icon.svg', 'utf8').replace(/<rect[^>]*\/>/, '').replace('viewBox="-32 -32 64 64"', 'viewBox="-30 -30 60 60" width="40" height="40"')
const ART = {
  logo: [98, 40, `${mark}<span style="font-size:29px;margin-left:9px">Rift</span>`],
  invited: [218, 40, '<span style="font-size:33px">You’re invited</span>'],
  works: [144, 40, '<span style="font-size:33px">It works</span>'],
  'come-in': [158, 50, '<span style="font-size:21px;color:#fff;background:#1f5eea;width:158px;height:50px;display:grid;place-items:center;border-radius:13px 10px 14px 9px / 10px 14px 9px 13px">Come on in</span>'],
  today: [150, 40, '<span style="font-size:33px">Your day</span>'],
  'open-rift': [146, 50, '<span style="font-size:21px;color:#fff;background:#1f5eea;width:146px;height:50px;display:grid;place-items:center;border-radius:13px 10px 14px 9px / 10px 14px 9px 13px">Open Rift</span>'],
  password: [262, 40, '<span style="font-size:33px">A new password</span>'],
  choose: [176, 50, '<span style="font-size:21px;color:#fff;background:#1f5eea;width:176px;height:50px;display:grid;place-items:center;border-radius:13px 10px 14px 9px / 10px 14px 9px 13px">Choose it now</span>'],
} as const

const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || undefined })
const page = await browser.newPage({ deviceScaleFactor: 3 })
for (const [name, [w, h, html]] of Object.entries(ART)) {
  await page.setViewportSize({ width: w, height: h })
  // White behind everything, so the ink stays readable where a mail app darkens the page around it.
  await page.setContent(`<style>@font-face{font-family:Doodle;src:url(data:font/woff2;base64,${font})}body{margin:0;background:#fff;color:#1a1a1e;font-family:Doodle;height:${h}px;display:flex;align-items:center;white-space:nowrap}</style><body>${html}`)
  await page.evaluate(() => document.fonts.ready)
  const wide = await page.evaluate(() => document.body.scrollWidth)
  if (wide > w) console.warn(`${name} needs ${wide} px`)
  await page.screenshot({ path: `server/mail/${name}.png` })
}
await browser.close()
