import type { Page } from 'playwright'
import { remembering, type Assistant } from '../ai/assistant.js'
import { AppDriver } from '../app/driver.js'
import { DEFAULT_TIMING } from '../app/screen.js'
import type { Session } from '../browser/session.js'
import type { Config } from '../core/config.js'
import { HandedBack, RunControl } from '../core/control.js'
import type { Speed } from '../core/live.js'
import type { Ledger, StepRecord } from '../core/ledger.js'
import { reviewPlan, sampleValues } from '../core/plan.js'
import { describeSettings } from '../core/settings.js'
import { AuthoringError, StoppedError } from '../core/types.js'
import { StudioDriver } from '../studio/driver.js'
import { Author } from './author.js'
import { connect } from './connect.js'
import type { Conversation } from './corrections.js'
import type { Human, HumanQuestion } from './human.js'
import { addEntryRules } from './commit.js'
import { previewAll } from './preview.js'
import type { Reading } from './reading.js'
import { catchUp } from './resume.js'
import { productOf, StartScreen } from './start.js'
import { firstLine, outcomeOf, RunState } from './state.js'
import type { RunListener } from './records.js'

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
  /** Studio and the application, if they are being opened already. */
  connection?: ReturnType<typeof connect>
  /** Where the steps after the first ones come from, while the text is still being read. */
  reading?: Reading
  /** Whether a person wants to see what was made of a wish before it is played. */
  checksSteps?: boolean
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

/** Studio finds a workflow by its name, so this run needs one that nobody else has. */
async function assertNameIsFree(run: RunState): Promise<void> {
  const { ledger, studio } = run.context
  const { workflowName } = ledger.plan
  const isTaken = await studio.nameIsTaken(workflowName)
  if (isTaken) {
    const wasSaving = ledger.entries().some(({ type }) => type === 'saving')
    throw new AuthoringError(
      `Studio already has a workflow named "${workflowName}".`,
      wasSaving
        ? 'It can be from this run, which was stopped during its first save. If so, delete that draft in Studio, then resume.'
        : 'Give the plan another name. This tool never changes a workflow it did not make.',
    )
  }
  if (isTaken !== null) return
  const answer = await run.ask({
    stepId: null,
    title: `Is there a workflow named "${workflowName}" in Studio already?`,
    detail: "Studio's list did not answer the search. Look there, and go on only if the name is free.",
    options: [
      { id: 'free', label: 'The name is free, go on' },
      { id: 'stop', label: 'Stop the run' },
    ],
  })
  if (answer !== 'free') throw new StoppedError()
}

/** The outline of a wish was a guess at what the screens showed, so its finished steps are news to everybody. */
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

/** One whole run: from a plan to a checked draft. It never publishes. */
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
  if (options.reading) ledger.write({ type: 'reading', isOver: false })
  try {
    listener.phase('Opening Studio')
    const { studio, page, type } = await (options.connection ??
      connect({ config, session, human, signal, control }, StudioDriver))
    const product = productOf(config, type)
    const app = new AppDriver(
      page,
      {
        profileId: product,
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
    await options.onPage?.(page)
    run = new RunState({
      config,
      ledger,
      studio,
      app,
      start: new StartScreen(app, config, product, signal),
      assistant: options.assistant && remembering(options.assistant),
      human,
      signal,
      listener,
      control,
      ...(options.conversation ? { conversation: options.conversation } : {}),
      ...(options.reading ? { reading: options.reading } : {}),
    })
    const state = run
    options.conversation?.attach({
      plan: () => ledger.plan,
      currentId: () => state.currentId,
      canSkip: () => state.isAuthoring,
    })

    await run.context.start.reach(question => state.ask(question))
    await run.askAboutHosts()
    const { handled, unsaved } = options.resume
      ? await catchUp(run)
      : { handled: new Set<string>(), unsaved: [] }
    if (handled.size === 0) await assertNameIsFree(run)
    const author = new Author(run, handled, unsaved)
    const isAskedFor = () => options.conversation?.isWaiting === true
    do {
      await author.all()
      if (run.captured.length === 0) break
      if (options.checksSteps && ledger.plan.basis === 'wish') await approveSteps(run)
      // A correction can add steps, so the authoring goes on before anything is played.
      // Something can also be typed while the last repairs are made.
    } while (isAskedFor() || (await previewAll(run)) === 'corrected' || isAskedFor())
    await addEntryRules(run)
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
      problem = error instanceof Error ? firstLine(error) : String(error)
      ledger.write({ type: 'error', detail: (error instanceof Error && error.stack) || String(error) })
    }
  }

  const late = options.conversation?.end() ?? []
  if (status === 'finished')
    for (const said of late) human.tell(`"${said}" came too late for this run. Change it in Studio.`)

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
