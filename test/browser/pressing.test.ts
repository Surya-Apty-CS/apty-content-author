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

it.each([1_200, 6_000])(
  'presses once, also when the drawing moves and Studio is busy for %i ms',
  async busy => {
    const page = await browser.newPage()
    await page.setContent(`<style>@keyframes slide { from { margin-left: 0 } to { margin-left: 300px } }
      button { animation: slide 1.3s }</style>
    <button>1. Open Common</button><p>0</p>
    <script>
      document.querySelector('button').onclick = () => {
        const end = Date.now() + ${busy}
        while (Date.now() < end);
        document.querySelector('p').textContent++
      }
    </script>`)
    await new Studio(page).press(page.locator('button'))
    expect(await page.locator('p').textContent()).toBe('1')
  },
)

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

it('never presses the button once it means something else', async () => {
  // As in Studio: first the settings lie over the drawing, then nothing shows, then both are side by side.
  const at = async (delay: number): Promise<string | null> => {
    const page = await browser.newPage()
    await page.setContent(`<button data-qa="back">Back</button><p data-qa="drawing" hidden>Start</p>
      <script>
        const [back] = document.querySelectorAll('button')
        const [drawing] = document.querySelectorAll('p')
        let isWide = false
        back.onclick = () => {
          if (isWide) document.body.innerHTML = 'The list of workflows'
          else drawing.hidden = !(back.hidden = true)
        }
        setTimeout(() => {
          document.body.style.visibility = 'hidden'
          setTimeout(() => {
            isWide = true
            back.hidden = drawing.hidden = false
            document.body.style.visibility = 'visible'
          }, 120)
        }, 300)
      </script>`)
    await page.waitForTimeout(delay)
    await new Studio(page).open()
    const seen = await page.locator('body').innerText()
    await page.close()
    return seen
  }
  const seen = await Promise.all(Array.from({ length: 12 }, (_, index) => at(150 + index * 20)))
  expect(seen.filter(text => !text?.includes('Start'))).toEqual([])
})
