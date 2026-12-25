import { isDeepStrictEqual } from 'node:util'
import type { Assistant } from '../ai/assistant.js'
import type { AppDriver } from '../app/driver.js'
import type { Target } from '../app/screen.js'
import type { Proof } from '../checker/selection.js'
import type { Config } from '../core/config.js'
import { RunControl } from '../core/control.js'
import type { LiveEvent } from '../core/live.js'
import { latestRecords, type Ledger, type StepRecord } from '../core/ledger.js'
import { assertReady, sampleValues, type Plan, type PlanStep } from '../core/plan.js'
import { settle, withOwn } from '../core/rules.js'
import { describeSettings, type Settings } from '../core/settings.js'
import { apart } from '../core/settle.js'
import {
  AuthoringError,
  OtherWorkflow,
  type CheckResult,
  type ElementInfo,
  type ElementKind,
  type StepState,
  type Trigger,
  type WatchedEvents,
} from '../core/types.js'
import type { StudioDriver } from '../studio/driver.js'
import type { StepSettings } from '../studio/form.js'
import type { StoredWorkflow } from '../studio/stored.js'
import type { Conversation } from './corrections.js'
import type { Human, HumanAnswer, HumanQuestion } from './human.js'
import type { Reading } from './reading.js'
import type { StartScreen } from './start.js'
import { sameControl } from './target.js'

/** What is answered when a person typed something else instead of choosing. */
export const CORRECTED = 'corrected'

interface AskOptions {
  /** Something typed meanwhile ends the question, and the answer is `CORRECTED`. */
  orCorrection?: boolean
  /** Finds the answer on the screen. Whichever comes first counts: this, or what a person chooses. */
  until?: (signal: AbortSignal) => Promise<string>
}

/** A captured step while it is being worked on. */
export interface Work {
  step: PlanStep
  target: Target
  /** Our own selector, shown to work while the element was on the screen. */
  proof: Proof | null
  settings: StepSettings
  captureOnly: boolean
  /** What the element received when the step was carried out. */
  events: WatchedEvents | null
}

/** What goes into the step's form in Studio. */
const withStep = (plan: Plan, stepId: string, changes: Partial<PlanStep>): Plan => ({
  ...plan,
  steps: plan.steps.map(step => (step.id === stepId ? { ...step, ...changes } : step)),
})

export const settingsOf = (step: PlanStep, trigger: Trigger): StepSettings => ({
  name: step.name,
  text: step.text,
  trigger,
  optional: step.optional,
  look: step.settings,
})

export interface RunListener {
  step(record: StepRecord): void
  phase(text: string): void
  plan?(plan: Plan): void
  live?(event: LiveEvent): void
}

export interface RunContext {
  config: Config
  ledger: Ledger
  studio: StudioDriver
  app: AppDriver
  start: StartScreen
  assistant: Assistant | null
  human: Human
  signal: AbortSignal
  listener: RunListener
  control?: RunControl
  conversation?: Conversation
  /** Where more steps come from, while the text is still being read. */
  reading?: Reading
}

export const freshRecord = (stepId: string): StepRecord => ({
  stepId,
  order: null,
  state: 'planned',
  outcome: null,
  target: null,
  selection: null,
  trigger: null,
  performed: false,
  checks: [],
  repairs: [],
  retries: 0,
  questions: 0,
  note: null,
})

/** It says what the server has, because this tool has written into the workflow that Studio shows. */
const askWhose = ({ name, steps }: StoredWorkflow): HumanQuestion => ({
  stepId: null,
  title: 'Did somebody press Save in Studio for the workflow of this run?',
  detail: `This tool had not saved yet, but the workflow is on the server as "${name}" with ${
    steps.length === 0 ? 'no steps' : `the steps ${steps.map(step => `"${step.name}"`).join(', ')}`
  }. If it is another one, it stays as it is.`,
  options: [
    { id: 'own', label: 'Yes, it is the one of this run' },
    { id: 'stop', label: 'No, end the run' },
  ],
})

/** What the parts of a run share: the records, the draft as last stored, and the way to ask. */
export class RunRecords {
  /** Those of steps that were taken out stay, so that no new step gets the ID and the results of an old one. */
  readonly records = new Map<string, StepRecord>()
  readonly work = new Map<string, Work>()
  /** Step IDs in Studio's order. Messages and branches are among them. */
  readonly captured: string[] = []
  /** The settings each step has in Studio, as they were entered last. */
  readonly entered = new Map<string, Settings>()
  stored: StoredWorkflow | null = null
  /** The workflow of this run, whatever name it has. Null until the server said so. */
  private sourceId: string | null
  /** Whether the plan holds all of the text. */
  private isRead = false
  /** Whether steps are being made, not played. */
  isAuthoring = false
  /**
   * A preview in Studio starts at the last step with an entry rule, whether the rule holds or not. So these
   * rules are kept back until everything has been played.
   */
  keepsEntryRules = true
  /** The step being worked on. */
  currentId: string | null = null
  /** Captured steps that belong to another control, whose screen is gone. The preview gets there again. */
  readonly toRetarget = new Set<string>()
  /** Whether the application's type in Apty was looked at. Once per run is enough. */
  presetSettled = false
  waited = 0
  questions = 0
  readonly control: RunControl

  constructor(readonly context: RunContext) {
    const entries = context.ledger.entries?.() ?? []
    this.sourceId = entries.findLast(entry => entry.type === 'saved')?.sourceId ?? null
    this.control = context.control ?? RunControl.from(context.signal)
    // The records are written once more at the end, also by a run that was resumed and got no further.
    const earlier = latestRecords(entries)
    for (const [id, record] of earlier) this.records.set(id, record)
    for (const { id } of context.ledger.plan.steps)
      if (!this.records.has(id)) this.records.set(id, freshRecord(id))
  }

  /** Saves the draft, and notes what is in it. */
  async save(): Promise<StoredWorkflow> {
    const { ledger, studio } = this.context
    const { workflowName } = ledger.plan
    if (!this.stored) ledger.write({ type: 'saving' })
    const answer = await studio
      .save(workflowName, this.stored?.id ?? null)
      .catch(async (error: unknown): Promise<StoredWorkflow> => {
        const first = studio.firstStored
        // Anything else was not begun in this window, so it is not from this run.
        if (this.stored || !first || !(error instanceof OtherWorkflow) || error.workflowId !== first.id)
          throw error
        if ((await this.ask(askWhose(first))) !== 'own') throw error
        return studio.save(workflowName, first.id)
      })
    const stored = this.keep(answer)
    const { id: workflowId, sourceId, steps } = stored
    ledger.write({ type: 'saved', workflowId, sourceId, steps: steps.length, order: [...this.captured] })
    return stored
  }

  /** Opens the draft again from Studio's list, which proves that it is really there. */
  async reopen(): Promise<StoredWorkflow> {
    const { ledger, studio } = this.context
    return this.keep(await studio.reopen(ledger.plan.workflowName))
  }

  /** Studio is asked for a name, and somebody can have given that name to another workflow since. */
  private keep(stored: StoredWorkflow): StoredWorkflow {
    if (this.sourceId && stored.sourceId && stored.sourceId !== this.sourceId) {
      throw new AuthoringError(
        `"${this.context.ledger.plan.workflowName}" is another workflow now than the one this run made.`,
        'This tool never changes a workflow it did not make. Look in Studio which one is yours.',
      )
    }
    this.sourceId ??= stored.sourceId
    this.stored = stored
    return stored
  }

  record(stepId: string): StepRecord {
    return this.records.get(stepId)!
  }

  /**
   * Whether an element found again is the one a step was made for. A record read back from the disk says
   * "[sample]" where the label holds a sample value.
   */
  isTargetOf(stepId: string, info: Pick<ElementInfo, 'label' | 'kind' | 'isRecordData'>): boolean {
    const { target } = this.record(stepId)
    if (sameControl(info, target)) return true
    const isHidden = /\[(?:sample|hidden)\]/.test(target?.label ?? '')
    return isHidden && sameControl({ ...info, label: this.context.ledger.hideSamples(info.label) }, target)
  }

  planned(stepId: string): PlanStep {
    return this.context.ledger.plan.steps.find(({ id }) => id === stepId)!
  }

  /** How many cards Studio's drawing has. A branch is not one. */
  get cards(): number {
    return this.captured.filter(id => this.planned(id).action !== 'branch').length
  }

  /** Which one a message or a branch is among its kind, counted from the top of the drawing. */
  nth(stepId: string): number {
    const { action } = this.planned(stepId)
    const kind = this.captured.filter(id => this.planned(id).action === action)
    return kind.indexOf(stepId) + 1
  }

  /** Changes a step in the plan and in what goes to Studio at once, so that nothing undoes it later. */
  adjust(stepId: string, changes: Partial<PlanStep>, text: string): void {
    const { plan } = this.context.ledger
    this.put(stepId, withOwn(plan, withStep(plan, stepId, changes)), text)
  }

  private put(stepId: string, plan: Plan, text: string): void {
    this.changePlan(plan, { stepId, origin: 'screen', text })
    const work = this.work.get(stepId)
    if (!work) return
    work.step = this.planned(stepId)
    work.settings = settingsOf(work.step, work.settings.trigger)
  }

  /** Brings a step in line with the person's rules, now that it is known what kind of control it has. */
  followRules(step: PlanStep, kind: ElementKind | null = null): PlanStep {
    const { ledger, config } = this.context
    const { rules, steps } = ledger.plan
    if (!rules) return step
    const { optional, settings } = settle(step, steps, rules, config.steps, kind ?? undefined)
    if (optional === step.optional && isDeepStrictEqual(settings, step.settings)) return step
    const look = [optional && 'optional', describeSettings(settings)].filter(Boolean).join(', ')
    const next = withStep(ledger.plan, step.id, { optional, settings })
    this.put(step.id, next, `By your rules: ${look || 'as Studio makes it'}.`)
    return this.planned(step.id)
  }

  update(stepId: string, changes: Partial<StepRecord>): StepRecord {
    const record = this.record(stepId)
    Object.assign(record, changes)
    this.context.ledger.write({ type: 'step', record })
    this.context.listener.step(record)
    return record
  }

  /**
   * Takes over the steps that were read since the last time. With `nextIsUnknown` it waits for one, or for the
   * end of the text. Returns whether the plan is another one now.
   */
  async readOn(nextIsUnknown: boolean): Promise<boolean> {
    const { reading, ledger, human, listener } = this.context
    if (!reading || this.isRead || (!reading.hasMore && !nextIsUnknown)) return false
    if (!reading.hasMore) listener.phase('Reading the next step')
    const { steps, open = [], read } = await reading.take()
    const { plan, procedure } = ledger
    // The results of a step that was taken out must not become those of another one.
    const gone = [...this.records.keys()].filter(id => !plan.steps.some(step => step.id === id))
    const grown = { ...plan, steps: apart([...plan.steps, ...steps], gone), open, read }
    assertReady(grown, procedure)
    this.changePlan(grown)
    this.isRead = reading.isOver
    if (this.isRead) {
      ledger.write({ type: 'reading', isOver: true })
      for (const point of open) human.tell(point)
    }
    return true
  }

  /** The plan as it is from now on: more was read, a person corrected it, or the screen made a step necessary. */
  changePlan(plan: Plan, about?: { stepId: string; origin: string; text: string }): void {
    this.context.ledger.changePlan(plan)
    for (const { id } of plan.steps) if (!this.records.has(id)) this.records.set(id, freshRecord(id))
    if (about) this.say({ type: 'plan-changed', ...about })
    this.context.listener.plan?.(plan)
    // No selector may hold a sample value, and that goes for a new one, too.
    this.context.app.setSamples(sampleValues(plan))
  }

  /** Gives the captured steps their numbers in Studio again after one was taken out. */
  renumber(): void {
    for (const [index, id] of this.captured.entries())
      if (this.record(id).order !== index + 1) this.update(id, { order: index + 1 })
  }

  say(event: LiveEvent): void {
    this.context.listener.live?.(event)
    if (event.type !== 'pointer') this.context.ledger.write({ type: 'live', event })
  }

  /** One short line on what happens now, and why. */
  doing(stepId: string | null, text: string, why?: string): void {
    this.say({ type: 'doing', stepId, text, ...(why ? { why } : {}) })
  }

  async timed<T>(stepId: string, phase: string, work: () => Promise<T>): Promise<T> {
    const started = Date.now()
    const waited = this.waited
    try {
      return await work()
    } finally {
      // Waiting for a person is not the tool's time.
      const milliseconds = Date.now() - started - (this.waited - waited)
      this.say({ type: 'timing', stepId, phase, milliseconds })
    }
  }

  move(stepId: string, state: StepState): void {
    this.update(stepId, { state })
  }

  /** Puts new results in place of older ones with the same name. */
  check(stepId: string, results: readonly CheckResult[]): void {
    const names = new Set(results.map(({ name }) => name))
    const kept = this.record(stepId).checks.filter(({ name }) => !names.has(name))
    this.update(stepId, { checks: [...kept, ...results] })
    for (const { name, status, detail } of results) this.say({ type: 'check', stepId, name, status, detail })
  }

  forget(stepId: string, name: CheckResult['name']): void {
    const { checks } = this.record(stepId)
    const kept = checks.filter(check => check.name !== name)
    if (kept.length < checks.length) this.update(stepId, { checks: kept })
  }

  repaired(stepId: string, what: string): void {
    this.update(stepId, { repairs: [...this.record(stepId).repairs, what] })
    this.say({ type: 'repair', stepId, text: what })
  }

  note(stepId: string | null, text: string): void {
    this.context.ledger.write({ type: 'note', stepId, text })
    if (stepId) {
      const before = this.record(stepId).note
      // A preview that is played again finds the same things.
      if (before?.includes(text)) return
      this.update(stepId, { note: before ? `${before} ${text}` : text })
    } else this.context.human.tell(text)
  }

  async ask(question: HumanQuestion, orCorrection = false): Promise<string> {
    return (await this.askFor(question, { orCorrection })).option
  }

  async askFor(
    question: HumanQuestion,
    { orCorrection = false, until }: AskOptions = {},
  ): Promise<HumanAnswer> {
    const { human, signal } = this.context
    const { control } = this
    await control.hold()
    const started = Date.now()
    this.questions++
    if (question.stepId) this.record(question.stepId).questions++
    this.say({ type: 'question', number: this.questions, title: question.title })
    // What a person does in the application to answer is no reason to stop.
    const heard = new AbortController()
    let isCorrected = false
    const onTyped = (): void => {
      isCorrected = true
      heard.abort()
    }
    const forget = orCorrection ? this.context.conversation?.onInput(onTyped) : undefined
    const answered = new AbortController()
    const given = await control
      .invite(async () => {
        if (isCorrected) return CORRECTED
        const asked = human.ask(question, AbortSignal.any([signal, heard.signal]))
        if (!until) return asked
        const seen = until(AbortSignal.any([signal, answered.signal]))
        // The other one is given up, so that no question stays open.
        return Promise.race([asked.finally(() => answered.abort()), seen.finally(() => heard.abort())])
      })
      .catch((error: unknown) => {
        if (isCorrected && !signal.aborted) return CORRECTED
        throw error
      })
      .finally(forget)
    const { option: answer, text } = typeof given === 'string' ? { option: given, text: '' } : given
    const milliseconds = Date.now() - started
    this.waited += milliseconds
    const label = question.options.find(({ id }) => id === answer)?.label ?? 'Typed something else'
    this.context.ledger.write({
      type: 'question',
      stepId: question.stepId,
      title: question.title,
      answer: label,
      milliseconds,
    })
    return { option: answer, text }
  }
}
