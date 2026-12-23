import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { AiCallRecord } from '../ai/assistant.js'
import type { RecordedEvent } from './live.js'
import { PlanSchema, sampleValues, type Plan } from './plan.js'
import {
  AuthoringError,
  type CheckResult,
  type Outcome,
  type StepState,
  type StoredSelection,
  type Trigger,
} from './types.js'

export interface StepRecord {
  stepId: string
  /** Its number in Studio, once captured. */
  order: number | null
  state: StepState
  outcome: Outcome | null
  /** What was found on the screen, and where. */
  target: { label: string; kind: string; section: string; place: string } | null
  selection: StoredSelection | null
  trigger: Trigger | null
  performed: boolean
  checks: CheckResult[]
  repairs: string[]
  retries: number
  questions: number
  note: string | null
}

export type LedgerEvent =
  | { type: 'run'; event: 'started' | 'resumed' | 'stopped' | 'finished'; detail?: string }
  | { type: 'step'; record: StepRecord }
  | { type: 'saved'; workflowId: string; steps: number }
  | { type: 'question'; stepId: string | null; title: string; answer: string; milliseconds: number }
  | { type: 'note'; stepId: string | null; text: string }
  | { type: 'live'; event: RecordedEvent }
  /** The one permission to press a "Save" is used up. Written before the press. */
  | { type: 'save-spent'; stepId: string }
  | {
      type: 'ai'
      name: string
      provider: string
      model: string
      milliseconds: number
      input: number
      output: number
    }

export type Entry = LedgerEvent & { at: string; runId: string; workflowName: string }

const SECRETS = [
  /\b(?:sk|gsk|xox[abp]|ghp|AIza)[-_A-Za-z0-9]{16,}/g,
  /\beyJ[\w-]+\.[\w-]+\.[\w-]+/g,
  /([?&](?:[\w-]*(?:token|session|key|code|auth)[\w-]*)=)[^&\s"]+/gi,
]

export function redact(text: string, samples: readonly string[]): string {
  let result = text
  for (const pattern of SECRETS)
    result = result.replace(pattern, (_, kept?: string) => `${typeof kept === 'string' ? kept : ''}[hidden]`)
  for (const sample of [...samples].sort((a, b) => b.length - a.length)) {
    if (sample.length > 2) result = result.replaceAll(sample, '[sample]')
  }
  return result
}

const FREE_TEXT = new Set([
  'text',
  'detail',
  'title',
  'answer',
  'note',
  'label',
  'section',
  'place',
  'repairs',
  'why',
  'reason',
])

/** Sample values go from free text only: a sample value of "step" must not change the record's own words. */
function clean(value: unknown, samples: readonly string[], free: boolean): unknown {
  if (typeof value === 'string') return redact(value, free ? samples : [])
  if (Array.isArray(value)) return value.map(item => clean(item, samples, free))
  if (value === null || typeof value !== 'object') return value
  return Object.fromEntries(
    Object.entries(value).map(([key, item]) => [key, clean(item, samples, FREE_TEXT.has(key))]),
  )
}

/** One folder per run. Everything is written as it happens, so a crash loses nothing. */
export class Ledger {
  /** Every value that was ever in the plan: a value that was corrected must not turn up either. */
  private readonly samples: Set<string>

  private constructor(
    readonly folder: string,
    readonly runId: string,
    private current: Plan,
    /** The text the plan was made from. */
    readonly procedure: string,
  ) {
    this.samples = new Set(sampleValues(current))
  }

  get plan(): Plan {
    return this.current
  }

  /** A person corrected the plan while it was carried out. */
  changePlan(plan: Plan): void {
    this.current = PlanSchema.parse(plan)
    for (const value of sampleValues(this.current)) this.samples.add(value)
    writeFileSync(join(this.folder, 'plan.json'), JSON.stringify(this.current, null, 2), { mode: 0o600 })
  }

  static create(runsDir: string, plan: Plan, procedure: string): Ledger {
    const stamp = new Date()
      .toISOString()
      .replace(/\.\d+Z$/, '')
      .replace(/[:T]/g, '-')
    let runId = stamp
    for (let copy = 2; existsSync(join(runsDir, runId)); copy++) runId = `${stamp}-${copy}`
    const folder = join(runsDir, runId)
    mkdirSync(folder, { recursive: true, mode: 0o700 })
    writeFileSync(join(folder, 'plan.json'), JSON.stringify(plan, null, 2), { mode: 0o600 })
    writeFileSync(join(folder, 'procedure.txt'), procedure, { mode: 0o600 })
    return new Ledger(folder, runId, plan, procedure)
  }

  static open(runsDir: string, runId: string): Ledger {
    const folder = join(runsDir, runId)
    if (!/^[\w-]+$/.test(runId) || !existsSync(join(folder, 'plan.json'))) {
      throw new AuthoringError(`There is no run named ${runId}.`)
    }
    return new Ledger(
      folder,
      runId,
      PlanSchema.parse(JSON.parse(readFileSync(join(folder, 'plan.json'), 'utf8'))),
      readFileSync(join(folder, 'procedure.txt'), 'utf8'),
    )
  }

  write(event: LedgerEvent): void {
    const entry = {
      at: new Date().toISOString(),
      runId: this.runId,
      workflowName: this.plan.workflowName,
      ...event,
    }
    appendFileSync(
      join(this.folder, 'ledger.jsonl'),
      `${JSON.stringify(clean(entry, [...this.samples], false))}\n`,
      { mode: 0o600 },
    )
  }

  recordAi(call: AiCallRecord): void {
    appendFileSync(
      join(this.folder, 'ai-log.jsonl'),
      `${JSON.stringify({ at: new Date().toISOString(), ...call })}\n`,
      { mode: 0o600 },
    )
    this.write({
      type: 'ai',
      name: call.name,
      provider: call.provider,
      model: call.model,
      milliseconds: call.milliseconds,
      input: call.usage.input,
      output: call.usage.output,
    })
  }

  entries(): Entry[] {
    const path = join(this.folder, 'ledger.jsonl')
    if (!existsSync(path)) return []
    return readFileSync(path, 'utf8')
      .split('\n')
      .filter(Boolean)
      .flatMap(line => {
        try {
          return [JSON.parse(line) as Entry]
        } catch {
          // The last line of a run that was cut off can be half a line.
          return []
        }
      })
  }

  /** The latest record of every step. */
  steps(): Map<string, StepRecord> {
    const latest = new Map<string, StepRecord>()
    for (const entry of this.entries())
      if (entry.type === 'step') latest.set(entry.record.stepId, entry.record)
    return latest
  }
}
