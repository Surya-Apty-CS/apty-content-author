import type { Page } from 'playwright'
import { remembering, type Assistant } from '../ai/assistant.js'
import { AppDriver, DEFAULT_TIMING } from '../app/driver.js'
import type { Session } from '../browser/session.js'
import type { Config } from '../core/config.js'
import { HandedBack, RunControl } from '../core/control.js'
import type { Speed } from '../core/live.js'
import type { Ledger, StepRecord } from '../core/ledger.js'
import { isDrawn, reviewPlan, sampleValues, type PlanStep } from '../core/plan.js'
import { describeSettings } from '../core/settings.js'
import { AuthoringError, StoppedError } from '../core/types.js'
import { chooseTrigger } from '../checker/trigger.js'
import { StudioDriver } from '../studio/driver.js'
import type { StoredStep } from '../studio/stored.js'
import { Author } from './author.js'
import { connect } from './connect.js'
import type { Conversation } from './corrections.js'
import type { Human, HumanQuestion } from './human.js'
import { previewAll } from './preview.js'
import { sameControl } from './target.js'
import { outcomeOf, RunState, settingsOf, type RunListener } from './state.js'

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
  /** What a person types while the run goes on. */
  conversation?: Conversation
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
  studioVersion: string
}

/**
 * What Studio stored and this run did not get to note before it was stopped: steps at the end, and messages or
 * branches anywhere. Null when the draft is not the one this run left.
 */
export function notYetNoted(
  stored: readonly StoredStep[],
  saved: ReadonlyArray<Pick<PlanStep, 'action' | 'name'>>,
): StoredStep[] | null {
  const extra: StoredStep[] = []
  let next = 0
  for (const found of stored) {
    const wanted = saved[next]
    // Studio gives a branch a name of its own.
    const isWanted =
      wanted?.action === 'branch'
        ? found.kind === 'branch'
        : found.kind !== 'branch' && found.name === wanted?.name
    if (isWanted) next++
    else if (!wanted || found.kind !== 'control') extra.push(found)
    else return null
  }
  return next === saved.length ? extra : null
}

/**
 * Takes the application back to where a saved draft ends, by doing its steps once more. Returns the steps that
 * are done with.
 */
async function catchUp(run: RunState): Promise<Set<string>> {
  const { ledger, studio, app } = run.context
  const before = ledger.steps()
  const { steps } = ledger.plan
  const saved = steps.filter(({ id }) => {
    const record = before.get(id)
    return record?.order != null && ['saved', 'previewed'].includes(record.state)
  })
  if (saved.length === 0) return new Set()
  const stored = await studio.reopen(ledger.plan.workflowName)
  const extra = notYetNoted(stored.steps, saved)
  if (!extra) {
    throw new AuthoringError(
      'The draft in Studio no longer matches this run.',
      'Start a new run under another name.',
    )
  }
  const branches = stored.steps.filter(({ kind }) => kind === 'branch')
  // From the last one up, so that the numbers of the others stay right.
  for (const step of extra.toReversed())
    await (step.kind === 'branch'
      ? studio.deleteBranch(branches.indexOf(step) + 1)
      : studio.deleteStep(step.order))
  run.stored = extra.length > 0 ? await studio.save(ledger.plan.workflowName) : stored

  const settled = steps.slice(0, steps.indexOf(saved.at(-1)!) + 1)
  for (const step of settled) {
    const record = before.get(step.id)
    if (record) run.records.set(step.id, record)
    if (!record || record.order === null || !saved.includes(step)) continue
    run.captured.push(step.id)
    if (isDrawn(step)) continue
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
    const target = { frame: hit.frame, info }
    const permitted = await run.permit(step, target)
    // With this, the step can still be corrected.
    run.work.set(step.id, {
      step,
      target,
      proof: null,
      settings: settingsOf(step, record.trigger ?? chooseTrigger(step.action, info, null)),
      captureOnly: !permitted,
      events: null,
    })
    if (!permitted) {
      const answer = await run.ask({
        stepId: step.id,
        title: `"${step.label}" was pressed once and is not pressed again`,
        detail: 'Bring the application to the screen that follows it, then go on.',
        options: [
          { id: 'done', label: 'It is there now, go on' },
          { id: 'stop', label: 'Stop the run' },
        ],
      })
      if (answer === 'stop') throw new StoppedError()
      continue
    }
    await run.attempt(step.id, `"${step.name}" could not be carried out`, () => run.perform(step, target), {
      byHand: true,
      retries: 0,
    })
    run.assertInside(step)
  }
  // A message or branch is put in last, so one that is not saved yet can stand among steps that are.
  const isDone = (id: string) => run.captured.includes(id) || run.record(id).state === 'blocked'
  return new Set(settled.filter(step => !isDrawn(step) || isDone(step.id)).map(({ id }) => id))
}

/** For a wish, nobody has seen the finished steps yet: the outline was a guess at what the screens showed. */
async function approveSteps(run: RunState): Promise<void> {
  const { ledger } = run.context
  const list = ledger.plan.steps
    .filter(({ id }) => run.captured.includes(id))
    .map(({ name, text, origin, settings }, index) => {
      const added = origin === 'screen' ? ' (added on the way)' : ''
      const look = describeSettings(settings)
      return `${index + 1}. ${name}${added}: ${text}${look ? ` [${look}]` : ''}`
    })
  const question: HumanQuestion = {
    stepId: null,
    title: 'Are these the right steps?',
    detail: `${list.join('\n')}\n\nType what should be different, or let me play it back.`,
    options: [
      { id: 'go', label: 'Yes, play it back' },
      { id: 'stop', label: 'Stop the run' },
    ],
  }
  // Something typed goes first. The changed list is shown again after it.
  if ((await run.ask(question, true)) === 'stop') throw new StoppedError()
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
    const { studio, page } = await connect({ config, session, human, signal, control }, StudioDriver)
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
      assistant: options.assistant && remembering(options.assistant),
      human,
      signal,
      listener,
      control,
      ...(options.conversation ? { conversation: options.conversation } : {}),
    })
    const state = run
    options.conversation?.attach({
      plan: () => ledger.plan,
      currentId: () => state.currentId,
      canSkip: () => state.isAuthoring,
    })

    const handled = options.resume ? await catchUp(run) : new Set<string>()
    if (handled.size === 0 && (await studio.nameIsTaken(ledger.plan.workflowName))) {
      throw new AuthoringError(
        `Studio already has a workflow named "${ledger.plan.workflowName}".`,
        'Give the plan another name. This tool never changes a workflow it did not make.',
      )
    }
    const author = new Author(run, handled)
    do {
      await author.all()
      if (run.captured.length === 0) break
      if (ledger.plan.basis === 'wish') await approveSteps(run)
      // A correction can add steps, so the authoring goes on before anything is played.
    } while (options.conversation?.isWaiting || (await previewAll(run)) === 'corrected')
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
    studioVersion: session.studioVersion,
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
