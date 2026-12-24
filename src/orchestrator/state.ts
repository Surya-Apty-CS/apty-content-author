import { isDeepStrictEqual } from 'node:util'
import type { Assistant } from '../ai/assistant.js'
import type { AppDriver, Target } from '../app/driver.js'
import type { Proof } from '../checker/selection.js'
import type { Config } from '../core/config.js'
import { HandedBack, RunControl } from '../core/control.js'
import type { LiveEvent } from '../core/live.js'
import { latestRecords, type Ledger, type StepRecord } from '../core/ledger.js'
import { sampleValues, type Plan, type PlanStep } from '../core/plan.js'
import { settle, withOwn } from '../core/rules.js'
import { describeSettings, type Settings } from '../core/settings.js'
import {
  AuthoringError,
  StoppedError,
  type CheckResult,
  type ElementInfo,
  type ElementKind,
  type Outcome,
  type StepState,
  type Trigger,
  type WatchedEvents,
} from '../core/types.js'
import { frameUrl, isGone } from '../app/frames.js'
import { isPlainSave } from '../policy/consequence.js'
import { hostAllowed, hostOf, judge, type Verdict } from '../policy/gate.js'
import { getProfile } from '../profiles/index.js'
import type { StudioDriver } from '../studio/driver.js'
import type { StepSettings } from '../studio/form.js'
import type { StoredWorkflow } from '../studio/stored.js'
import type { Conversation } from './corrections.js'
import { askAboutHost, askAboutHosts, type HostDeps } from './hosts.js'
import type { Human, HumanAnswer, HumanQuestion } from './human.js'
import type { StartScreen } from './start.js'

/** What is answered when a person typed something else instead of choosing. */
export const CORRECTED = 'corrected'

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

export interface AttemptOptions {
  byHand?: boolean
  retries?: number
  onReturn?: () => Promise<'done' | 'again'>
}

export const isRetriable = (error: unknown): error is Error =>
  error instanceof AuthoringError ||
  isGone(error) ||
  (error instanceof Error && ['TimeoutError', 'Error'].includes(error.name))

export const firstLine = (error: Error): string => error.message.split('\n')[0]!

const approvalOf = (info: ElementInfo): string => [info.kind, info.consequence, info.fingerprint].join(' ')

/** What the parts of a run share: the records, the draft as last stored, and the way to ask. */
export class RunState {
  readonly records = new Map<string, StepRecord>()
  readonly work = new Map<string, Work>()
  /** Step IDs in Studio's order. Messages and branches are among them. */
  readonly captured: string[] = []
  /** The settings each step has in Studio, as they were entered last. */
  readonly entered = new Map<string, Settings>()
  stored: StoredWorkflow | null = null
  /** The workflow of this run, whatever name it has. Null until the server said so. */
  private sourceId: string | null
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
  /** Allowed at most once per run, and spent before the press: a press that went wrong is not repeated. */
  saveSpent = false
  /** Whether the application's type in Apty was looked at. Once per run is enough. */
  presetSettled = false
  waited = 0
  questions = 0
  /** What a person allowed although the gate had doubts: for each step, this one control and doubt. */
  private readonly approved = new Map<string, string>()

  readonly control: RunControl

  constructor(readonly context: RunContext) {
    const entries = context.ledger.entries?.() ?? []
    this.saveSpent = entries.some(({ type }) => type === 'save-spent')
    this.sourceId = entries.findLast(entry => entry.type === 'saved')?.sourceId ?? null
    this.control = context.control ?? RunControl.from(context.signal)
    // The records are written once more at the end, also by a run that was resumed and got no further.
    const earlier = latestRecords(entries)
    for (const { id } of context.ledger.plan.steps) this.records.set(id, earlier.get(id) ?? freshRecord(id))
  }

  /** Saves the draft, and notes what is in it. */
  async save(): Promise<StoredWorkflow> {
    const { ledger, studio } = this.context
    if (!this.stored) ledger.write({ type: 'saving' })
    const stored = this.keep(await studio.save(ledger.plan.workflowName))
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

  /** The plan as it is from now on: a person corrected it, or the screen made a step necessary. */
  changePlan(plan: Plan, { stepId, origin, text }: { stepId: string; origin: string; text: string }): void {
    this.context.ledger.changePlan(plan)
    for (const { id } of plan.steps) if (!this.records.has(id)) this.records.set(id, freshRecord(id))
    this.say({ type: 'plan-changed', stepId, origin, text })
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
    return (await this.askFor(question, orCorrection)).option
  }

  /** With `orCorrection`, something typed meanwhile ends the question, and the answer is `CORRECTED`. */
  async askFor(question: HumanQuestion, orCorrection = false): Promise<HumanAnswer> {
    const { human, signal } = this.context
    const { control } = this
    await control.hold()
    const started = Date.now()
    this.questions++
    if (question.stepId) this.record(question.stepId).questions++
    this.say({ type: 'question', number: this.questions, title: question.title })
    // What a person does in the application to answer is no reason to stop.
    const heard = new AbortController()
    const forget = orCorrection ? this.context.conversation?.onInput(() => heard.abort()) : undefined
    const given = await control
      .invite(async () =>
        heard.signal.aborted ? CORRECTED : human.ask(question, AbortSignal.any([signal, heard.signal])),
      )
      .catch((error: unknown) => {
        if (heard.signal.aborted && !signal.aborted) return CORRECTED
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

  private get hostDeps(): HostDeps {
    const { config, human } = this.context
    return { config, ask: question => this.ask(question), tell: text => human.tell(text) }
  }

  /** Has a person decide about the addresses of the application before any step is at stake. */
  askAboutHosts(): Promise<void> {
    return askAboutHosts(this.context.app, this.hostDeps)
  }

  /** Has a person decide about an address that a step needs. */
  private async needHost(url: string, stepId: string): Promise<void> {
    const host = hostOf(url)
    if (host && !hostAllowed(url, this.context.config.application.allowedHosts))
      await askAboutHost(host, this.hostDeps, stepId)
  }

  /** Whether the gate would let a step through as it is now. Asks nobody. */
  verdictOn(step: PlanStep, target: Target): Promise<Verdict> {
    return this.judged(step, target)
  }

  private async judged(step: PlanStep, target: Target, saveAllowed = false): Promise<Verdict> {
    const { app, config } = this.context
    const { profileId } = await app.frames.call(target.frame, 'identity')
    const verdict = judge({
      step,
      info: target.info,
      profile: getProfile(profileId, config.profiles),
      pageUrl: app.page.url(),
      frameUrl: await frameUrl(target.frame),
      allowedHosts: config.application.allowedHosts,
      saveAllowed,
    })
    return verdict.kind === 'ask' && this.approved.get(step.id) === approvalOf(target.info)
      ? { kind: 'allow' }
      : verdict
  }

  /** Whether a step may be carried out. Where the gate has doubts, a person decides. */
  async permit(step: PlanStep, found: Target): Promise<boolean> {
    // One reading serves the verdict, the question and the approval, so all three are about the same control.
    const exact = await this.context.app.frames.call(found.frame, 'describe', found.info.id)
    // A menu can have closed. It is judged by what was seen, and again when it is open for the press.
    const info = exact ? { ...exact, label: exact.isRecordData ? found.info.label : exact.label } : found.info
    const target = { frame: found.frame, info }
    await this.needHost(await frameUrl(found.frame), step.id)
    const verdict = await this.judged(step, target)
    if (verdict.kind === 'allow') return true
    if (verdict.kind === 'refuse') throw new AuthoringError(verdict.reason)
    if (verdict.kind === 'capture-only') {
      this.note(step.id, `${verdict.reason} It is captured and never pressed.`)
      return false
    }
    const answer = await this.ask({
      stepId: step.id,
      title: verdict.reason,
      detail: 'Go ahead only if this is harmless on the test system.',
      options: [
        { id: 'go', label: 'Go ahead' },
        { id: 'capture', label: 'Capture it without doing it' },
        { id: 'stop', label: 'Stop the run' },
      ],
    })
    if (answer === 'stop') throw new StoppedError()
    if (answer === 'go' && exact) this.approved.set(step.id, approvalOf(info))
    return answer === 'go'
  }

  /**
   * The only way a run acts on the application. The gate judges the element as it is now, because a
   * selector can lead to another one than it did when the step was captured.
   */
  async perform(step: PlanStep, target: Target): Promise<void> {
    const { app } = this.context
    const live = await app.show(target)
    const info = await app.frames.call(live.frame, 'describe', live.info.id)
    if (!info) throw new AuthoringError(`"${step.label}" is no longer on the page.`)
    if (!(await this.permit(step, { frame: live.frame, info }))) {
      throw new AuthoringError(`"${step.label}" may commit or remove something, so it was not pressed.`)
    }
    // A person can take a while to answer, and the page can redraw in the meantime.
    await app.perform(live, step.action, step.sampleData, async now => {
      if ((await this.judged(step, now)).kind !== 'allow') {
        throw new AuthoringError(`"${step.label}" changed before it could be pressed.`, 'Try again.')
      }
    })
  }

  /** Whether this is a plain "Save" that the settings let a person allow, and none was pressed yet. */
  async canSaveOnce(target: Target): Promise<boolean> {
    const { app, config } = this.context
    if (config.application.allowSave !== 'once' || this.saveSpent) return false
    const { profileId } = await app.frames.call(target.frame, 'identity')
    return isPlainSave(target.info, getProfile(profileId, config.profiles))
  }

  /**
   * The one press of a final control there is. A person allows it for this button, at this moment, and it is
   * spent before it happens. Nothing here tries again.
   */
  async saveOnce(step: PlanStep, target: Target): Promise<boolean> {
    const { app } = this.context
    if (!(await this.canSaveOnce(target))) return false
    const live = await app.show(target)
    const info = await app.frames.call(live.frame, 'describe', live.info.id)
    if (!info || !(await this.canSaveOnce({ frame: live.frame, info }))) return false
    const answer = await this.ask({
      stepId: step.id,
      title: `Press "${info.label}" once on the test system?`,
      detail:
        'It stores a record there. The steps after it need the screen that follows. It is pressed one time in this run, now, and never again.',
      options: [
        { id: 'press', label: `Press "${info.label}" once` },
        { id: 'leave', label: 'Do not press it' },
        { id: 'stop', label: 'Stop the run' },
      ],
    })
    if (answer === 'stop') throw new StoppedError()
    if (answer !== 'press') return false
    const allowed = approvalOf(info)
    this.saveSpent = true
    this.context.ledger.write({ type: 'save-spent', stepId: step.id })
    this.note(step.id, `"${info.label}" was allowed once by a person.`)
    await app.perform(live, 'click', null, async now => {
      const verdict = await this.judged(step, now, true)
      if (approvalOf(now.info) !== allowed || verdict.kind !== 'allow')
        throw new AuthoringError(`"${info.label}" changed before it could be pressed, so it was not pressed.`)
    })
    return true
  }

  /** A step can lead to another address. Whether that is still the application is for a person to say. */
  async assertInside(step: PlanStep): Promise<void> {
    const { app, config } = this.context
    await this.needHost(app.page.url(), step.id)
    if (!hostAllowed(app.page.url(), config.application.allowedHosts))
      throw new AuthoringError(`"${step.label}" led out of the application.`)
  }

  /** What a person did in the meantime can be why something failed. */
  private async wasHandedOver(): Promise<boolean> {
    await this.control.hold()
    return this.control.takeHandedOver()
  }

  /**
   * Tries something, tries again when it fails, and then asks. `done` means the person did it by hand.
   * `onReturn` is asked what is left to do when a person had the application in between.
   */
  async attempt(
    stepId: string,
    what: string,
    action: () => Promise<void>,
    { byHand = false, retries = 2, onReturn }: AttemptOptions = {},
  ): Promise<'ok' | 'done'> {
    for (let failures = 0; ;) {
      try {
        await action()
        return 'ok'
      } catch (error) {
        if (this.context.signal.aborted) throw new StoppedError()
        if (error instanceof HandedBack || (isRetriable(error) && (await this.wasHandedOver()))) {
          await this.context.app.settle(5_000)
          if ((await onReturn?.()) === 'done') return 'done'
          this.doing(stepId, 'Looking at the screen again', 'You had the application in the meantime.')
          continue
        }
        if (!isRetriable(error) || this.context.app.page.isClosed()) throw error
        failures++
        this.record(stepId).retries++
        this.context.ledger.write({ type: 'retry', stepId, what, detail: firstLine(error) })
        if (failures <= retries) {
          await this.context.app.settle(5_000)
          continue
        }
        const advice = error instanceof AuthoringError ? error.advice : undefined
        const answer = await this.ask({
          stepId,
          title: what,
          detail: [firstLine(error), advice].filter(Boolean).join(' '),
          options: [
            { id: 'retry', label: 'Try again' },
            ...(byHand ? [{ id: 'done', label: 'I did it by hand' }] : []),
            { id: 'stop', label: 'Stop the run' },
          ],
        })
        if (answer === 'done') return 'done'
        if (answer !== 'retry') throw new StoppedError()
        failures = 0
      }
    }
  }
}

/** A step is only called passed when nothing about it failed and nothing is left to look at. */
export function outcomeOf(record: StepRecord, captureOnly: boolean): Outcome {
  if (record.state === 'blocked' || record.order === null) return 'NEEDS YOU'
  if (record.checks.some(({ status }) => status === 'fail')) return 'NEEDS YOU'
  const preview = record.checks.find(({ name }) => name === 'preview')
  if (preview?.status !== 'pass') return 'NEEDS YOU'
  if (record.target) {
    const trigger = record.checks.find(({ name }) => name === 'trigger')
    // Without this check, the run was stopped before the step was carried out.
    if (!trigger || (trigger.status === 'not-tested' && !captureOnly)) return 'NEEDS YOU'
  }
  return record.repairs.length > 0 ? 'REPAIRED' : 'PASSED'
}
