import type { Target } from '../app/driver.js'
import { prove } from '../checker/selection.js'
import { HandedBack } from '../core/control.js'
import { squash } from '../core/text.js'
import { AuthoringError, StoppedError, type CheckResult } from '../core/types.js'
import { poll } from '../core/wait.js'
import { BALLOON_SIDES, type PreviewSign } from '../studio/driver.js'
import { applyCorrections, retarget } from './apply.js'
import { commit } from './commit.js'
import type { HumanQuestion } from './human.js'
import { CORRECTED, type RunState } from './state.js'
import { decide, rank, sameControl } from './target.js'

const NEXT: ReadonlySet<string> = new Set(['CLICK_NEXT'])
/** Of nine points on the balloon, so many have to be in sight. */
const IN_SIGHT = 6
/** How often a preview that something else ended is played again without asking. */
const REPLAYS = 2

/** What stopped the play, and what can be done about it before the next one. */
type Trouble =
  /** Apty did not get to the element, or to another one. `target` is the one meant, when it is on the screen. */
  | { kind: 'element'; stepId: string; target: Target | null }
  /** The step's selector also finds something on the screen before it. */
  | { kind: 'look-alike'; stepId: string; target: Target }
  | { kind: 'hidden-balloon'; stepId: string }
  /** A person said that the step is about another control, and here is its screen. */
  | { kind: 'other-control'; stepId: string }

/** Nothing is wrong with the draft: a window came forward, or a person had the application. */
class Interrupted extends Error {
  constructor(readonly why: string) {
    super(why)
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
  constructor(
    private readonly run: RunState,
    /** Problems that could not be repaired. They stay in the report, and the rest is still played. */
    private readonly accepted: ReadonlySet<string>,
  ) {}

  private async signFor(name: string, order: number): Promise<PreviewSign | null> {
    const { control } = this.run
    for (;;) {
      const { interruptions } = control
      const sign = await this.waitForSign(name, order)
      // Throws when a person had the application, because the preview has to start over then.
      await control.checkpoint()
      if (sign || control.interruptions === interruptions) return sign
    }
  }

  private async waitForSign(name: string, order: number): Promise<PreviewSign | null> {
    const { studio, config, signal, app } = this.run.context
    let endedSince = 0
    const found = await poll(
      async () => {
        const sign = await studio.previewSign()
        if (sign?.kind === 'broken') return sign.order === order ? sign : null
        if (sign && squash(sign.stepName) === squash(name)) return sign
        // Waiting for a preview that is over would only cost time. A redrawn window can look like that, too.
        if (await studio.isPreviewing()) endedSince = 0
        else endedSince ||= Date.now()
        return endedSince && Date.now() - endedSince > 1_000 ? 'ended' : null
      },
      { timeout: config.timing.previewSeconds * 1000, interval: 150, signal },
    )
    if (found === 'ended') return null
    if (found) await app.settle(2_000)
    return found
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
    const same = sameControl(target.info, record.target)
    return {
      target,
      problem: same ? null : `The balloon is on "${target.info.label}", not on "${record.target!.label}".`,
    }
  }

  private nameOf(stepId: string): string {
    return this.run.context.ledger.plan.steps.find(({ id }) => id === stepId)!.name
  }

  async play(): Promise<Trouble | null> {
    const { studio, app, config, signal } = this.run.context
    const { captured } = this.run
    await this.run.control.hold()
    // It starts from the first screen, so whatever a person did before does not matter.
    this.run.control.takeHandedOver()
    await app.goto(config.application.startUrl)
    await studio.startPreview()
    /** What the coming step's selector found on the screen before, and which screen that was. */
    let before: { hit: Target | null; screen: string } | null = null
    try {
      for (const [index, stepId] of captured.entries()) {
        this.run.currentId = stepId
        this.run.doing(stepId, `Playing step ${index + 1} of ${captured.length}: ${this.nameOf(stepId)}`)
        const record = this.run.record(stepId)
        const isLast = index === captured.length - 1
        if (this.run.toRetarget.has(stepId) && (await this.isOnScreen(stepId)))
          return { kind: 'other-control', stepId }

        const sign = await this.signFor(this.nameOf(stepId), index + 1)
        if (sign?.kind !== 'balloon') {
          if (!sign) await this.assertPlaying(index)
          const why = sign
            ? 'Apty could not find the element and showed its recovery card.'
            : 'Its balloon did not appear.'
          this.run.check(stepId, [result('fail', why)])
          this.skipFrom(index + 1)
          const work = this.run.work.get(stepId)
          const { target: known } = await this.targetOf(stepId)
          return { kind: 'element', stepId, target: known ?? (work ? await app.renew(work.target) : null) }
        }
        const { target, problem } = await this.targetOf(stepId)
        if (!target || problem) {
          this.run.check(stepId, [result('fail', problem ?? 'Its element is not on the screen.')])
          this.skipFrom(index + 1)
          return { kind: 'element', stepId, target: null }
        }
        const trouble = await this.judge(index, target, sign, before)
        if (trouble && !this.accepted.has(`${trouble.kind} ${stepId}`)) {
          this.skipFrom(index)
          return trouble
        }
        this.run.check(stepId, [
          result(
            'pass',
            sign.frame === target.frame
              ? 'Its balloon appeared on the right element.'
              : 'Its balloon appeared, drawn by another frame than the element.',
          ),
        ])
        this.run.move(stepId, 'previewed')

        const captureOnly = this.run.work.get(stepId)?.captureOnly ?? !record.performed
        if (captureOnly) {
          const why = record.performed
            ? 'The step before was pressed once and is not pressed again, so the preview stops there.'
            : 'The step before is never pressed, so the preview stops there.'
          if (!isLast) this.skipFrom(index + 1, why)
          return null
        }
        const nextId = captured[index + 1]
        before = nextId ? { hit: await this.hitOf(nextId), screen: await app.screenKey() } : null
        // Afterwards it could not be told apart any more: the last step ends the preview as well.
        await this.run.control.hold()
        await this.assertPlaying(index)
        await this.act(stepId, target, sign, isLast)
        if (this.isTriggerOpen(stepId)) {
          if (!nextId || (await this.signFor(this.nameOf(nextId), index + 2))?.kind === 'balloon') {
            this.run.check(stepId, [
              { name: 'trigger', status: 'pass', detail: 'The preview moved on after it.' },
            ])
          }
        }
      }
      const ended = await poll(async () => (await studio.previewSign()) === null, { timeout: 5_000, signal })
      if (!ended) this.run.note(null, 'The preview still showed a balloon after the last step.')
      return null
    } finally {
      this.run.currentId = null
      if (!signal.aborted && !app.page.isClosed()) await studio.stopPreview()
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
    const { app, ledger, config, signal } = this.run.context
    const step = ledger.plan.steps.find(({ id }) => id === stepId)!
    const found = await poll(
      async () => decide(rank(step, await app.inventory(), ({ info }) => info)).kind === 'certain',
      { timeout: config.timing.findSeconds * 1000, interval: 250, signal },
    )
    return found === true
  }

  /** What only the preview can show: a hidden balloon, and a control on the old screen that looks the same. */
  private async judge(
    index: number,
    target: Target,
    sign: Extract<PreviewSign, { kind: 'balloon' }>,
    before: { hit: Target | null; screen: string } | null,
  ): Promise<Trouble | null> {
    const { studio, app, signal } = this.run.context
    const stepId = this.run.captured[index]!
    if (before?.hit && !isSame(before.hit, target) && (await app.screenKey()) !== before.screen) {
      this.run.check(stepId, [
        {
          name: 'next-screen',
          status: 'fail',
          detail:
            'Its selector also finds a control on the screen before, so the balloon can show up there for a moment.',
        },
      ])
      return { kind: 'look-alike', stepId, target }
    }
    this.run.check(stepId, [
      { name: 'next-screen', status: 'pass', detail: 'Its selector finds nothing on the screen before.' },
    ])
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
    return isSeen ? null : { kind: 'hidden-balloon', stepId }
  }

  private async act(
    stepId: string,
    target: Target,
    sign: Extract<PreviewSign, { kind: 'balloon' }>,
    isLast: boolean,
  ): Promise<void> {
    const { app, studio, ledger } = this.run.context
    const step = ledger.plan.steps.find(({ id }) => id === stepId)!
    const record = this.run.record(stepId)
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
    if (record.trigger && NEXT.has(record.trigger)) {
      const now = (await studio.previewSign()) ?? sign
      if (now.kind !== 'balloon') return
      await studio.pressPreviewButton(now.frame, isLast && now.hasDone ? 'done' : 'next')
    }
    app.takeSurprises()
    this.run.assertInside(step)
  }

  private skipFrom(from: number, why = 'The preview did not get this far.'): void {
    for (const id of this.run.captured.slice(from)) this.run.check(id, [result('not-tested', why)])
  }
}

/** What was tried for each problem, so that no repair is tried twice. */
class Repairs {
  /** Problems nothing helped against. */
  readonly accepted = new Set<string>()
  private readonly selectors = new Map<string, Set<string>>()
  private readonly sides = new Map<string, number>()

  constructor(private readonly run: RunState) {}

  /** Returns whether playing again can have another result. */
  async attempt(trouble: Trouble): Promise<boolean> {
    const { run } = this
    const { stepId } = trouble
    const order = run.captured.indexOf(stepId) + 1
    const { studio, ledger, app, config } = run.context
    if (trouble.kind === 'other-control') {
      const step = ledger.plan.steps.find(({ id }) => id === stepId)!
      const decision = decide(rank(step, await app.inventory(), ({ info }) => info))
      if (decision.kind !== 'certain') return false
      await retarget(run, stepId, decision.item)
      return true
    }
    if (trouble.kind === 'hidden-balloon') {
      const work = run.work.get(stepId)
      const at = this.sides.get(stepId) ?? 0
      const side = BALLOON_SIDES[at]
      if (!work || !side) return this.accept(trouble)
      this.sides.set(stepId, at + 1)
      work.settings = { ...work.settings, position: side }
      await commit(run, [stepId])
      run.repaired(stepId, `Its balloon was hidden, so it was moved to the ${side.toLowerCase()} side.`)
      return true
    }
    const { target } = trouble
    if (!target) return false
    const used = this.selectors.get(stepId) ?? new Set([run.record(stepId).selection?.selector ?? ''])
    this.selectors.set(stepId, used)
    const better = used.size < 3 ? await prove(app, target, config.profiles, used) : null
    if (!better) return trouble.kind === 'look-alike' && this.accept(trouble)
    used.add(better.selection.selector)
    await studio.editSelector(order, better.selection.selector)
    const stored = await studio.save(ledger.plan.workflowName)
    run.record(stepId).selection = stored.steps[order - 1]?.selection ?? null
    run.repaired(stepId, 'Its selector was replaced after the preview.')
    return true
  }

  private accept({ kind, stepId }: Trouble): true {
    this.accepted.add(`${kind} ${stepId}`)
    return true
  }
}

/**
 * Previews, repairs what the preview shows to be wrong, and previews again. Returns `corrected` when a person
 * asked for a change meanwhile, which has to be carried out first.
 */
export async function previewAll(run: RunState): Promise<'done' | 'corrected'> {
  const { studio, ledger, listener, signal, conversation, human } = run.context
  const repairs = new Repairs(run)
  /** Whether what a person typed made a difference. A refused correction is no reason to play again. */
  const isCorrected = async (): Promise<boolean> => {
    if (!conversation?.isWaiting) return false
    const { plan } = ledger
    await applyCorrections(run)
    return ledger.plan !== plan
  }
  let interruptions = 0
  for (let round = 1; ; round++) {
    listener.phase(round === 1 ? 'Preview from a fresh start' : `Preview again (${round})`)
    const stored = await studio.reopen(ledger.plan.workflowName)
    run.stored = stored
    if (stored.steps.length !== run.captured.length) {
      throw new AuthoringError(
        `The saved draft has ${stored.steps.length} steps, not ${run.captured.length}.`,
      )
    }
    let trouble: Trouble | null = null
    let problem: string | null = null
    try {
      trouble = await run.timed('preview', `round ${round}`, () => new Preview(run, repairs.accepted).play())
    } catch (error) {
      if (signal.aborted) throw new StoppedError()
      if (error instanceof HandedBack || error instanceof Interrupted) {
        problem =
          error instanceof Interrupted ? error.why : 'You had the application while the preview was playing.'
        if (await isCorrected()) return 'corrected'
        if (interruptions++ < REPLAYS) {
          human.tell(`${problem} It is played again from the start.`)
          continue
        }
      } else if (error instanceof AuthoringError) problem = error.message
      else throw error
    }
    if (await isCorrected()) return 'corrected'
    if (!trouble && !problem) return 'done'
    if (trouble && (await repairs.attempt(trouble))) continue

    const stepId = trouble?.stepId ?? null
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
