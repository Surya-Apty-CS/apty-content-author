import type { Browser, Page } from 'playwright'
import { chromium } from 'playwright'
import { afterAll, beforeAll, beforeEach, expect, it } from 'vitest'
import { AppDriver } from '../../src/app/driver.js'
import { DEFAULT_TIMING, type Target } from '../../src/app/screen.js'
import { HandedBack, RunControl } from '../../src/core/control.js'
import type { Speed } from '../../src/core/live.js'
import { startFixtureApps, type FixtureApps } from '../fixtures/apps/server.js'

let apps: FixtureApps
let browser: Browser
let page: Page
let app: AppDriver
let control: RunControl
let speed: Speed

beforeAll(async () => {
  apps = await startFixtureApps()
  browser = await chromium.launch({ channel: 'chromium' })
})
afterAll(async () => {
  await browser.close()
  await apps.close()
})

const start = async (url: string, pointer: 'page' | 'panel' = 'page') => {
  await page?.close()
  page = await browser.newPage({ viewport: { width: 1200, height: 800 } })
  control = new RunControl(new AbortController())
  speed = 'fast'
  app = new AppDriver(
    page,
    { profileId: null, overrides: {}, samples: [] },
    { ...DEFAULT_TIMING, quiet: 150 },
    control.signal,
    { control, pointer, speed: () => speed },
  )
  await app.start()
  await app.goto(url)
}
const html = (body: string) =>
  `data:text/html,${encodeURIComponent(`<!doctype html><title>t</title>${body}`)}`
const find = async (label: string): Promise<Target> => {
  const found = (await app.inventory()).filter(({ info }) => info.label === label)
  expect(found, label).toHaveLength(1)
  return found[0]!
}
const until = async (ask: () => boolean, timeout = 1_000) => {
  const from = performance.now()
  while (!ask() && performance.now() - from < timeout) await new Promise(resolve => setTimeout(resolve, 5))
  return performance.now() - from
}

beforeEach(() =>
  start(html('<button id=a onclick="this.textContent=`Done`">Go</button><input id=n aria-label=Name>')),
)

it('hears of a change without asking, also in a frame of another site', async () => {
  await start(`${apps.outer}/portal`)
  const inner = page.frames().find(frame => frame.url().includes('/ln?'))!
  expect(new URL(inner.url()).host).not.toBe(new URL(page.url()).host)
  const before = app.version
  await inner.evaluate(() => document.body.append(document.createElement('p')))
  expect(await until(() => app.version > before)).toBeLessThan(250)
})

it('stops for a person who presses or types, and not for its own hands or a passing mouse', async () => {
  await app.perform(await find('Name'), 'type', 'Example')
  await app.perform(await find('Go'), 'click', null)
  await page.mouse.move(300, 300)
  await page.mouse.move(20, 20)
  await page.waitForTimeout(150)
  expect(control.mode).toBe('running')
  // Playwright's mouse stands for the person here: the tool did not say that it is its own.
  await page.mouse.click(600, 600)
  expect(await until(() => control.mode === 'person-in-control')).toBeLessThan(300)
  const next = app.perform(await find('Name'), 'type', 'Other')
  control.resume()
  await expect(next).rejects.toBeInstanceOf(HandedBack)
})

it('is not fooled by a page that says a person pressed something', async () => {
  await page.evaluate(() => {
    document.body.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }))
    for (const name of Object.getOwnPropertyNames(globalThis))
      if (name.startsWith('apty_')) (Reflect.get(globalThis, name) as (text: string) => void)('pressed')
  })
  await page.waitForTimeout(150)
  expect(control.mode).toBe('running')
})

it('finds out about a person even when the message gets lost', async () => {
  await page.evaluate(() => {
    for (const name of Object.getOwnPropertyNames(globalThis))
      if (name.startsWith('apty_')) Reflect.set(globalThis, name, () => undefined)
  })
  await page.mouse.click(600, 600)
  await page.waitForTimeout(100)
  await app.settle()
  expect(control.mode).toBe('person-in-control')
})

it('presses nothing while paused, and is paused at once', async () => {
  const target = await find('Go')
  control.pause()
  expect(control.mode).toBe('paused')
  const press = app.perform(target, 'click', null)
  await page.waitForTimeout(200)
  expect(await page.textContent('#a')).toBe('Go')
  control.resume()
  await press
  expect(await page.textContent('#a')).toBe('Done')
})

it('draws a pointer that nothing can see but the person', async () => {
  speed = 'watch'
  const target = await find('Go')
  const point = await app.aim(target)
  const labels = (await app.inventory()).map(({ info }) => info.id)
  const version = app.version
  const travel = app.pointTo(target, point.x, point.y)
  await page.waitForSelector('apty-author-pointer', { state: 'attached' })
  const seen = await page.evaluate(({ x, y }) => document.elementFromPoint(x, y)?.id, point)
  expect(seen).toBe('a')
  expect((await app.aim(target)).reachable).toBe(9)
  expect((await app.inventory()).map(({ info }) => info.id)).toEqual(labels)
  await travel
  expect(await page.locator('apty-author-pointer').count()).toBe(0)
  await page.waitForTimeout(120)
  expect(app.version).toBe(version)
})

it('leaves the page alone when the pointer is only drawn in the panel', async () => {
  await start(html('<button id=a>Go</button>'), 'panel')
  speed = 'normal'
  const travel = app.perform(await find('Go'), 'click', null)
  await page.waitForTimeout(150)
  expect(await page.locator('apty-author-pointer').count()).toBe(0)
  await travel
})

it('notices a control that moved while the pointer was on its way', async () => {
  speed = 'watch'
  const press = app.perform(await find('Go'), 'click', null)
  await page.waitForSelector('apty-author-pointer', { state: 'attached' })
  await page.evaluate(() => (document.getElementById('a')!.style.marginTop = '300px'))
  await press
  expect(await page.textContent('#a')).toBe('Done')
})
