import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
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
  /** Whether the plan holds all of the text, or the AI was still reading it. */
  | { type: 'reading'; isOver: boolean }
  /** Written before the first save: the answer can be lost when the run is stopped right then. */
  | { type: 'saving' }
  /** `order` are the steps as Studio has them from now on. */
  | { type: 'saved'; workflowId: string; sourceId: string | null; steps: number; order: string[] }
  /** Something nobody expected, with where it happened. */
  | { type: 'error'; detail: string }
  /** Something did not work, and is tried again. */
  | { type: 'retry'; stepId: string; what: string; detail: string }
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
  // Only what looks like one: "Enter the password in the field" stays as it is.
  /(\b(?:password|passcode|passwort|kennwort|mot de passe|contraseña|wachtwoord|senha)["']?(?:\s*[:=]\s*|\s+(?:(?:is|ist|lautet|est|es)\s+)?))(?:"(?=[^"]*[\d!@#$%^&*])[^"]{4,}"|'(?=[^']*[\d!@#$%^&*])[^']{4,}'|(?=\S*[\d!@#$%^&*])["']?[^\s"']\S{3,})/gi,
]

/** Everything is looked for in the text as it was: a key that holds a sample value is still a key, and the other way round. */
export function redact(text: string, samples: readonly string[]): string {
  const found: Array<{ from: number; to: number; as: string }> = []
  for (const pattern of SECRETS)
    for (const match of text.matchAll(pattern)) {
      const to = match.index + match[0].length
      found.push({ from: match.index + (match[1]?.length ?? 0), to, as: '[hidden]' })
    }
  for (const sample of samples.filter(({ length }) => length > 2))
    for (let from = text.indexOf(sample); from >= 0; from = text.indexOf(sample, from + 1))
      found.push({ from, to: from + sample.length, as: '[sample]' })
  let result = ''
  let end = 0
  for (const { from, to, as } of found.toSorted((a, b) => a.from - b.from || b.to - a.to)) {
    if (from >= end) result += text.slice(end, from) + as
    end = Math.max(end, to)
  }
  return result + text.slice(end)
}

const FREE_TEXT = new Set([
  'what',
  'workflowName',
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
  'problem',
  'advice',
])

/** Sample values go from free text only: a sample value of "step" must not change the record's own words. */
const isFreeText = (key: string): boolean => FREE_TEXT.has(key)

function clean(value: unknown, samples: readonly string[], isFree = isFreeText, key = ''): unknown {
  if (typeof value === 'string') return redact(value, isFree(key) ? samples : [])
  if (Array.isArray(value)) return value.map(item => clean(item, samples, isFree, key))
  if (value === null || typeof value !== 'object') return value
  return Object.fromEntries(
    Object.entries(value).map(([name, item]) => [name, clean(item, samples, isFree, name)]),
  )
}

/** The sample values in what the AI answered: a plan, a step or a typed correction. */
function valuesIn(answer: unknown): string[] {
  if (answer === null || typeof answer !== 'object') return []
  const { sampleData, proposedData, kind, value } = answer as Record<string, unknown>
  return [
    ...[sampleData, proposedData, kind === 'sample-data' ? value : null]
      .filter(found => typeof found === 'string')
      .map(found => found.trim())
      .filter(found => found.length > 0),
    ...Object.values(answer).flatMap(valuesIn),
  ]
}

export function latestRecords(entries: readonly Entry[]): Map<string, StepRecord> {
  const latest = new Map<string, StepRecord>()
  for (const entry of entries) if (entry.type === 'step') latest.set(entry.record.stepId, entry.record)
  return latest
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
    // In one go: half a plan would make the run impossible to resume.
    const path = join(this.folder, 'plan.json')
    writeFileSync(`${path}.new`, JSON.stringify(this.current, null, 2), { mode: 0o600 })
    renameSync(`${path}.new`, path)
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
    const notes = join(folder, 'ledger.jsonl')
    if (!/^[\w-]+$/.test(runId) || !existsSync(join(folder, 'plan.json'))) {
      throw new AuthoringError(`There is no run named ${runId}.`)
    }
    // What follows half a line would be lost along with it.
    if (existsSync(notes) && !readFileSync(notes, 'utf8').endsWith('\n')) appendFileSync(notes, '\n')
    try {
      return new Ledger(
        folder,
        runId,
        PlanSchema.parse(JSON.parse(readFileSync(join(folder, 'plan.json'), 'utf8'))),
        readFileSync(join(folder, 'procedure.txt'), 'utf8'),
      )
    } catch {
      throw new AuthoringError(`The files of run ${runId} are damaged.`, 'Start a new run.')
    }
  }

  write(event: LedgerEvent): void {
    const entry = {
      at: new Date().toISOString(),
      runId: this.runId,
      workflowName: this.plan.workflowName,
      ...event,
    }
    appendFileSync(join(this.folder, 'ledger.jsonl'), `${JSON.stringify(this.withoutSamples(entry))}\n`, {
      mode: 0o600,
    })
  }

  /** For whatever may be passed on: free text without sample values, keys and tokens. */
  withoutSamples<T>(value: T): T {
    return clean(value, [...this.samples]) as T
  }

  /** For a text of its own, such as the name of a step. */
  hideSamples(text: string): string {
    return redact(text, [...this.samples])
  }

  recordAi(call: AiCallRecord): void {
    // An answer is written down before its steps are in the plan.
    for (const value of valuesIn(call.answer)) this.samples.add(value)
    const { prompt, answer } = clean(
      { prompt: call.prompt, answer: call.answer },
      [...this.samples],
      () => true,
    ) as Pick<AiCallRecord, 'prompt' | 'answer'>
    appendFileSync(
      join(this.folder, 'ai-log.jsonl'),
      `${JSON.stringify({ at: new Date().toISOString(), ...call, prompt, answer })}\n`,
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

  /** Whether a run was stopped while its text was still being read, so that its plan lacks the rest. */
  get isHalfRead(): boolean {
    return this.entries().findLast(entry => entry.type === 'reading')?.isOver === false
  }

  /** The latest record of every step. */
  steps(): Map<string, StepRecord> {
    return latestRecords(this.entries())
  }
}
