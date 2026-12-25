#!/usr/bin/env node
import { spawn } from 'node:child_process'
import { existsSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { createInterface } from 'node:readline/promises'
import { parseArgs } from 'node:util'
import { createAssistant, type AiCallRecord, type Assistant } from './ai/assistant.js'
import { createProvider } from './ai/index.js'
import { AppDriver } from './app/driver.js'
import { DEFAULT_TIMING } from './app/screen.js'
import { streamPicture } from './app/picture.js'
import { startSession } from './browser/session.js'
import { lastingProblems } from './checker/selection.js'
import { loadConfig, parseConfig, readJson, type Config } from './core/config.js'
import { Ledger } from './core/ledger.js'
import { PlanSchema, type Plan } from './core/plan.js'
import { withStyle } from './core/settings.js'
import { SPEEDS } from './core/live.js'
import { cleanWish, readProcedure } from './core/procedure.js'
import { explainRules, NO_RULES, withRules, type HouseRules } from './core/rules.js'
import { AuthoringError, StoppedError } from './core/types.js'
import { DOCUMENTS } from './documents/index.js'
import { connect } from './orchestrator/connect.js'
import { Conversation } from './orchestrator/corrections.js'
import { openRules } from './orchestrator/house-rules.js'
import { nobody } from './orchestrator/human.js'
import { Reading } from './orchestrator/reading.js'
import { runPlan } from './orchestrator/run.js'
import { survey } from './orchestrator/survey.js'
import { startPanel, type Panel } from './panel/server.js'
import type { Request } from './panel/state.js'
import { renderHtml, writeReport } from './report/page.js'
import { buildReport, headline, TOOL_VERSION } from './report/report.js'
import { setUp } from './setup.js'
import { StudioDriver } from './studio/driver.js'
import { choose, withTerminal, type Terminal } from './terminal.js'

const HELP = `Turns a procedure or a wish into a checked draft workflow in Apty Studio 5.x

  npm run author -- init                          Set it up: a few questions, and each answer is checked
  npm run author -- doctor                        Check the settings, the AI, the browser and Studio
  npm run author -- doctor --live                 Walk through Studio on your application, without saving
  npm run author -- models                        List the models your AI provider offers
  npm run author -- run                           Upload a document in the panel, and watch it being clicked and recorded
  npm run author -- run document.docx             The same with a document you name here
  npm run author -- run --wish "what to show"     The same from one sentence; steps are found on the way
  npm run author -- run --plan plan.json document Build from a plan you have
  npm run author -- resume <run>                  Go on with a run that was stopped
  npm run author -- inspect                       List what can be read on each screen of the application

A document can be ${DOCUMENTS.join(', ')}.
What should count for every step goes under "Your rules" in the panel.

  --config <file>   Settings file (default: author.config.json)
  --check           Show the steps before the work begins, to look through and change them
  --speed <speed>   watch, normal or fast (default: "live.speed" in the settings)
  --no-open         Do not open the panel in your browser
  --version         Show the version
`

const print = (text: string): void => void process.stdout.write(`${text}\n`)

function describeError(error: unknown): string {
  if (error instanceof StoppedError) return 'Stopped.'
  if (error instanceof AuthoringError) return [error.message, error.advice].filter(Boolean).join('\n')
  return error instanceof Error ? (error.stack ?? error.message) : String(error)
}

function printError(error: unknown): void {
  print(describeError(error))
  process.exitCode = 1
}

/** Once the terminal window is closed, nobody is left to press anything. */
const windowClosed = new AbortController()

/** Ctrl+C is an answer, too: whoever presses it here wants to be done. */
async function pressEnter(text: string): Promise<void> {
  const { signal } = windowClosed
  if (!process.stdin.isTTY || signal.aborted) return
  const terminal = createInterface({ input: process.stdin, output: process.stdout })
  try {
    await Promise.race([
      terminal.question(text),
      new Promise<void>(resolve => terminal.once('SIGINT', resolve)),
      new Promise<void>(resolve => signal.addEventListener('abort', () => resolve(), { once: true })),
    ])
  } finally {
    terminal.close()
  }
}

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

async function withPanel(
  config: Config,
  open: boolean,
  work: (panel: Panel) => Promise<void>,
): Promise<void> {
  const { speed, pointer } = config.live
  const panel = await startPanel({
    speed,
    drawsPointer: pointer === 'panel',
    onError: error => print(describeError(error)),
  })
  print(`Panel: ${panel.url}`)
  if (config.ai.baseUrl) print(`The AI is asked at ${new URL(config.ai.baseUrl).host}.`)
  if (open) openInBrowser(panel.openingUrl)
  // Like the Stop button: what is under way is finished first, because it can be a save in Studio.
  let interruptedAt = -Infinity
  const onInterrupt = (ending: NodeJS.Signals): void => {
    if (ending === 'SIGHUP') windowClosed.abort()
    if (panel.signal.aborted) {
      // The shell and npm pass a signal on, so it can come twice without anybody asking twice.
      if (ending === 'SIGHUP' || performance.now() - interruptedAt < 1_000) return
      process.exit(130)
    }
    interruptedAt = performance.now()
    print('Stopping. Press Ctrl+C once more to end at once.')
    panel.control.stop()
  }
  // A closed window takes no more text, and the report still has to be written.
  process.stdout.on('error', () => windowClosed.abort())
  const endings = ['SIGINT', 'SIGTERM', 'SIGHUP'] as const
  for (const ending of endings) process.on(ending, onInterrupt)
  try {
    await work(panel)
  } catch (caught) {
    const error = panel.signal.aborted ? new StoppedError() : caught
    printError(error)
    panel.fail(
      error instanceof Error ? error.message : String(error),
      error instanceof AuthoringError ? error.advice : null,
    )
  } finally {
    await pressEnter('Press Enter to close the panel. ')
    for (const ending of endings) process.off(ending, onInterrupt)
    // The AI can still be reading when Studio did not open.
    panel.control.stop()
    await panel.close()
  }
}

/** Keeps what the AI was asked until there is a run to note it in. */
function openAiLog(): { record: (call: AiCallRecord) => void; keepIn: (ledger: Ledger) => void } {
  const early: AiCallRecord[] = []
  let ledger: Ledger | null = null
  return {
    record: call => (ledger ? ledger.recordAi(call) : void early.push(call)),
    keepIn(given) {
      ledger = given
      for (const call of early.splice(0)) given.recordAi(call)
    },
  }
}

/** What a run starts from. With `reading`, more steps come while the first ones are made. */
interface Task {
  ledger: Ledger
  reading?: Reading
}

interface BuildOptions {
  assistant: Assistant
  /** Goes on while Studio opens, so that nobody waits for one after the other. */
  task: Promise<Task>
  resume?: boolean
  checksSteps?: boolean
}

async function build(
  config: Config,
  panel: Panel,
  { assistant, task, resume = false, checksSteps = false }: BuildOptions,
): Promise<void> {
  // Whoever waits for it below hears of it. Until then it is nobody's fault that nobody does.
  task.catch(() => undefined)
  const session = await startSession({
    ...config.browser,
    extensionPath: config.studio.extensionPath,
    survivesInterrupt: true,
  })
  try {
    const { signal, control } = panel
    const connection = connect({ config, session, human: panel, signal, control }, StudioDriver)
    // Without Studio there is no use in reading on.
    const { ledger, reading } = await Promise.race([task, connection.then(() => task)])
    const { listener } = panel
    listener.plan?.(ledger.plan)
    // The run shows its own plan as soon as it works on it.
    reading?.watch(plan => listener.plan?.(plan))
    void connection.then(() => reading?.watch(null)).catch(() => undefined)
    // Said now, because nobody knows what may still go wrong.
    print(`Run ${ledger.runId}. If it ends early, go on with: npm run author -- resume ${ledger.runId}`)
    const conversation = new Conversation(panel.control, () => assistant)
    panel.converse(text => conversation.say(text), true)
    const result = await runPlan({
      config,
      ledger,
      procedure: ledger.procedure,
      session,
      connection,
      ...(reading ? { reading } : {}),
      checksSteps,
      assistant,
      control,
      conversation,
      speed: () => panel.speed(),
      onPage: async page => {
        // The run does not depend on the picture.
        if (config.live.picture) await streamPicture(page, jpeg => panel.picture(jpeg)).catch(() => undefined)
      },
      human: panel,
      listener,
      signal,
      resume,
    })
    const report = buildReport(ledger.plan, ledger, result)
    const path = writeReport(ledger, report)
    const { problem, advice, workflowId } = result
    panel.finish(
      { headline: headline(report), problem, advice, hasDraft: workflowId !== null },
      renderHtml(report),
    )
    print(`${headline(report)}\nReport: ${path}`)
    if (result.problem) print(`${result.problem} ${result.advice ?? ''}`)
    if (result.status !== 'finished') print(`Go on later with: npm run author -- resume ${ledger.runId}`)
    if (result.status !== 'finished' || report.counts['NEEDS YOU'] > 0) process.exitCode = 1
    // The browser stays until the panel is closed, so that the draft can be looked at in Studio.
    await pressEnter('Press Enter to close the browser. ')
  } finally {
    await session.close()
  }
}

function readPlan(path: string, config: Config): Plan {
  const raw = readJson(path) as Plan | null
  const isList = Array.isArray(raw?.steps) && raw.steps.every(step => typeof step === 'object' && step)
  const parsed = PlanSchema.safeParse(isList ? withStyle(raw!, config.steps) : raw)
  if (parsed.success) return parsed.data
  const problems = parsed.error.issues.map(issue => `  ${issue.path.join('.') || 'file'}: ${issue.message}`)
  throw new AuthoringError(`The plan file has problems:\n${problems.join('\n')}`)
}

/** How the AI turns a request into steps. */
const drafter =
  (assistant: Assistant, config: Config, { basis, text }: Omit<Request, 'check'>) =>
  (rules: HouseRules, onPart?: (plan: Plan) => void): Promise<Plan> => {
    const draft = (basis === 'wish' && assistant.outline) || assistant.plan
    return draft(text, config.studio.application || 'not named yet', rules, onPart)
  }

async function run(
  config: Config,
  given: { procedurePath?: string; planPath?: string; wish?: string },
  { open, check }: { open: boolean; check: boolean },
): Promise<void> {
  const { procedurePath, planPath } = given
  let asked: Request | null = null
  if (given.wish !== undefined) asked = { basis: 'wish', text: cleanWish(given.wish), check }
  else if (procedurePath) asked = { basis: 'procedure', text: await readProcedure(procedurePath), check }
  await withPanel(config, open, async panel => {
    const log = openAiLog()
    const assistant = createAssistant(createProvider(config.ai), panel.signal, log.record, config.steps)
    const desk = openRules(config, assistant)
    panel.offerRules(desk)
    const request = asked ?? (await panel.request(check))
    panel.begin(request)
    const { text } = request
    const draft = planPath
      ? async (rules: HouseRules) => withRules(readPlan(planPath, config), rules, config.steps)
      : drafter(assistant, config, request)
    const started = (plan: Plan): Ledger => {
      const ledger = Ledger.create(config.runsDir, plan, text)
      log.keepIn(ledger)
      return ledger
    }
    const prepare = async (): Promise<Task> => {
      const rules = await desk.read()
      for (const { line, says } of explainRules(rules).filter(({ isUsed }) => !isUsed))
        panel.tell(`This rule of yours does not count: "${line}". ${says}`)
      if (request.check) return { ledger: started(await panel.approve(await draft(rules), text)) }
      const reading = new Reading(onPart => draft(rules, onPart), text)
      return { ledger: started(await reading.take()), reading }
    }
    const task = prepare()
    // Whoever wants to look through the steps does so in peace, before anything opens.
    if (request.check) await task
    await build(config, panel, { assistant, task, checksSteps: request.check })
  })
}

async function resume(config: Config, runId: string, open: boolean): Promise<void> {
  const ledger = Ledger.open(config.runsDir, runId)
  const { plan, procedure, isHalfRead } = ledger
  await withPanel(config, open, async panel => {
    panel.resume(plan, procedure)
    const log = openAiLog()
    log.keepIn(ledger)
    const assistant = createAssistant(createProvider(config.ai), panel.signal, log.record, config.steps)
    const draft = drafter(assistant, config, { basis: plan.basis ?? 'procedure', text: procedure })
    const task: Task = { ledger }
    if (isHalfRead)
      task.reading = new Reading(
        onPart => draft(plan.rules ?? NO_RULES, onPart),
        procedure,
        // A run of an earlier version did not note it. What was added on the way is not in the text.
        plan.read ?? plan.steps.filter(({ origin }) => origin === 'procedure' || origin === 'wish'),
      )
    await build(config, panel, { assistant, task: Promise.resolve(task), resume: true })
  })
}

async function init(path: string, terminal: Terminal): Promise<void> {
  const settings = await setUp(terminal, {
    folder: dirname(path),
    env: process.env,
    models: (ai, signal) =>
      createProvider({ ...ai, model: '', baseUrl: null, timeoutSeconds: 60 }).models(signal),
  })
  parseConfig(settings, dirname(path))
  writeFileSync(path, `${JSON.stringify(settings, null, 2)}\n`)
  print(
    [
      `Your settings are in ${path}.`,
      'Next, check them on your application. Nothing is saved:  npm run author -- doctor --live',
      'Then build your first workflow:                          npm run author -- run',
    ].join('\n'),
  )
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
      throw new AuthoringError(
        `"${config.ai.model}" is not among its models.`,
        'Run "npm run author -- models".',
      )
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

/** Finds out before a run whether this version of Studio still has everything the tool works with. */
async function doctorLive(config: Config, terminal: Terminal): Promise<void> {
  const session = await startSession({
    ...config.browser,
    extensionPath: config.studio.extensionPath,
    survivesInterrupt: true,
  })
  try {
    const { studioVersion, sightings, problem, stoppedWrites } = await survey(
      config,
      session,
      {
        tell: print,
        ask: (question, until) =>
          process.stdin.isTTY ? choose(terminal, question, until) : nobody.ask(question, until),
      },
      terminal.signal,
    )
    const missing = sightings.filter(({ seen }) => !seen)
    for (const { place, what } of missing) print(`MISSING  ${place}: ${what}`)
    if (problem) print(`The walk ended early. ${problem}`)
    if (stoppedWrites > 0) print(`${stoppedWrites} attempts to change a workflow were stopped.`)
    print(
      `Studio ${studioVersion}: ${sightings.length - missing.length} of ${sightings.length} things are where they belong. Nothing was saved.`,
    )
    if (missing.length > 0 || problem || stoppedWrites > 0) process.exitCode = 1
  } finally {
    await session.close()
  }
}

/** Read only: a person moves through the application, and each screen is described as the tool sees it. */
async function inspect(config: Config, { ask, signal }: Terminal): Promise<void> {
  const session = await startSession({
    ...config.browser,
    extensionPath: config.studio.extensionPath,
    survivesInterrupt: true,
  })
  try {
    const page = await session.context.newPage()
    const app = new AppDriver(
      page,
      { profileId: config.application.profile, overrides: config.profiles, samples: [] },
      { ...DEFAULT_TIMING, settle: config.timing.settleSeconds * 1000 },
      signal,
    )
    await app.start()
    await page.goto(config.application.startUrl)
    for (;;) {
      const answer = await ask('Go to a screen in the browser, then press Enter to list it (q to end): ')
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
    await session.close()
  }
}

async function main(): Promise<void> {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      config: { type: 'string', default: 'author.config.json' },
      plan: { type: 'string' },
      wish: { type: 'string' },
      speed: { type: 'string' },
      live: { type: 'boolean', default: false },
      check: { type: 'boolean', default: false },
      'no-open': { type: 'boolean', default: false },
      help: { type: 'boolean', short: 'h', default: false },
      version: { type: 'boolean', default: false },
    },
  })
  const [command, argument] = positionals
  if (values.version) return print(TOOL_VERSION)
  if (values.help || !command) return print(HELP)
  const path = resolve(values.config)
  if (command === 'init') {
    if (existsSync(path)) throw new AuthoringError(`${path} exists already.`)
    return withTerminal(terminal => init(path, terminal))
  }
  const config = loadConfig(path)
  if (values.speed) {
    const speed = SPEEDS.find(name => name === values.speed)
    if (!speed) throw new AuthoringError(`There is no speed "${values.speed}".`, `Use ${SPEEDS.join(', ')}.`)
    config.live.speed = speed
  }
  const open = !values['no-open']
  switch (command) {
    case 'doctor':
      return values.live ? withTerminal(terminal => doctorLive(config, terminal)) : doctor(config)
    case 'models':
      return print((await createProvider(config.ai).models(AbortSignal.timeout(60_000))).join('\n'))
    case 'run':
      if (values.plan && !argument) throw new AuthoringError('Give the procedure along with the plan.')
      if (values.wish !== undefined && argument)
        throw new AuthoringError('Give a wish or a procedure, not both.')
      return run(
        config,
        {
          ...(argument ? { procedurePath: argument } : {}),
          ...(values.plan ? { planPath: values.plan } : {}),
          ...(values.wish === undefined ? {} : { wish: values.wish }),
        },
        { open, check: values.check },
      )
    case 'resume': {
      if (!argument) throw new AuthoringError('Name the run to go on with.')
      return resume(config, argument, open)
    }
    case 'inspect':
      return withTerminal(terminal => inspect(config, terminal))
    default:
      throw new AuthoringError(`There is no command "${command}".`, 'Run "npm run author -- --help".')
  }
}

main().catch(printError)
