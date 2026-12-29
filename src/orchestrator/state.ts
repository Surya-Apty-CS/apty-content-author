import { stripVTControlCharacters } from 'node:util'
import { frameUrl, isGone } from '../app/frames.js'
import { SilentFrame } from '../browser/answers.js'
import type { Target } from '../app/screen.js'
import { HandedBack } from '../core/control.js'
import type { StepRecord } from '../core/ledger.js'
import { isMadeUp, type PlanStep } from '../core/plan.js'
import {
  AuthoringError,
  OtherWorkflow,
  StoppedError,
  ValueRefused,
  type ElementInfo,
  type Outcome,
} from '../core/types.js'
import { poll } from '../core/wait.js'
import { isKnownByPicture, isPlainSave } from '../policy/consequence.js'
import { hostAllowed, hostOf, judge, type Verdict } from '../policy/gate.js'
import { getProfile } from '../profiles/index.js'
import { saying } from './finder.js'
import { askAboutHost, askAboutHosts, type HostDeps } from './hosts.js'
import { RunRecords, type RunContext, type Work } from './records.js'

export interface AttemptOptions {
  byHand?: boolean
  retries?: number
  onReturn?: () => Promise<'done' | 'again'>
}

export const isRetriable = (error: unknown): error is Error =>
  (error instanceof AuthoringError && !(error instanceof OtherWorkflow)) ||
  isGone(error) ||
  (error instanceof Error && ['TimeoutError', 'Error'].includes(error.name))

export const firstLine = (error: Error): string => error.message.split('\n')[0]!

/** For whoever looks into a run: a time limit alone does not say what never came. */
export function whatFailed(error: Error): string {
  const awaited = /waiting for .+/.exec(stripVTControlCharacters(error.message))?.[0]
  return [firstLine(error), awaited].filter(Boolean).join(' ')
}

/** One act on one control in one state. Pressing a switch that is on is not what was allowed while it was off. */
const approvalOf = ({ action, sampleData }: PlanStep, info: ElementInfo): string =>
  JSON.stringify([
    action,
    sampleData,
    info.kind,
    info.consequence,
    action === 'click' ? info.selected : null,
    info.fingerprint,
  ])

/** Acts for a run: judges, asks, presses, and tries again. There is no other way to the application. */
export class RunState extends RunRecords {
  /** Allowed at most once per run, and spent before the press: a press that went wrong is not repeated. */
  saveSpent: boolean
  /** What a person allowed although the gate had doubts: for each step, this one control and doubt. */
  private readonly approved = new Map<string, string>()

  constructor(context: RunContext) {
    super(context)
    this.saveSpent = (context.ledger.entries?.() ?? []).some(({ type }) => type === 'save-spent')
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
    return verdict.kind === 'ask' && this.approved.get(step.id) === approvalOf(step, target.info)
      ? { kind: 'allow' }
      : verdict
  }

  /** Whether a step may be carried out. Where the gate has doubts, a person decides. */
  async permit(step: PlanStep, found: Target): Promise<boolean> {
    const { app } = this.context
    // One reading serves the verdict, the question and the approval, so all three are about the same control.
    let exact = await app.frames.call(found.frame, 'describe', found.info.id)
    // A menu can have closed. It is judged by what was seen, and again when it is open for the press.
    const read = () =>
      exact ? { ...exact, label: exact.isRecordData ? found.info.label : exact.label } : found.info
    let info = read()
    await this.needHost(await frameUrl(found.frame), step.id)
    let verdict = await this.judged(step, { frame: found.frame, info })
    if (verdict.kind === 'ask' && exact && isKnownByPicture(exact)) {
      // The picture that is asked about is the one that is there when it is pressed.
      exact = (await app.pointedAt({ frame: found.frame, info: exact }))?.info ?? exact
      info = read()
      verdict = await this.judged(step, { frame: found.frame, info })
    }
    if (verdict.kind === 'allow') return true
    if (verdict.kind === 'refuse') throw new AuthoringError(verdict.reason)
    if (verdict.kind === 'capture-only') {
      this.note(step.id, `${verdict.reason} It is captured and never pressed.`)
      return false
    }
    // Without a name in the question, only the frame around it says which one is meant.
    const isMarked = exact !== null && isKnownByPicture(exact)
    if (isMarked) await app.mark([{ frame: found.frame, info }])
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
    if (isMarked) await app.clearPointer()
    if (answer === 'stop') throw new StoppedError()
    if (answer === 'go' && exact) this.approved.set(step.id, approvalOf(step, info))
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
    try {
      await app.perform(live, step.action, step.sampleData, async now => {
        if ((await this.judged(step, now)).kind !== 'allow') {
          throw new AuthoringError(`"${step.label}" changed before it could be pressed.`, 'Try again.')
        }
      })
    } catch (error) {
      // Nobody asked for this value, and the step tells the user to enter their own.
      if (!(error instanceof ValueRefused && isMadeUp(step))) throw error
      this.note(step.id, 'The application did not take the made-up value, so the field may be empty.')
    }
  }

  /**
   * Leaves a final control to the person, and comes back once they pressed it. The tool never presses it. Returns
   * what the control received, which is null when its screen went with the press, or 'left' when they do not press it.
   */
  async leaveToPerson(step: PlanStep, target: Target, why: string): Promise<Work['events'] | 'left'> {
    const { app } = this.context
    let live = target
    const isPressed = async (): Promise<boolean> => {
      const now = await app.renew(live)
      if (await this.pressOf(live)) return true
      // It can be away for a while, for example while the person looks something up. That alone is no press.
      if (now && (now.info.id !== live.info.id || now.frame !== live.frame)) await app.watch((live = now))
      return false
    }
    const shown = await app.renew(target)
    if (shown) {
      live = await app.show(shown)
      await app.watch(live)
      await app.mark([live])
    }
    const { option } = await this.askFor(
      {
        stepId: step.id,
        title: `Your turn: press "${step.label}"`,
        detail: `${why} Press it in the application, and the work goes on by itself.`,
        options: [
          { id: 'done', label: 'I pressed it' },
          { id: 'leave', label: 'Go on without it' },
          { id: 'stop', label: 'Stop the run' },
        ],
      },
      {
        until: async signal => {
          await poll(isPressed, { timeout: Number.POSITIVE_INFINITY, interval: 150, signal })
          // What the person still does until the screen is ready is no taking over.
          await app.settle()
          return 'done'
        },
      },
    )
    if (option === 'stop') throw new StoppedError()
    await app.clearPointer()
    if (option !== 'done') return 'left'
    return (await this.pressOf(live))?.events ?? null
  }

  /**
   * How a watched control was pressed, or null as long as it was not. Nothing is known of what it received when
   * its page went with the press, also when another one was loaded in the same frame.
   */
  async pressOf({ frame, info }: Target): Promise<{ events: Work['events'] } | null> {
    try {
      const events = await this.context.app.frames.call(frame, 'events', info.id)
      return !events || events.mousedown + events.enterOrSpace > 0 ? { events } : null
    } catch (error) {
      if (isGone(error)) return { events: null }
      if (error instanceof SilentFrame) return null
      throw error
    }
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
    const allowed = approvalOf(step, info)
    this.saveSpent = true
    this.context.ledger.write({ type: 'save-spent', stepId: step.id })
    this.note(step.id, `"${info.label}" was allowed once by a person.`)
    await app.perform(live, 'click', null, async now => {
      const verdict = await this.judged(step, now, true)
      if (approvalOf(step, now.info) !== allowed || verdict.kind !== 'allow')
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
        this.context.ledger.write({ type: 'retry', stepId, what, detail: whatFailed(error) })
        if (failures <= retries) {
          await this.context.app.settle(5_000)
          continue
        }
        const advice = error instanceof AuthoringError ? error.advice : undefined
        const message = saying(await this.context.app.message())
        const answer = await this.ask({
          stepId,
          title: what,
          detail: [firstLine(error), advice, message].filter(Boolean).join(' '),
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
