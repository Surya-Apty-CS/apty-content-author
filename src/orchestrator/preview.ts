import { isGone } from '../app/frames.js'
import type { Target } from '../app/screen.js'
import { prove, type Proof } from '../checker/selection.js'
import { HandedBack } from '../core/control.js'
import { isDrawn, type PlanStep } from '../core/plan.js'
import { MAIN_SIDES, type Settings } from '../core/settings.js'
import { squash } from '../core/text.js'
import { AuthoringError, StoppedError, type CheckResult } from '../core/types.js'
import { poll, sleep } from '../core/wait.js'
import type { PreviewSign } from '../studio/playback.js'
import { applyCorrections, retarget } from './apply.js'
import { commit, keepEntryRules } from './commit.js'
import type { HumanQuestion } from './human.js'
import { firstLine, isRetriable, type RunState } from './state.js'
import { CORRECTED } from './records.js'
import { findCorrected } from './finder.js'
import { waysAfter, waysIn, type Way } from './ways.js'

const NEXT: ReadonlySet<string> = new Set(['CLICK_NEXT'])
/** Of nine points on the balloon, so many have to be in sight. */
const IN_SIGHT = 6
/** How often a preview that something else ended is played again without asking. */
const REPLAYS = 2
/** How much longer than for any other step Apty may take, because it waits for the rule of a branch. */
const FOR_A_RULE = 10_000
/**
 * How often a step may be missing for no reason of its own. When a preview starts, Studio's parts in the frames need
 * a while to find each other, and that can be longer than it waits for an element. A new start finds them ready.
 */
const LATE_STARTS = 2

/** What was wrong in a play, and what can be done about it before the next one. */
type Trouble =
  /** Apty did not get to the element, or to another one. `target` is the one meant, when it is on the screen. */
  | { kind: 'element'; stepId: string; target: Target | null }
  /** The step's selector also finds something on the screen before it. `better` is another one, if there is. */
  | { kind: 'look-alike'; stepId: string; better: Proof | null }
  | { kind: 'hidden-balloon'; stepId: string }
  /** A person said that the step is about another control, and here is its screen. */
  | { kind: 'other-control'; stepId: string }

type Balloon = Extract<PreviewSign, { kind: 'balloon' }>
type Arrival =
  | { kind: 'step'; index: number; sign: Balloon }
  | { kind: 'broken'; index: number }
  | { kind: 'end' }
  | { kind: 'elsewhere' }
/** What a coming step's selector found on the screen before, and which screen that was. */
interface Before {
  hit: Target | null
  screen: string
}

/** Nothing is wrong with the draft: a window came forward, or a person had the application. */
class Interrupted extends Error {
  constructor(
    readonly why: string,
    /** Whether a person would have to press a final button again for another play. */
    readonly needsPerson = false,
  ) {
    super(why)
    this.name = 'Interrupted'
  }
}

const result = (status: CheckResult['status'], detail: string): CheckResult => ({
  name: 'preview',
  status,
  detail,
})

const isSame = (a: Target, b: Target): boolean => a.frame === b.frame && a.info.id === b.info.id

/** Plays the saved draft from a fresh start, as a user would, and judges every balloon. */
class Preview {
  private readonly found: Trouble[] = []
  /** Whether it ended early, for something that can be put right. */
  private isCut = false

  /** `goal` is the last step that has to prove itself. It has done so once the next one shows up. */
  constructor(
    private readonly run: RunState,
    private readonly repairs: Repairs,
    private readonly goal: number,
  ) {}

  /** Waits for the first sign of any of these ways, or null when none came. */
  private async arrive(ways: readonly Way[]): Promise<Arrival | null> {
    const { control } = this.run
    for (;;) {
      const { interruptions } = control
      const arrival = await this.waitForSign(ways)
      // Throws when a person had the application, because the preview has to start over then.
      await control.checkpoint()
      if (arrival || control.interruptions === interruptions) return arrival
    }
  }

  private async waitForSign(ways: readonly Way[]): Promise<Arrival | null> {
    const { studio, config, signal, app } = this.run.context
    const steps = this.steps()
    const indexes = ways.map(({ to }) => to).filter(to => typeof to === 'number')
    const isWay = (to: Way['to']) => ways.some(way => way.to === to)
    const isBranched = ways.some(({ branches }) => branches.length > 0)
    const patience = indexes.map(at => (steps[at]!.optional ? (steps[at]!.settings.wait ?? 0) : 0))
    let endedSince = 0
    const found = await poll(
      async (): Promise<Arrival | 'ended' | null> => {
        const sign = await studio.previewSign()
        if (sign?.kind === 'broken') {
          const index = indexes.find(at => at + 1 === sign.order)
          return index === undefined ? null : { kind: 'broken', index }
        }
        if (sign) {
          const index = indexes.find(at => squash(steps[at]!.name) === squash(sign.stepName))
          if (index !== undefined) return { kind: 'step', index, sign }
          const isOwn = steps.some(({ name }) => squash(name) === squash(sign.stepName))
          if (!isOwn && isWay('elsewhere')) return { kind: 'elsewhere' }
        }
        // Waiting for a preview that is over would only cost time. A redrawn window can look like that, too.
        if (await studio.isPreviewing()) endedSince = 0
        else endedSince ||= Date.now()
        return endedSince && Date.now() - endedSince > 1_000 ? 'ended' : null
      },
      {
        timeout:
          (config.timing.previewSeconds + Math.max(0, ...patience)) * 1000 + (isBranched ? FOR_A_RULE : 0),
        interval: 150,
        signal,
      },
    )
    if (found === 'ended') return isWay('end') ? { kind: 'end' } : null
    if (found) await app.settle(2_000)
    return found || null
  }

  /** The element a stored selection leads to right now, by Apty's own lookup. */
  private async hitOf(stepId: string): Promise<Target | null> {
    const { app } = this.run.context
    const { selection } = this.run.record(stepId)
    if (!selection) return null
    const { hits } = await app.lookUp(selection)
    const hit = hits.find(({ result: found }) => found.chosenRendered && found.chosenId !== null)
    const info = hit && (await app.frames.call(hit.frame, 'describe', hit.result.chosenId!))
    return hit && info ? { frame: hit.frame, info } : null
  }

  /** The element the balloon belongs to, if it is still the one that was captured. */
  private async targetOf(stepId: string): Promise<{ target: Target | null; problem: string | null }> {
    const record = this.run.record(stepId)
    if (!record.selection) return { target: null, problem: 'The saved step has no element.' }
    const target = await this.hitOf(stepId)
    if (!target) return { target: null, problem: 'Its element is not on the screen.' }
    const same = this.run.isTargetOf(stepId, target.info)
    return {
      target,
      problem: same ? null : `The balloon is on "${target.info.label}", not on "${record.target!.label}".`,
    }
  }

  /** The steps as Studio has them, messages and branches included. */
  private steps(): PlanStep[] {
    return this.run.captured.map(id => this.run.planned(id))
  }

  /** What was wrong, in the order it came up, and what else ended the play before its time. */
  async play(): Promise<{ troubles: Trouble[]; problem: string | null; isComplete: boolean }> {
    const { studio, app, start, signal } = this.run.context
    // What an earlier play saw says nothing about the draft as it is now.
    for (const id of this.run.captured.slice(0, this.goal + 1)) this.run.forget(id, 'preview')
    await this.run.control.hold()
    // It starts from the first screen, so whatever a person did before does not matter.
    this.run.control.takeHandedOver()
    await start.reach(question => this.run.ask(question))
    await studio.startPreview(this.run.stored?.id ?? null)
    try {
      const last = await this.playSteps()
      return {
        troubles: last ? [...this.found, last] : this.found,
        problem: null,
        isComplete: !last && !this.isCut,
      }
    } catch (error) {
      if (!isRetriable(error) || signal.aborted || app.page.isClosed()) throw error
      return { troubles: this.found, problem: firstLine(error), isComplete: false }
    } finally {
      this.run.currentId = null
      if (!signal.aborted && !app.page.isClosed()) await studio.stopPreview()
    }
  }

  /** Returns what the preview cannot get past, if anything. The rest is collected on the way. */
  private async playSteps(): Promise<Trouble | null> {
    const { studio, signal } = this.run.context
    const steps = this.steps()
    const before = new Map<string, Before>()
    let ways = waysIn(steps)
    let at = -1
    let openTrigger: string | null = null
    const triggerWorked = () => {
      if (openTrigger)
        this.run.check(openTrigger, [
          { name: 'trigger', status: 'pass', detail: 'The preview moved on after it.' },
        ])
      openTrigger = null
    }
    while (at < steps.length - 1) {
      // Only the end is left when every step after a branch was taken out.
      const expected = ways.map(({ to }) => to).find(to => typeof to === 'number')
      const coming = expected === undefined ? null : steps[expected]!
      if (coming) {
        this.run.currentId = coming.id
        this.run.doing(coming.id, `Playing step ${expected! + 1} of ${steps.length}: ${coming.name}`)
      }
      for (const { to } of ways) {
        const id = typeof to === 'number' ? steps[to]!.id : null
        if (id && this.run.toRetarget.has(id) && (await this.isOnScreen(id)))
          return { kind: 'other-control', stepId: id }
      }

      const arrival = await this.arrive(ways)
      if (!arrival) await this.assertPlaying(at + 1)
      if (arrival?.kind === 'end' || arrival?.kind === 'elsewhere') {
        triggerWorked()
        const isEnd = arrival.kind === 'end'
        const passed = this.noteWay(ways, isEnd ? 'end' : 'elsewhere', isEnd ? 'the end' : 'another workflow')
        this.passOver(at + 1, steps.length, passed)
        return null
      }
      if (!arrival && at >= 0 && (await this.isStillAt(steps[at]!))) {
        const { id, name } = steps[at]!
        const why = `Apty did not notice that "${name}" was done.`
        this.run.check(id, [result('fail', why)])
        this.skipFrom(at + 1)
        throw new Interrupted(why, this.isCaptureOnly(id))
      }
      const index = arrival ? arrival.index : expected
      if (index === undefined) break
      const step = steps[index]!
      if (arrival?.kind === 'broken' && (await this.wasLate(step.id))) {
        if (at >= 0) throw new Interrupted('Studio was not ready in time for a frame.')
        // Nothing was pressed yet, so this is still a fresh start.
        await studio.startPreview(this.run.stored?.id ?? null)
        continue
      }
      if (arrival?.kind !== 'step') return this.notArrived(index, arrival?.kind === 'broken')
      triggerWorked()
      if (at >= this.goal) return null
      const passed = this.noteWay(ways, index, `"${step.name}"`)
      this.passOver(at + 1, index, passed)

      const { sign } = arrival
      let target: Target | null = null
      if (!isDrawn(step)) {
        const found = await this.judgeTarget(index, before.get(step.id))
        if ('kind' in found) return found
        target = found
      }
      const isSeen = await this.judgeBalloon(index, sign, target)
      this.run.move(step.id, 'previewed')
      this.repairs.cameUp(step.id)
      // Nobody can press a "Next" that is covered, so what can be done about it comes first.
      if (!isSeen && NEXT.has(this.run.record(step.id).trigger ?? '') && this.repairs.canShow(step.id)) {
        this.isCut = true
        this.skipFrom(index + 1)
        return null
      }
      const isFinal = this.isCaptureOnly(step.id)
      const wasPressed = this.run.record(step.id).performed
      if (isFinal && !wasPressed) {
        this.skipFrom(index + 1, 'The step before is never pressed, so the preview stops there.')
        return null
      }
      const stopHere = (): null => {
        const why = 'The step before was pressed once and is not pressed again, so the preview stops there.'
        this.skipFrom(index + 1, why)
        return null
      }
      if (isFinal && (index === steps.length - 1 || this.repairs.left.has(step.id))) return stopHere()

      ways = waysAfter(steps, index)
      before.clear()
      await this.remember(ways, before)
      // Apty notes for a moment longer that the step is shown, and loses a press that comes before that.
      await sleep(this.run.context.config.timing.readSeconds * 1000, signal)
      // Afterwards it could not be told apart any more: the last step ends the preview as well.
      await this.run.control.hold()
      await this.assertPlaying(index)
      try {
        if (!(await this.act(step, target, sign, index === steps.length - 1))) return stopHere()
      } catch (error) {
        // The balloon was right, and still nobody gets past it.
        if (isRetriable(error) && !signal.aborted) {
          this.run.check(step.id, [result('fail', firstLine(error))])
          this.skipFrom(index + 1)
        }
        throw error
      }
      if (this.isTriggerOpen(step.id)) openTrigger = step.id
      at = index
    }
    const ended = await poll(async () => (await studio.previewSign()) === null, { timeout: 5_000, signal })
    if (ended) triggerWorked()
    else {
      const detail = 'The preview still showed a balloon after it, so nothing ends the workflow.'
      this.run.check(steps[at]!.id, [{ name: 'trigger', status: 'fail', detail }])
    }
    return null
  }

  private isCaptureOnly(stepId: string): boolean {
    return this.run.work.get(stepId)?.captureOnly ?? !this.run.record(stepId).performed
  }

  private async remember(ways: readonly Way[], before: Map<string, Before>): Promise<void> {
    const screen = await this.run.context.app.screenKey()
    for (const { to } of ways) {
      const id = typeof to === 'number' ? this.run.captured[to] : undefined
      if (id) before.set(id, { hit: await this.hitOf(id), screen })
    }
  }

  /** Whether the balloon of a step that was carried out is still up. Then nothing is wrong with the step after it. */
  private async isStillAt(step: PlanStep): Promise<boolean> {
    const sign = await this.run.context.studio.previewSign()
    return sign?.kind === 'balloon' && squash(sign.stepName) === squash(step.name)
  }

  /** Whether a step that Studio calls missing is there all the same, in a frame, and is worth another start. */
  private async wasLate(stepId: string): Promise<boolean> {
    if (!this.run.record(stepId).selection?.framePath.length) return false
    const { target, problem } = await this.targetOf(stepId)
    return target !== null && problem === null && this.repairs.mayStartAgain(stepId)
  }

  private async notArrived(index: number, isBroken: boolean): Promise<Trouble> {
    const stepId = this.run.captured[index]!
    const why = isBroken
      ? 'Apty could not find the element and showed its recovery card.'
      : 'Its balloon did not appear.'
    this.run.check(stepId, [result('fail', why)])
    this.skipFrom(index + 1)
    const work = this.run.work.get(stepId)
    const known = isDrawn(this.run.planned(stepId)) ? null : (await this.targetOf(stepId)).target
    const target = known ?? (work ? await this.run.context.app.renew(work.target) : null)
    return { kind: 'element', stepId, target }
  }

  /** Which way a play took through the branches. The other one stays untested, and the report says so. */
  private noteWay(ways: readonly Way[], arrivedAt: Way['to'], where: string): ReadonlySet<string> {
    const taken = ways.filter(({ to }) => to === arrivedAt)
    const branches = taken[0]?.branches ?? []
    for (const { id, held } of branches) {
      const isClear = taken.length === 1
      const detail = isClear
        ? `Its rule ${held ? 'held' : 'did not hold'}, so the preview went on to ${where}.`
        : `The preview went on to ${where}. More than one way leads there, so it is open which one it took.`
      this.run.check(id, [result('pass', detail)])
      this.run.move(id, 'previewed')
      const other = isClear ? `while its rule ${held ? 'does not hold' : 'holds'}` : 'both ways'
      this.run.note(id, `Only one way of this branch was played. Try it ${other}, too.`)
    }
    return new Set(branches.map(({ id }) => id))
  }

  private passOver(from: number, to: number, passed: ReadonlySet<string>): void {
    for (const id of this.run.captured.slice(from, to)) {
      if (passed.has(id)) continue
      const why =
        passed.size > 0 ? 'A branch led past this step' : 'It is optional and its control did not come up'
      this.run.check(id, [result('not-tested', `${why}, so it was not played.`)])
    }
  }

  /** Nothing is held against a step, or for it, once something else has ended the preview. */
  private async assertPlaying(index: number): Promise<void> {
    const { studio, signal } = this.run.context
    // For a moment, a window that is being redrawn looks as if it were over.
    if (await poll(() => studio.isPreviewing(), { timeout: 1_000, interval: 100, signal })) return
    this.skipFrom(index, 'The preview was ended before this step, so it was not tested.')
    throw new Interrupted('The preview was ended by something else, most likely another window or tab.')
  }

  private isTriggerOpen(stepId: string): boolean {
    return this.run
      .record(stepId)
      .checks.some(({ name, status }) => name === 'trigger' && ['caution', 'not-tested'].includes(status))
  }

  private async isOnScreen(stepId: string): Promise<boolean> {
    const { app, config, signal } = this.run.context
    const step = this.run.planned(stepId)
    const found = await poll(async () => (await findCorrected(step, app)) !== null, {
      timeout: config.timing.findSeconds * 1000,
      interval: 250,
      signal,
    })
    return found === true
  }

  /** The element a balloon belongs to, or what is wrong with it. */
  private async judgeTarget(index: number, before: Before | undefined): Promise<Target | Trouble> {
    const stepId = this.run.captured[index]!
    const { target, problem } = await this.targetOf(stepId)
    if (!target || problem) {
      this.run.check(stepId, [result('fail', problem ?? 'Its element is not on the screen.')])
      this.skipFrom(index + 1)
      return { kind: 'element', stepId, target: null }
    }
    // Another selector can only be tried out now, while the element is on the screen.
    if (await this.isLookAlike(stepId, target, before))
      this.found.push({ kind: 'look-alike', stepId, better: await this.repairs.better(stepId, target) })
    return target
  }

  /** What only the preview can show: a control on the screen before that looks the same. */
  private async isLookAlike(stepId: string, target: Target, before: Before | undefined): Promise<boolean> {
    const { app } = this.run.context
    const isAlike =
      Boolean(before?.hit && !isSame(before.hit, target)) && (await app.screenKey()) !== before?.screen
    this.run.check(stepId, [
      isAlike
        ? {
            name: 'next-screen',
            status: 'fail',
            detail:
              'Its selector also finds a control on the screen before, so the balloon can show up there for a moment.',
          }
        : { name: 'next-screen', status: 'pass', detail: 'Its selector finds nothing on the screen before.' },
    ])
    return isAlike
  }

  /** Whether a user can read the balloon, and whether it looks as it was meant to. */
  private async judgeBalloon(index: number, sign: Balloon, target: Target | null): Promise<boolean> {
    const { studio, signal } = this.run.context
    const stepId = this.run.captured[index]!
    let inSight = 0
    await poll(
      async () => {
        inSight = await studio.balloonReach(sign.frame).catch(() => 0)
        return inSight >= IN_SIGHT
      },
      { timeout: 1_500, interval: 100, signal },
    )
    const isSeen = inSight >= IN_SIGHT
    if (!isSeen) await this.assertPlaying(index)
    this.run.check(stepId, [
      {
        name: 'balloon',
        status: isSeen ? 'pass' : 'fail',
        detail: isSeen
          ? 'The balloon is in sight.'
          : 'The balloon is covered or off the screen, so a user cannot read it.',
      },
    ])
    if (!isSeen) this.found.push({ kind: 'hidden-balloon', stepId })
    await this.judgeLook(stepId, sign)
    const where = !target
      ? 'Its message appeared.'
      : sign.frame === target.frame
        ? 'Its balloon appeared on the right element.'
        : 'Its balloon appeared, drawn by another frame than the element.'
    this.run.check(stepId, [result('pass', where)])
    return isSeen
  }

  /** The highlight and the extra buttons. Those are looked at only, because a press would leave the workflow. */
  private async judgeLook(stepId: string, sign: Balloon): Promise<void> {
    const { studio, signal } = this.run.context
    const { action, settings } = this.run.planned(stepId)
    const highlight = action === 'message' ? 'none' : settings.highlight
    const labels = settings.buttons.map(({ label }) => label)
    if (highlight === 'none' && labels.length === 0) return
    let wrong: string[] = []
    await poll(
      async () => {
        const missing = await studio.missingButtons(sign.frame, labels).catch(() => labels)
        const isHighlighted = highlight === 'none' || (await studio.showsHighlight(highlight))
        wrong = [
          ...(isHighlighted ? [] : ['The highlight does not show.']),
          ...missing.map(label => `The button "${label}" does not show.`),
        ]
        return wrong.length === 0
      },
      { timeout: 1_500, interval: 100, signal },
    )
    const seen = [highlight !== 'none' && 'highlight', labels.length > 0 && 'extra buttons'].filter(Boolean)
    this.run.check(stepId, [
      {
        name: 'look',
        status: wrong.length === 0 ? 'pass' : 'fail',
        detail:
          wrong.join(' ') ||
          `The balloon shows its ${seen.join(' and ')}. What a button opens was not tried.`,
      },
    ])
  }

  /** Returns false when the step is the person's to do, and they did not do it. */
  private async act(step: PlanStep, target: Target | null, sign: Balloon, isLast: boolean): Promise<boolean> {
    const { app, studio } = this.run.context
    const { trigger } = this.run.record(step.id)
    if (target && this.isCaptureOnly(step.id)) {
      const why =
        'The preview plays the workflow from the start. What comes after this step can only be tested once it is pressed again, which stores another record.'
      // From here on. It can be away already when the person is asked, and that alone is no press.
      await app.watch(target).catch((error: unknown) => {
        // It can be gone with its frame already, because the person was quick.
        if (!isGone(error)) throw error
      })
      if ((await this.run.leaveToPerson(step, target, why)) === 'left') {
        this.repairs.left.add(step.id)
        return false
      }
    } else if (target) await this.perform(step, target)
    if (trigger && NEXT.has(trigger)) {
      const now = (await studio.previewSign()) ?? sign
      if (now.kind !== 'balloon') return true
      await studio.pressPreviewButton(now.frame, isLast && now.hasDone ? 'done' : 'next')
    }
    if (!target) return true
    app.takeSurprises()
    await this.run.assertInside(step)
    return true
  }

  private async perform(step: PlanStep, target: Target): Promise<void> {
    const { app } = this.run.context
    try {
      await this.run.perform(step, target)
      if (target.info.expanded === true && step.action === 'click') {
        // It was open already, and the click has just closed it.
        const now = await app.renew(target)
        if (now && (await app.state(now)).expanded === false) await this.run.perform(step, now)
      }
    } catch (error) {
      if (!(error instanceof AuthoringError)) throw error
      throw new AuthoringError(
        `During the preview, "${step.name}" could not be carried out. ${error.message}`,
        error.advice,
      )
    }
  }

  private skipFrom(from: number, why = 'The preview did not get this far.'): void {
    for (const id of this.run.captured.slice(from)) this.run.check(id, [result('not-tested', why)])
  }
}

/** What was tried for each problem, so that no repair is tried twice. */
class Repairs {
  private readonly selectors = new Map<string, Set<string>>()
  private readonly sides = new Map<string, number>()
  private readonly starts = new Map<string, number>()
  private readonly renamed = new Set<string>()
  /** Final controls a person does not want to press again for the preview. */
  readonly left = new Set<string>()

  constructor(private readonly run: RunState) {}

  mayStartAgain(stepId: string): boolean {
    const count = this.starts.get(stepId) ?? 0
    this.starts.set(stepId, count + 1)
    return count < LATE_STARTS
  }

  cameUp(stepId: string): void {
    this.starts.delete(stepId)
  }

  /** Returns whether playing again can have another result. */
  async attempt(trouble: Trouble): Promise<boolean> {
    const { run } = this
    const { stepId } = trouble
    const order = run.captured.indexOf(stepId) + 1
    const { studio, ledger, app } = run.context
    if (trouble.kind === 'other-control') {
      const step = ledger.plan.steps.find(({ id }) => id === stepId)!
      const target = await findCorrected(step, app)
      if (!target) return false
      await retarget(run, stepId, target)
      return true
    }
    if (trouble.kind === 'hidden-balloon') return this.show(stepId)
    if (trouble.kind === 'element' && trouble.target && (await this.renameFrames(stepId, trouble.target)))
      return true
    const better =
      trouble.kind === 'look-alike'
        ? trouble.better
        : trouble.target && (await this.better(stepId, trouble.target))
    if (!better) return false
    this.selectors.get(stepId)?.add(better.selection.selector)
    await studio.editSelection(order, { selector: better.selection.selector })
    const stored = await run.save()
    run.record(stepId).selection = stored.steps[order - 1]?.selection ?? null
    run.repaired(stepId, 'Its selector was replaced after the preview.')
    return true
  }

  /**
   * After the page has loaded again, a frame can have another name than the one Studio stored. Then no selector for the
   * element helps. All steps in that frame have the same path, so they are put right together.
   */
  private async renameFrames(stepId: string, target: Target): Promise<boolean> {
    const { run } = this
    const { app, studio } = run.context
    const { selection } = run.record(stepId)
    if (!selection || this.renamed.has(stepId)) return false
    if ((await app.lookUp(selection)).frames > 0) return false
    const framePath = await app.frames.path(target.frame)
    const key = selection.framePath.join('\n')
    if (framePath.length !== selection.framePath.length || framePath.join('\n') === key) return false
    const ids = run.captured.filter(id => run.record(id).selection?.framePath.join('\n') === key)
    for (const id of ids) {
      this.renamed.add(id)
      await studio.editSelection(run.captured.indexOf(id) + 1, { framePath })
    }
    const stored = await run.save()
    for (const id of ids) {
      run.record(id).selection = stored.steps[run.captured.indexOf(id)]?.selection ?? null
      run.repaired(id, 'The frame in its selector was replaced after the preview.')
    }
    return true
  }

  /** A selector that was not used for this step yet and works right now. */
  async better(stepId: string, target: Target): Promise<Proof | null> {
    const { app, config } = this.run.context
    const used = this.selectors.get(stepId) ?? new Set([this.run.record(stepId).selection?.selector ?? ''])
    this.selectors.set(stepId, used)
    return used.size < 3 ? prove(app, target, config.profiles, used) : null
  }

  /** Whether anything is left to try for a balloon nobody can see. */
  canShow(stepId: string): boolean {
    if (!this.run.work.has(stepId)) return false
    return !this.run.planned(stepId).settings.scroll || (this.sides.get(stepId) ?? 0) < MAIN_SIDES.length
  }

  /** Tries the next thing that can bring a hidden balloon into sight, or returns false when none is left. */
  private async show(stepId: string): Promise<boolean> {
    const { run } = this
    if (!this.canShow(stepId)) return false
    const { settings } = run.planned(stepId)
    const at = this.sides.get(stepId) ?? 0
    const side = MAIN_SIDES[at]
    let change: Partial<Settings>
    let what: string
    if (!settings.scroll) {
      change = { scroll: true }
      what = 'scrolling to its element was turned on'
    } else if (side) {
      this.sides.set(stepId, at + 1)
      change = { side }
      what = `it was moved to the ${side.toLowerCase()} side`
    } else return false
    const text = `Its balloon was hidden, so ${what}.`
    run.adjust(stepId, { settings: { ...settings, ...change } }, text)
    await commit(run, [stepId])
    run.repaired(stepId, text)
    return true
  }
}

/**
 * Previews, repairs what the preview shows to be wrong, and previews again. Returns `corrected` when a person
 * asked for a change meanwhile, which has to be carried out first.
 */
export async function previewAll(run: RunState): Promise<'done' | 'corrected'> {
  const { ledger, listener, signal, conversation, human } = run.context
  const repairs = new Repairs(run)
  /** Whether what a person typed made a difference. A refused correction is no reason to play again. */
  const isCorrected = async (): Promise<boolean> => {
    if (!conversation?.isWaiting) return false
    const { plan } = ledger
    await applyCorrections(run)
    return ledger.plan !== plan
  }
  const first = run.captured[0]!
  const repairCounts = (): number[] => run.captured.map(id => run.record(id).repairs.length)
  let interruptions = 0
  let goal = Number.POSITIVE_INFINITY
  for (let round = 1; ; round++) {
    const extent = goal + 1 < run.captured.length ? `, up to step ${goal + 1}` : ''
    listener.phase(round === 1 ? 'Preview from a fresh start' : `Preview again (${round})${extent}`)
    let count = 0
    await run.attempt(first, 'The draft could not be opened again', async () => {
      const stored = await run.reopen()
      count = stored.steps.length
      if (count === run.captured.length) await keepEntryRules(run, stored)
    })
    if (count !== run.captured.length)
      throw new AuthoringError(`The saved draft has ${count} steps, not ${run.captured.length}.`)
    let troubles: Trouble[] = []
    let problem: string | null
    let isComplete = false
    try {
      const preview = new Preview(run, repairs, goal)
      goal = Number.POSITIVE_INFINITY
      ;({ troubles, problem, isComplete } = await run.timed('preview', `round ${round}`, () =>
        preview.play(),
      ))
    } catch (error) {
      if (signal.aborted) throw new StoppedError()
      if (error instanceof HandedBack || error instanceof Interrupted) {
        problem =
          error instanceof Interrupted ? error.why : 'You had the application while the preview was playing.'
        if (await isCorrected()) return 'corrected'
        const needsPerson = error instanceof Interrupted && error.needsPerson
        if (!needsPerson && interruptions++ < REPLAYS) {
          human.tell(`${problem} It is played again from the start.`)
          continue
        }
      } else throw error
    }
    if (await isCorrected()) return 'corrected'
    const before = repairCounts()
    let isRepaired = false
    for (const trouble of troubles) {
      try {
        isRepaired = (await repairs.attempt(trouble)) || isRepaired
      } catch (error) {
        if (signal.aborted || !isRetriable(error)) throw error
        problem = firstLine(error)
      }
    }
    if (isRepaired) {
      // The steps after the last repair have proved themselves. A person need not press their final buttons again.
      if (isComplete) goal = repairCounts().findLastIndex((count, index) => count > before[index]!)
      continue
    }
    // What nothing helped against stays in the report. Only what the preview cannot get past is a question.
    const barrier = troubles.find(({ kind }) => kind === 'element' || kind === 'other-control')
    if (!barrier && !problem) return 'done'

    const stepId = barrier?.stepId ?? null
    const detail = stepId ? run.record(stepId).checks.find(({ name }) => name === 'preview')?.detail : problem
    const question: HumanQuestion = {
      stepId,
      title: 'The preview did not get through',
      detail: detail ?? '',
      options: [
        { id: 'again', label: 'Preview again' },
        { id: 'leave', label: 'Finish, and list it as open' },
      ],
    }
    let answer: string
    do {
      answer = await run.ask(question, true)
      if (await isCorrected()) return 'corrected'
    } while (answer === CORRECTED)
    if (answer !== 'again') {
      for (const id of run.captured) {
        if (!run.record(id).checks.some(({ name }) => name === 'preview')) {
          run.check(id, [result('not-tested', 'The preview did not get this far.')])
        }
      }
      return 'done'
    }
    interruptions = 0
  }
}
