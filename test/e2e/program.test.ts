import { spawn, type ChildProcess } from 'node:child_process'
import { cpSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { chromium, type Page } from 'playwright'
import { expect, it, vi } from 'vitest'
import type { Report } from '../../src/report/report.js'
import { readStoredWorkflow } from '../../src/studio/stored.js'
import { startFixtureApps } from '../fixtures/apps/server.js'
import { step } from './harness.js'

const at = (path: string) => fileURLToPath(new URL(path, import.meta.url))

/** A step as the AI answers it. */
const drafted = (changes: Parameters<typeof step>[0]) => ({ ...step(changes), extras: [] })

interface Ending {
  code?: number | null
  /** What a person types into the shell of a terminal window to start it. Without it, no terminal is there. */
  typed?: (command: string) => string
}

/** Runs the built program beside an AI that answers with `reply`, and works its panel as a person would. */
async function runProgram(
  args: string[],
  reply: (prompt: string) => unknown,
  person: (panel: Page, program: ChildProcess) => Promise<void>,
  { code: expected = 0, typed }: Ending = {},
) {
  const apps = await startFixtureApps()
  const folder = mkdtempSync(join(tmpdir(), 'program-'))
  const prompts: string[] = []
  const ai = createServer((request, response) => {
    let text = ''
    request.on('data', chunk => (text += String(chunk)))
    request.on('end', () => {
      prompts.push(text)
      response.end(
        JSON.stringify({
          message: { content: JSON.stringify(reply(text)) },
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
      application: {
        startUrl: url,
        // The frame of the application comes from another address, which a person has to allow.
        allowedHosts: [new URL(apps.outer).host],
        testSystem: true,
      },
      browser: { headless: true },
    }),
  )

  writeFileSync(
    join(folder, 'package.json'),
    JSON.stringify({ scripts: { author: `node "${at('../../dist/cli.js')}"` } }),
  )
  const command = [at('../../dist/cli.js'), 'run', ...args, '--no-open']
  // Killing "script" is what closing the window is: the shell in it is told, and tells the program again.
  const program = typed
    ? spawn('script', ['-qec', 'bash --norc -i', '/dev/null'], {
        cwd: folder,
        // Or the shell cuts the history of whoever runs this test, and adds its own line.
        env: { ...process.env, HISTFILE: '/dev/null' },
      })
    : spawn(process.execPath, command, { cwd: folder, stdio: ['ignore', 'pipe', 'pipe'] })
  if (typed) program.stdin?.write(`${typed(`"${process.execPath}" "${command.join('" "')}"`)}\n`)
  let output = ''
  const address = new Promise<string>(resolve =>
    program.stdout.on('data', chunk => {
      output += String(chunk)
      const [found] = /http:\S+(?=\s)/.exec(output) ?? []
      if (found) resolve(found)
    }),
  )
  program.stderr.on('data', chunk => (output += String(chunk)))
  const closed = new Promise<number | null>(resolve => program.on('close', resolve))
  const ended = closed.then(code => {
    const [, pid] = /PID:(\d+)/.exec(output) ?? []
    return pid ? endOf(Number(pid)) : code
  })
  const browser = await chromium.launch()
  const inner = new URL(apps.inner).host
  try {
    const page = await browser.newPage()
    await page.goto(await address)
    const allowing = page
      .getByRole('alertdialog', { name: `May the tool work on ${inner}, too?` })
      .getByRole('button', { name: 'Yes, it belongs to the test system' })
      .click({ timeout: 90_000 })
      .catch(() => undefined)
    await person(page, program).catch(async (error: unknown) => {
      throw new Error(`${output}\n${await page.locator('body').innerText()}`, { cause: error })
    })
    expect({ code: await ended, output }).toMatchObject({ code: expected })
    await allowing

    const settings = JSON.parse(readFileSync(join(folder, 'author.config.json'), 'utf8')) as {
      application: { allowedHosts: string[] }
    }
    expect(settings.application.allowedHosts).toEqual([new URL(apps.outer).host, inner])
    const [run] = readdirSync(join(folder, 'runs'))
    const read = (file: string) => readFileSync(join(folder, 'runs', run!, file), 'utf8')
    return {
      output,
      prompts,
      report: JSON.parse(read('report.json')) as Report,
      html: read('report.html'),
      drafts: [...apps.drafts.values()],
    }
  } finally {
    program.kill()
    await browser.close()
    ai.close()
    await apps.close()
    rmSync(folder, { recursive: true, force: true })
  }
}

/** Waits until the program itself is gone, whose end nobody else is told. */
async function endOf(pid: number): Promise<null> {
  const isThere = () => {
    try {
      return process.kill(pid, 0)
    } catch {
      return false
    }
  }
  expect(isThere()).toBe(true)
  await vi.waitUntil(() => !isThere(), { timeout: 60_000 })
  return null
}

it.concurrent(
  'goes from a procedure file to a report with the built program',
  async () => {
    const plan = {
      workflowName: 'Open the folder',
      questions: [],
      steps: [
        drafted({ id: 's1', label: 'Common', source: 'Click Common' }),
        drafted({ id: 's2', label: 'Master Data', source: 'Open Master Data', menuPath: ['Common'] }),
      ],
    }
    const { output, prompts, report, html } = await runProgram(
      ['steps.md'],
      () => plan,
      // Nobody has to press anything: the document is given, so the work begins.
      async () => undefined,
    )
    expect(output).toContain('All 2 steps are ready for your review.')
    expect(prompts).toHaveLength(1)
    expect(report).toMatchObject({
      status: 'finished',
      counts: { 'NEEDS YOU': 0 },
      metrics: { aiCalls: 1, tokensIn: 100, blockedPublishes: 0 },
    })
    expect(html).toContain('Repaired')
  },
  120_000,
)

it.concurrent(
  'goes from a wish to a checked draft, shows it live, and takes a correction on the way',
  async () => {
    const wish = 'Show how to open Master Data'
    const outline = {
      workflowName: 'Open the master data',
      questions: [],
      steps: [
        drafted({ id: 's1', label: 'Master Data', source: 'open Master Data', name: 'Open Master Data' }),
      ],
    }
    const correction = {
      kind: 'wording',
      stepId: 's1',
      name: 'Open the master data folder',
      text: null,
      value: null,
      section: null,
      trigger: null,
      setting: null,
      step: null,
      question: null,
    }
    const { report, prompts, drafts } = await runProgram(
      ['--wish', wish, '--check'],
      prompt => {
        if (prompt.includes('<wish>')) return outline
        if (prompt.includes('<correction>')) return correction
        const isAboutTheWay = prompt.includes('closed menus, tabs and sections')
        const number = isAboutTheWay ? /(\d+)\. [\w-]+ \\*"Common/.exec(prompt) : null
        return { choice: number ? Number(number[1]) : null, reason: '' }
      },
      async panel => {
        await panel.getByRole('button', { name: 'Approve and start' }).click()
        const appears = (text: string) => panel.getByText(text).first().waitFor({ timeout: 60_000 })
        await panel.locator('#shot').waitFor({ timeout: 60_000 })
        // What was found on the way is shown before anything is played.
        await appears('Are these the right steps?')
        await appears('(added on the way)')
        await panel.locator('#said').fill("use 'Open the master data folder' as the name")
        await panel.getByRole('button', { name: 'Send' }).click()
        await appears('Open the master data folder:')
        await panel.getByRole('button', { name: 'Yes, play it back' }).click()
      },
    )
    expect(prompts[0]).toContain(wish)
    expect(report).toMatchObject({ status: 'finished', counts: { 'NEEDS YOU': 0 } })
    const names = readStoredWorkflow(drafts[0])!.steps.map(({ name }) => name)
    expect(names).toHaveLength(2)
    expect(names[1]).toBe('Open the master data folder')
  },
  120_000,
)

interface EndingCase extends Ending {
  how: string
  /** What the person does in the middle of the run. */
  end: (program: ChildProcess) => unknown
  isTold: boolean
}

const pressCtrlC = (program: ChildProcess) => program.stdin?.write('\x03')
const NPM = 'npm run -s --script-shell=/bin/bash author -- run steps.md --no-open'

/** What "script" is given is spelled like this on Linux only. */
const IN_A_WINDOW: EndingCase[] = [
  {
    how: 'a closed terminal window',
    end: program => program.kill('SIGKILL'),
    code: null,
    typed: command => `${command} & echo "PID:$!"; fg`,
    isTold: false,
  },
  {
    // It comes twice there: npm passes on what the terminal has sent already.
    how: 'one Ctrl+C in a terminal, through npm',
    end: async program => {
      pressCtrlC(program)
      let shown = ''
      program.stdout?.on('data', chunk => {
        shown += String(chunk)
        const [asked] = /Press Enter[^.]*\./.exec(shown) ?? []
        if (!asked) return
        shown = ''
        program.stdin?.write('\n')
      })
    },
    code: 1,
    typed: () => `${NPM}; exit`,
    isTold: true,
  },
  {
    // "tee" goes with it, and nobody could read a question any more. Without the trap, the shell would not come to "exit".
    how: 'Ctrl+C when the output goes to a file, too',
    end: pressCtrlC,
    code: 130,
    typed: command => `trap : INT; ${command} | tee log.txt; exit`,
    isTold: false,
  },
]

it.concurrent.each<EndingCase>([
  { how: 'Ctrl+C', end: program => program.kill('SIGINT'), code: 1, isTold: true },
  { how: 'a hang-up', end: program => program.kill('SIGHUP'), code: 1, isTold: true },
  ...(process.platform === 'linux' ? IN_A_WINDOW : []),
])(
  'ends in order on $how, with a report and the way to go on',
  async ({ end, isTold, ...ending }) => {
    const plan = {
      workflowName: 'Interrupted',
      questions: [],
      steps: [drafted({ id: 's1', label: 'Common', source: 'Click Common' })],
    }
    const { output, report } = await runProgram(
      ['steps.md'],
      () => plan,
      async (panel, program) => {
        await panel.getByText('Looking for "Common"').first().waitFor({ timeout: 60_000 })
        await end(program)
      },
      ending,
    )
    expect(report.status).toBe('stopped')
    if (!isTold) return
    expect(output).toContain('Stopping.')
    expect(output).toContain(`Go on later with: npm run author -- resume ${report.runId}`)
  },
  120_000,
)
