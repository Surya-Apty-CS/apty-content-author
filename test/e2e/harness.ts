import { cpSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { Assistant } from '../../src/ai/assistant.js'
import { startSession, type Session } from '../../src/browser/session.js'
import { parseConfig } from '../../src/core/config.js'
import { Ledger } from '../../src/core/ledger.js'
import type { Plan, PlanStep } from '../../src/core/plan.js'
import type { HumanQuestion } from '../../src/orchestrator/human.js'
import { runPlan, type RunResult } from '../../src/orchestrator/run.js'
import type { FixtureApps } from '../fixtures/apps/server.js'

const EXTENSION = fileURLToPath(new URL('../fixtures/studio-extension', import.meta.url))

export const step = (changes: Partial<PlanStep> & Pick<PlanStep, 'id' | 'label'>): PlanStep => ({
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
  ...changes,
})

interface RunExtras {
  resume?: string
  assistant?: Assistant
  signal?: AbortSignal
  onPhase?: (text: string) => void
}

export interface Bench {
  session: Session
  questions: HumanQuestion[]
  run(plan: Plan, options?: RunExtras): Promise<RunResult & { ledger: Ledger }>
  close(): Promise<void>
}

export async function openBench(
  apps: FixtureApps,
  path: string,
  answer: (question: HumanQuestion, session: Session) => string | Promise<string> = () => 'stop',
  extensionConfig: Record<string, unknown> = {},
): Promise<Bench> {
  const folder = mkdtempSync(join(tmpdir(), 'author-'))
  const extension = join(folder, 'studio')
  cpSync(EXTENSION, extension, { recursive: true })
  const url = `${apps.outer}${path}`
  writeFileSync(
    join(extension, 'config.json'),
    JSON.stringify({ api: apps.inner, url, application: 'Test application', ...extensionConfig }),
  )
  const config = parseConfig(
    {
      ai: { provider: 'ollama', model: 'none' },
      studio: { application: 'Test application', extensionPath: extension },
      application: {
        startUrl: url,
        allowedHosts: [new URL(apps.outer).host, new URL(apps.inner).host],
        testSystem: true,
      },
      browser: { headless: true, profileDir: 'browser' },
      timing: {
        settleSeconds: 10,
        studioSeconds: 6,
        findSeconds: 3,
        saveSeconds: 15,
        previewSeconds: 8,
        quietMilliseconds: 200,
      },
    },
    folder,
  )
  const session = await startSession({ ...config.browser, extensionPath: config.studio.extensionPath })
  const questions: HumanQuestion[] = []
  if (process.env.SHOW) {
    session.context.on('weberror', error => console.log('  page error:', error.error().message))
  }
  return {
    session,
    questions,
    async run(plan, { resume, assistant, onPhase, signal = new AbortController().signal } = {}) {
      const procedure = plan.steps.map(({ source }) => source).join('\n')
      const ledger = resume
        ? Ledger.open(config.runsDir, resume)
        : Ledger.create(config.runsDir, plan, procedure)
      const result = await runPlan({
        config,
        ledger,
        procedure,
        session,
        assistant: assistant ?? null,
        human: {
          ask: async question => (
            questions.push(question),
            process.env.SHOW && console.log('  ask:', question.title, question.detail),
            answer(question, session)
          ),
          tell: text => process.env.SHOW && console.log('  tell:', text),
        },
        listener: {
          step: () => undefined,
          phase: text => {
            if (process.env.SHOW) console.log(new Date().toISOString().slice(14, 23), text)
            onPhase?.(text)
          },
        },
        signal,
        resume: resume !== undefined,
      })
      return { ...result, ledger }
    },
    async close() {
      await session.close()
      rmSync(folder, { recursive: true, force: true })
    },
  }
}
