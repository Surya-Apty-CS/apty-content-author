import { cpSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { Assistant } from '../../src/ai/assistant.js'
import { startSession, type Session } from '../../src/browser/session.js'
import { parseConfig } from '../../src/core/config.js'
import { Ledger } from '../../src/core/ledger.js'
import type { Plan, PlanStep } from '../../src/core/plan.js'
import { RunControl } from '../../src/core/control.js'
import { STUDIO_DEFAULTS, type Settings } from '../../src/core/settings.js'
import type { LiveEvent, Speed } from '../../src/core/live.js'
import { Conversation } from '../../src/orchestrator/corrections.js'
import type { HumanAnswer, HumanQuestion } from '../../src/orchestrator/human.js'
import { StoppedError } from '../../src/core/types.js'
import { Reading } from '../../src/orchestrator/reading.js'
import { runPlan, type RunResult } from '../../src/orchestrator/run.js'
import type { Page } from 'playwright'
import type { FixtureApps } from '../fixtures/apps/server.js'

const EXTENSION = fileURLToPath(new URL('../fixtures/studio-extension', import.meta.url))

type Changes = Omit<Partial<PlanStep>, 'settings'> & { settings?: Partial<Settings> }

export const step = ({ settings, ...changes }: Changes & Pick<PlanStep, 'id' | 'label'>): PlanStep => ({
  source: changes.label,
  action: 'click',
  kind: null,
  section: null,
  menuPath: [],
  sampleData: null,
  name: `Do ${changes.id} ${changes.label}`,
  text: `Use ${changes.label}.`,
  optional: false,
  final: false,
  origin: 'procedure',
  reason: null,
  proposedData: null,
  branch: null,
  own: [],
  ...changes,
  settings: { ...STUDIO_DEFAULTS, ...settings },
})

interface RunExtras {
  resume?: string
  assistant?: Assistant
  signal?: AbortSignal
  onPhase?: (text: string, person: Person) => void
  /** Called for everything the run tells, with the means a person has to step in. */
  onLive?: (event: LiveEvent, person: Person) => void
  speed?: Speed
  procedure?: string
  /** Gives the steps bit by bit, as an AI does that is still reading. The plan is then only the text's source. */
  read?: (onPart: (plan: Plan) => void) => Promise<Plan>
  checksSteps?: boolean
}

export interface Person {
  control: RunControl
  say: (text: string) => Promise<unknown>
  /** The application's page. What is pressed here with Playwright's mouse counts as the person's hand. */
  page: () => Page
}

export interface Bench {
  session: Session
  questions: HumanQuestion[]
  events: LiveEvent[]
  told: string[]
  run(plan: Plan, options?: RunExtras): Promise<RunResult & { ledger: Ledger }>
  close(): Promise<void>
}

export async function openBench(
  apps: FixtureApps,
  path: string,
  answer: (
    question: HumanQuestion,
    session: Session,
  ) => string | HumanAnswer | Promise<string | HumanAnswer> = () => 'stop',
  { pickHold = 4_000, ...extensionConfig }: Record<string, unknown> & { pickHold?: number } = {},
  application: Record<string, unknown> = {},
  studio: Record<string, unknown> = {},
): Promise<Bench> {
  const folder = mkdtempSync(join(tmpdir(), 'author-'))
  const extension = join(folder, 'studio')
  cpSync(EXTENSION, extension, { recursive: true })
  const url = `${apps.outer}${path}`
  writeFileSync(
    join(extension, 'config.json'),
    JSON.stringify({ api: apps.inner, url, application: 'Test application', pickHold, ...extensionConfig }),
  )
  const config = parseConfig(
    {
      ai: { provider: 'ollama', model: 'none' },
      studio: { application: 'Test application', extensionPath: extension, ...studio },
      application: {
        startUrl: url,
        allowedHosts: [new URL(apps.outer).host, new URL(apps.inner).host],
        testSystem: true,
        ...application,
      },
      browser: { headless: true, profileDir: 'browser' },
      timing: {
        settleSeconds: 10,
        studioSeconds: 6,
        findSeconds: 3,
        saveSeconds: 15,
        previewSeconds: 8,
        readSeconds: 0,
        quietMilliseconds: 200,
        pickHoldSeconds: (pickHold + 400) / 1000,
      },
    },
    folder,
  )
  const session = await startSession({ ...config.browser, extensionPath: config.studio.extensionPath })
  const questions: HumanQuestion[] = []
  const events: LiveEvent[] = []
  const told: string[] = []
  if (process.env.SHOW) {
    session.context.on('weberror', error => console.log('  page error:', error.error().message))
  }
  return {
    session,
    questions,
    events,
    told,
    async run(plan, extras = {}) {
      const { resume, assistant, onPhase, onLive, speed = 'fast', procedure, signal, read } = extras
      const text = procedure ?? plan.steps.map(({ source }) => source).join('\n')
      let page: Page | null = null
      const control = new RunControl(new AbortController(), (mode, reason) => {
        const event: LiveEvent = { type: 'mode', mode, reason }
        events.push(event)
        onLive?.(event, person)
      })
      signal?.addEventListener('abort', () => control.stop(), { once: true })
      const conversation = new Conversation(control, () => assistant ?? null)
      const person: Person = { control, say: said => conversation.say(said), page: () => page! }
      const earlier = resume ? Ledger.open(config.runsDir, resume) : null
      const isUnread = read && (!earlier || earlier.isHalfRead)
      const reading = isUnread && new Reading(read, text, earlier?.plan.read)
      const ledger = earlier ?? Ledger.create(config.runsDir, reading ? await reading.take() : plan, text)
      const result = await runPlan({
        config,
        ledger,
        procedure: ledger.procedure,
        session,
        assistant: assistant ?? null,
        human: {
          ask: async (question, ended) => {
            questions.push(question)
            if (process.env.SHOW) console.log('  ask:', question.title, question.detail)
            // As the panel does, a question is given up when the run no longer waits for it.
            const givenUp = new Promise<never>((_, reject) =>
              ended.addEventListener('abort', () => reject(new StoppedError()), { once: true }),
            )
            return Promise.race([answer(question, session), givenUp])
          },
          tell: said => {
            told.push(said)
            if (process.env.SHOW) console.log('  tell:', said)
          },
        },
        listener: {
          step: () => undefined,
          phase: name => {
            if (process.env.SHOW) console.log(new Date().toISOString().slice(14, 23), name)
            onPhase?.(name, person)
          },
          live: event => {
            events.push(event)
            if (process.env.SHOW && ['doing', 'repair', 'plan-changed', 'mode'].includes(event.type))
              console.log(new Date().toISOString().slice(14, 23), JSON.stringify(event).slice(0, 200))
            onLive?.(event, person)
          },
        },
        control,
        conversation,
        speed: () => speed,
        onPage: async opened => {
          page = opened
        },
        signal: control.signal,
        resume: resume !== undefined,
        checksSteps: extras.checksSteps ?? false,
        ...(reading ? { reading } : {}),
      })
      return { ...result, ledger }
    },
    async close() {
      await session.close()
      rmSync(folder, { recursive: true, force: true })
    },
  }
}
