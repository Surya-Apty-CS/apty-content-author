import { spawn } from 'node:child_process'
import { cpSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright'
import { expect, it } from 'vitest'
import type { Report } from '../../src/report/report.js'
import { startFixtureApps } from '../fixtures/apps/server.js'
import { step } from './harness.js'

const at = (path: string) => fileURLToPath(new URL(path, import.meta.url))

it('goes from a procedure file to a report with the built program', async () => {
  const apps = await startFixtureApps()
  const folder = mkdtempSync(join(tmpdir(), 'program-'))
  const plan = {
    workflowName: 'Open the folder',
    questions: [],
    steps: [
      step({ id: 's1', label: 'Common', source: 'Click Common' }),
      step({ id: 's2', label: 'Master Data', source: 'Open Master Data', menuPath: ['Common'] }),
    ],
  }
  const prompts: string[] = []
  const ai = createServer((request, response) => {
    let text = ''
    request.on('data', chunk => (text += String(chunk)))
    request.on('end', () => {
      prompts.push(text)
      response.end(
        JSON.stringify({
          message: { content: JSON.stringify(plan) },
          done_reason: 'stop',
          prompt_eval_count: 100,
          eval_count: 50,
        }),
      )
    })
  })
  await new Promise<void>(resolve => ai.listen(0, resolve))

  cpSync(at('../fixtures/studio-extension'), join(folder, 'studio'), { recursive: true })
  const url = `${apps.outer}/portal`
  writeFileSync(
    join(folder, 'studio/config.json'),
    JSON.stringify({ api: apps.inner, url, application: 'Test application' }),
  )
  writeFileSync(join(folder, 'steps.md'), '1. Click Common\n2. Open Master Data\n')
  writeFileSync(
    join(folder, 'author.config.json'),
    JSON.stringify({
      ai: {
        provider: 'ollama',
        model: 'any',
        baseUrl: `http://localhost:${(ai.address() as AddressInfo).port}`,
      },
      studio: { application: 'Test application', extensionPath: './studio' },
      application: { startUrl: url, allowedHosts: [new URL(apps.outer).host], testSystem: true },
      browser: { headless: true },
    }),
  )

  const program = spawn(process.execPath, [at('../../dist/cli.js'), 'run', 'steps.md', '--no-open'], {
    cwd: folder,
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  let output = ''
  program.stdout.on('data', chunk => (output += String(chunk)))
  program.stderr.on('data', chunk => (output += String(chunk)))
  const ended = new Promise<number | null>(resolve => program.on('close', resolve))
  const browser = await chromium.launch()
  try {
    await expect.poll(() => /http:\S+/.exec(output)?.[0], { timeout: 10_000 }).toBeTruthy()
    const page = await browser.newPage()
    await page.goto(/http:\S+/.exec(output)![0])
    await page.getByRole('button', { name: 'Approve and start' }).click()
    expect({ code: await ended, output }).toMatchObject({ code: 0 })
    expect(output).toContain('All 2 steps are ready for your review.')
    expect(prompts).toHaveLength(1)

    const [run] = readdirSync(join(folder, 'runs'))
    const report = JSON.parse(readFileSync(join(folder, 'runs', run!, 'report.json'), 'utf8')) as Report
    expect(report).toMatchObject({
      status: 'finished',
      counts: { 'NEEDS YOU': 0 },
      metrics: { aiCalls: 1, tokensIn: 100, blockedPublishes: 0 },
    })
    expect(readFileSync(join(folder, 'runs', run!, 'report.html'), 'utf8')).toContain('REPAIRED')
  } finally {
    program.kill()
    await browser.close()
    ai.close()
    await apps.close()
    rmSync(folder, { recursive: true, force: true })
  }
}, 100_000)
