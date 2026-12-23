import type { Page } from 'playwright'
import type { Assistant } from '../ai/assistant.js'
import { AppDriver, DEFAULT_TIMING } from '../app/driver.js'
import type { Session } from '../browser/session.js'
import type { Config } from '../core/config.js'
import { HandedBack, RunControl } from '../core/control.js'
import type { Speed } from '../core/live.js'
import type { Ledger, StepRecord } from '../core/ledger.js'
import { reviewPlan, sampleValues } from '../core/plan.js'
import { AuthoringError, StoppedError } from '../core/types.js'
import { poll } from '../core/wait.js'
import { hostAllowed } from '../policy/gate.js'
import { DEFAULT_STUDIO_TIMING, StudioDriver } from '../studio/driver.js'
import { Author } from './author.js'
import type { Human } from './human.js'
import { previewAll } from './preview.js'
import { sameControl } from './target.js'
import { outcomeOf, RunState, type RunListener } from './state.js'

export interface RunOptions {
  config: Config
  ledger: Ledger
  procedure: string
  session: Session
  assistant: Assistant | null
  human: Human
  listener: RunListener
  signal: AbortSignal
  resume: boolean
  /** Without one, the run can be stopped by `signal` and by nothing else. */
  control?: RunControl
  speed?: () => Speed
  /** Shows the application to the person while the run goes on. */
  onPage?: (page: Page) => Promise<void>
}

export interface RunResult {
  status: 'finished' | 'stopped' | 'failed'
  problem: string | null
  advice: string | null
  workflowId: string | null
  records: StepRecord[]
  metrics: {
    wallSeconds: number
    activeSeconds: number
    retries: number
    questions: number
    blockedPublishes: number
  }
}

const SIGN_IN = 10 * 60_000

async function waitForApplication(page: Page, options: RunOptions): Promise<void> {
  const { config, human } = options
  const signal = options.control?.signal ?? options.signal
  const isReady = async () =>
    hostAllowed(page.url(), config.application.allowedHosts) &&
    !(await page
      .locator('input[type="password"]')
      .first()
      .isVisible()
      .catch(() => false))
  await page.waitForLoadState('domcontentloaded').catch(() => undefined)
  if (await poll(isReady, { timeout: 5_000, signal })) return
  human.tell('Sign in to the application in the browser window. The run goes on by itself.')
  if (!(await poll(isReady, { timeout: SIGN_IN, interval: 500, signal }))) {
    throw new AuthoringError(
      'The application did not open.',
      'Check "application.allowedHosts" and that you are signed in.',
    )
  }
}

/** Takes the application back to where a saved draft ends, by doing its steps once more. */
async function catchUp(run: RunState): Promise<number> {
  const { ledger, studio, app } = run.context
  const before = ledger.steps()
  const { steps } = ledger.plan
  const saved = steps.filter(({ id }) => {
    const record = before.get(id)
    return record?.order != null && ['saved', 'previewed'].includes(record.state)
  })
  if (saved.length === 0) return 0
  const stored = await studio.reopen(ledger.plan.workflowName)
  const kept = saved.filter((step, index) => stored.steps[index]?.name === step.name)
  if (kept.length !== saved.length) {
    throw new AuthoringError(
      'The draft in Studio no longer matches this run.',
      'Start a new run under another name.',
    )
  }
  for (let order = stored.steps.length; order > saved.length; order--) await studio.deleteStep(order)
  run.stored = stored

  for (const step of steps.slice(0, steps.indexOf(saved.at(-1)!) + 1)) {
    const record = before.get(step.id)
    if (record) run.records.set(step.id, record)
    if (!record || record.order === null || !saved.includes(step)) continue
    run.captured.push(step.id)
    const { hits } = record.selection ? await app.lookUp(record.selection) : { hits: [] }
    const hit = hits.find(({ result }) => result.chosenRendered && result.chosenId !== null)
    const info = hit && (await app.frames.call(hit.frame, 'describe', hit.result.chosenId!))
    if (!hit || !info || !sameControl(info, record.target)) {
      const answer = await run.ask({
        stepId: step.id,
        title: `"${step.label}" is not on the screen`,
        detail: 'Bring the application to where this step ends, then go on.',
        options: [
          { id: 'done', label: 'It is there now, go on' },
          { id: 'stop', label: 'Stop the run' },
        ],
      })
      if (answer === 'stop') throw new StoppedError()
      continue
    }
    if (!record.performed) continue
    if (info.expanded === true && step.action === 'click') continue
    if (!(await run.permit(step, { frame: hit.frame, info }))) continue
    await run.attempt(
      step.id,
      `"${step.name}" could not be carried out`,
      () => run.perform(step, { frame: hit.frame, info }),
      { byHand: true, retries: 0 },
    )
    run.assertInside(step)
  }
  return steps.indexOf(saved.at(-1)!) + 1
}

/** One whole run: from an approved plan to a checked draft. It never publishes. */
export async function runPlan(options: RunOptions): Promise<RunResult> {
  const { config, ledger, session, human, listener, procedure } = options
  const control = options.control ?? RunControl.from(options.signal)
  const { signal } = control
  const started = Date.now()
  const blocking = reviewPlan(ledger.plan, procedure).filter(problem => problem.blocking)
  if (blocking.length > 0) {
    throw new AuthoringError(
      `The plan is not ready:\n${blocking.map(({ problem }) => `  ${problem}`).join('\n')}`,
    )
  }

  let run: RunState | null = null
  let status: RunResult['status'] = 'finished'
  let problem: string | null = null
  let advice: string | null = null
  ledger.write({ type: 'run', event: options.resume ? 'resumed' : 'started' })
  try {
    listener.phase('Opening Studio')
    const studio = new StudioDriver(
      await session.openStudio(signal),
      {
        ...DEFAULT_STUDIO_TIMING,
        screen: config.timing.studioSeconds * 1000,
        save: config.timing.saveSeconds * 1000,
      },
      signal,
      control,
    )
    if (!(await poll(() => studio.isSignedIn(), { timeout: 5_000, signal }))) {
      human.tell('Sign in to Studio in its window. The run goes on by itself.')
    }
    await studio.waitForSignIn()
    await studio.chooseApplication(config.studio.application)
    const isApplication = (url: string) => hostAllowed(url, config.application.allowedHosts)
    const page = await studio.adoptHost(isApplication, tab => waitForApplication(tab, options))

    const app = new AppDriver(
      page,
      {
        profileId: config.application.profile,
        overrides: config.profiles,
        samples: sampleValues(ledger.plan),
      },
      {
        ...DEFAULT_TIMING,
        settle: config.timing.settleSeconds * 1000,
        quiet: config.timing.quietMilliseconds,
      },
      signal,
      {
        control,
        pointer: config.live.pointer,
        speed: options.speed ?? (() => config.live.speed),
        tell: event => run?.say(event),
      },
    )
    await app.start()
    await app.goto(config.application.startUrl)
    await options.onPage?.(page)
    run = new RunState({
      config,
      ledger,
      studio,
      app,
      assistant: options.assistant,
      human,
      signal,
      listener,
      control,
    })

    let from = 0
    if (options.resume) from = await catchUp(run)
    if (from === 0 && (await studio.nameIsTaken(ledger.plan.workflowName))) {
      throw new AuthoringError(
        `Studio already has a workflow named "${ledger.plan.workflowName}".`,
        'Give the plan another name. This tool never changes a workflow it did not make.',
      )
    }
    await new Author(run).all(ledger.plan.steps, from)
    if (run.captured.length > 0) await previewAll(run)
  } catch (error) {
    if (signal.aborted || error instanceof StoppedError) status = 'stopped'
    else if (error instanceof HandedBack) {
      status = 'failed'
      problem = 'The application was in your hands while the run was being set up.'
      advice = 'Resume the run.'
    } else if (error instanceof AuthoringError) {
      status = 'failed'
      problem = error.message
      advice = error.advice ?? null
    } else {
      status = 'failed'
      problem = error instanceof Error ? error.message.split('\n')[0]! : String(error)
    }
  }

  const records = ledger.plan.steps.map(({ id }) => run?.record(id)).filter(record => record !== undefined)
  for (const record of records) {
    const captureOnly = run?.work.get(record.stepId)?.captureOnly ?? !record.performed
    run!.update(record.stepId, { outcome: outcomeOf(record, captureOnly) })
  }
  ledger.write({
    type: 'run',
    event: status === 'finished' ? 'finished' : 'stopped',
    ...(problem ? { detail: problem } : {}),
  })
  const wall = Date.now() - started
  return {
    status,
    problem,
    advice,
    workflowId: run?.stored?.id ?? null,
    records,
    metrics: {
      wallSeconds: Math.round(wall / 1000),
      activeSeconds: Math.round((wall - (run?.waited ?? 0)) / 1000),
      retries: records.reduce((sum, { retries }) => sum + retries, 0),
      questions: run?.questions ?? 0,
      blockedPublishes: session.blockedPublishes(),
    },
  }
}
