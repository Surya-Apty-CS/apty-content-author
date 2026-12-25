import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { chromium } from 'playwright'
import { expect, it } from 'vitest'
import { readProcedure } from '../../src/core/procedure.js'
import { startPanel } from '../../src/panel/server.js'

it('reads every page of a PDF, from a file and in the panel, as often as wanted', async () => {
  const browser = await chromium.launch()
  const panel = await startPanel()
  try {
    const page = await browser.newPage()
    await page.setContent(
      '<ol><li>Click New</li><li>Enter the Größe</li></ol><p style="break-before: page">Click Save</p>',
    )
    const path = join(mkdtempSync(join(tmpdir(), 'pdf-')), 'steps.pdf')
    writeFileSync(path, await page.pdf())
    const lines = (text: string) =>
      text
        .split('\n')
        .map(line => line.trim())
        .filter(Boolean)
    const written = ['1. Click New', '2. Enter the Größe', 'Click Save']
    for (let time = 0; time < 2; time++) expect(lines(await readProcedure(path))).toEqual(written)

    void panel.request().catch(() => undefined)
    await page.goto(panel.url)
    await page.locator('#file').setInputFiles(path)
    await expect.poll(async () => lines(await page.locator('#procedure').inputValue())).toEqual(written)
  } finally {
    await browser.close()
    await panel.close()
  }
})
