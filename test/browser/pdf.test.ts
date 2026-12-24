import { chromium } from 'playwright'
import { expect, it } from 'vitest'
import { documentText } from '../../src/documents/index.js'

it('reads every page of a PDF, one after the other as often as wanted', async () => {
  const browser = await chromium.launch()
  try {
    const page = await browser.newPage()
    await page.setContent(
      '<ol><li>Click New</li><li>Enter the Größe</li></ol><p style="break-before: page">Click Save</p>',
    )
    const pdf = await page.pdf()
    for (let time = 0; time < 2; time++) {
      const lines = (await documentText('steps.pdf', new Uint8Array(pdf)))
        .split('\n')
        .map(line => line.trim())
      expect(lines.filter(Boolean)).toEqual(['1. Click New', '2. Enter the Größe', 'Click Save'])
    }
  } finally {
    await browser.close()
  }
})
