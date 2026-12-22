#!/usr/bin/env node
import { spawn } from 'node:child_process'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { createInterface } from 'node:readline/promises'
import { parseArgs } from 'node:util'
import { createAssistant, type AiCallRecord } from './ai/assistant.js'
import { createProvider } from './ai/index.js'
import { AppDriver, DEFAULT_TIMING } from './app/driver.js'
import { startSession } from './browser/session.js'
import { lastingProblems } from './checker/selection.js'
import { loadConfig, type Config } from './core/config.js'
import { Ledger } from './core/ledger.js'
import { PlanSchema, type Plan } from './core/plan.js'
import { readProcedure } from './core/procedure.js'
import { AuthoringError, StoppedError } from './core/types.js'
import { runPlan } from './orchestrator/run.js'
import { startPanel, type Panel } from './panel/server.js'
import { buildReport, headline, renderHtml, writeReport } from './report/report.js'

const HELP = `apty-author: turns a written procedure into a checked draft workflow in Apty Studio 5.x

  apty-author init                         Write an example settings file
  apty-author doctor                       Check the settings, the AI, the browser and Studio
  apty-author models                       List the models your AI provider offers
  apty-author run [procedure]              Plan, approve and build (.txt, .md, .docx or .pdf)
  apty-author run --plan plan.json procedure
                                           Build from a plan you already have; you still approve it
  apty-author resume <run>                 Go on with a run that was stopped
  apty-author inspect                      Open the application and list what can be read on each screen

  --config <file>   Settings file (default: author.config.json)
  --no-open         Do not open the panel in your browser
`

const EXAMPLE = {
  ai: { provider: 'anthropic', model: 'PUT-A-MODEL-HERE', apiKeyEnv: 'ANTHROPIC_API_KEY' },
  studio: { extensionPath: './studio-5', application: 'Name as shown in Studio' },
  application: {
    startUrl: 'https://test-system.example.com/',
    allowedHosts: ['test-system.example.com'],
    profile: null,
    testSystem: false,
  },
}

const print = (text: string): void => void process.stdout.write(`${text}\n`)

function openInBrowser(url: string): void {
  const [command, args] =
    process.platform === 'darwin'
      ? ['open', [url]]
      : process.platform === 'win32'
        ? ['rundll32', ['url.dll,FileProtocolHandler', url]]
        : ['xdg-open', [url]]
  spawn(command as string, args as string[], { stdio: 'ignore', detached: true })
    .on('error', () => undefined)
    .unref()
}

async function withPanel(open: boolean, work: (panel: Panel) => Promise<void>): Promise<void> {
  const panel = await startPanel()
  print(`Panel: ${panel.url}`)
  if (open) openInBrowser(panel.openingUrl)
  try {
    await work(panel)
  } catch (caught) {
    const error = panel.signal.aborted ? new StoppedError() : caught
    panel.fail(error instanceof Error ? error.message : String(error))
    throw error
  } finally {
    const terminal = createInterface({ input: process.stdin, output: process.stdout })
    if (process.stdin.isTTY) await terminal.question('Press Enter to close the panel. ')
    terminal.close()
    await panel.close()
  }
}

async function build(config: Config, panel: Panel, ledger: Ledger, resume: boolean): Promise<void> {
  const provider = createProvider(config.ai)
  const session = await startSession({ ...config.browser, extensionPath: config.studio.extensionPath })
  try {
    const result = await runPlan({
      config,
      ledger,
      procedure: readFileSync(join(ledger.folder, 'procedure.txt'), 'utf8'),
      session,
      assistant: createAssistant(provider, panel.signal, call => ledger.recordAi(call)),
      human: panel,
      listener: panel.listener,
      signal: panel.signal,
      resume,
    })
    const report = buildReport(ledger.plan, ledger, result)
    const path = writeReport(ledger, report)
    panel.finish(headline(report), renderHtml(report))
    print(`${headline(report)}\nReport: ${path}`)
    if (result.problem) print(`${result.problem} ${result.advice ?? ''}`)
    if (result.status !== 'finished') print(`Go on later with: apty-author resume ${ledger.runId}`)
    if (result.status !== 'finished' || report.counts['NEEDS YOU'] > 0) process.exitCode = 1
    // The browser stays until the panel is closed, so that the draft can be looked at in Studio.
    if (process.stdin.isTTY) {
      const terminal = createInterface({ input: process.stdin, output: process.stdout })
      await terminal.question('Press Enter to close the browser. ')
      terminal.close()
    }
  } finally {
    await session.close()
  }
}

async function run(
  config: Config,
  procedurePath: string | undefined,
  planPath: string | undefined,
  open: boolean,
): Promise<void> {
  await withPanel(open, async panel => {
    const procedure = procedurePath ? await readProcedure(procedurePath) : await panel.procedure()
    panel.planning(procedure)
    const calls: AiCallRecord[] = []
    let plan: Plan
    if (planPath) plan = PlanSchema.parse(JSON.parse(readFileSync(planPath, 'utf8')))
    else {
      const assistant = createAssistant(createProvider(config.ai), panel.signal, call => calls.push(call))
      plan = await assistant.plan(procedure, config.studio.application)
    }
    const approved = await panel.approve(plan, procedure)
    const ledger = Ledger.create(config.runsDir, approved, procedure)
    for (const call of calls) ledger.recordAi(call)
    await build(config, panel, ledger, false)
  })
}

async function doctor(config: Config): Promise<void> {
  let failed = false
  const check = async (name: string, action: () => Promise<string>): Promise<void> => {
    try {
      print(`ok    ${name}: ${await action()}`)
    } catch (error) {
      failed = true
      const advice = error instanceof AuthoringError ? (error.advice ?? '') : ''
      print(
        `FAIL  ${name}: ${error instanceof Error ? error.message.split('\n')[0] : String(error)} ${advice}`,
      )
    }
  }
  const signal = AbortSignal.timeout(60_000)
  await check('AI', async () => {
    const models = await createProvider(config.ai).models(signal)
    if (!models.includes(config.ai.model))
      throw new AuthoringError(`"${config.ai.model}" is not among its models.`, 'Run "apty-author models".')
    return `${config.ai.provider} answers and has the model`
  })
  await check('Browser and Studio', async () => {
    const session = await startSession({
      ...config.browser,
      headless: true,
      extensionPath: config.studio.extensionPath,
    })
    try {
      await session.openStudio(signal)
      return 'Studio opens'
    } finally {
      await session.close()
    }
  })
  if (failed) process.exitCode = 1
}

/** Read only: a person moves through the application, and each screen is described as the tool sees it. */
async function inspect(config: Config): Promise<void> {
  const session = await startSession({ ...config.browser, extensionPath: config.studio.extensionPath })
  const terminal = createInterface({ input: process.stdin, output: process.stdout })
  try {
    const page = await session.context.newPage()
    const app = new AppDriver(
      page,
      { profileId: config.application.profile, overrides: config.profiles, samples: [] },
      { ...DEFAULT_TIMING, settle: config.timing.settleSeconds * 1000 },
      new AbortController().signal,
    )
    await app.start()
    await page.goto(config.application.startUrl)
    for (;;) {
      const answer = await terminal.question(
        'Go to a screen in the browser, then press Enter to list it (q to end): ',
      )
      if (answer.trim() === 'q') return
      await app.settle()
      const { frames } = await app.screen()
      for (const { frame, summary } of frames) {
        print(
          `\n${app.label(frame)}: ${summary.profileId}, screen ${summary.screenToken ?? '-'}, "${summary.heading}", ${summary.elementsSeen} elements, ${summary.shadowRoots} shadow roots (${summary.closedShadowRoots} closed)`,
        )
      }
      for (const target of await app.inventory()) {
        const { info } = target
        const [best] = await app.proposals(target)
        const problems = best ? await lastingProblems(app, target, best.selector) : []
        const verdict = info.behindClosedShadow
          ? 'OUT OF REACH'
          : !best
            ? 'NO SELECTOR'
            : problems.length > 0
              ? 'MAY CHANGE'
              : 'ok'
        print(
          `${verdict.padEnd(13)}${info.kind.padEnd(10)}"${info.label}"${info.menuPath.length > 0 ? ` under ${info.menuPath.join(' > ')}` : ''}  ${best?.selector ?? ''}`,
        )
      }
    }
  } finally {
    terminal.close()
    await session.close()
  }
}

async function main(): Promise<void> {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      config: { type: 'string', default: 'author.config.json' },
      plan: { type: 'string' },
      'no-open': { type: 'boolean', default: false },
      help: { type: 'boolean', short: 'h', default: false },
    },
  })
  const [command, argument] = positionals
  if (values.help || !command) return print(HELP)
  const path = resolve(values.config)
  if (command === 'init') {
    if (existsSync(path)) throw new AuthoringError(`${path} exists already.`)
    writeFileSync(path, `${JSON.stringify(EXAMPLE, null, 2)}\n`)
    return print(`Wrote ${path}. Fill it in, then run "apty-author doctor".`)
  }
  const config = loadConfig(path)
  const open = !values['no-open']
  switch (command) {
    case 'doctor':
      return doctor(config)
    case 'models':
      return print((await createProvider(config.ai).models(AbortSignal.timeout(60_000))).join('\n'))
    case 'run':
      if (values.plan && !argument) throw new AuthoringError('Give the procedure along with the plan.')
      return run(config, argument, values.plan, open)
    case 'resume': {
      if (!argument) throw new AuthoringError('Name the run to go on with.')
      const ledger = Ledger.open(config.runsDir, argument)
      return withPanel(open, async panel => {
        const procedure = readFileSync(join(ledger.folder, 'procedure.txt'), 'utf8')
        panel.resume(ledger.plan, procedure)
        await build(config, panel, ledger, true)
      })
    }
    case 'inspect':
      return inspect(config)
    default:
      throw new AuthoringError(`There is no command "${command}".`, 'Run "apty-author --help".')
  }
}

main().catch((error: unknown) => {
  if (error instanceof StoppedError) print('Stopped.')
  else if (error instanceof AuthoringError) print([error.message, error.advice].filter(Boolean).join('\n'))
  else print(error instanceof Error ? (error.stack ?? error.message) : String(error))
  process.exitCode = 1
})
