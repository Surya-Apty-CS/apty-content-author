import type { Browser, Locator, Page } from 'playwright'
import { afterAll, beforeAll, expect, it } from 'vitest'
import { DEFAULT_STUDIO_TIMING, StudioWindow } from '../../src/studio/window.js'
import { launch } from './open.js'

let browser: Browser
beforeAll(async () => {
  browser = await launch()
})
afterAll(() => browser.close())

class Studio extends StudioWindow {
  constructor(page: Page) {
    super(page, { ...DEFAULT_STUDIO_TIMING, screen: 8_000 }, new AbortController().signal)
  }

  press(entry: Locator): Promise<void> {
    return this.pressFleeting('the step is opened', async () => entry)
  }

  open(): Promise<void> {
    return this.show('the drawing is open', 'drawing', 'back')
  }
}

it('presses once, also when the drawing still moves and Studio is slow to answer', async () => {
  const page = await browser.newPage()
  await page.setContent(`<style>@keyframes slide { from { margin-left: 0 } to { margin-left: 300px } }
      button { animation: slide 1.3s }</style>
    <button>1. Open Common</button><p>0</p>
    <script>
      document.querySelector('button').onclick = () => {
        const end = Date.now() + 1200
        while (Date.now() < end);
        document.querySelector('p').textContent++
      }
    </script>`)
  await new Studio(page).press(page.locator('button'))
  expect(await page.locator('p').textContent()).toBe('1')
})

it('sees that a part opened by itself, and took its button away', async () => {
  const page = await browser.newPage()
  await page.setContent(`<style>@keyframes slide { from { margin-left: 0 } to { margin-left: 300px } }
      button { animation: slide 9s }</style>
    <button data-qa="back">Back</button>
    <script>
      setTimeout(() => { document.body.innerHTML = '<p data-qa="drawing">Start</p>' }, 700)
    </script>`)
  await new Studio(page).open()
  expect(await page.locator('p').textContent()).toBe('Start')
})
