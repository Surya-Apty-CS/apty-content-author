import { prove } from '../checker/selection.js'
import { checkTrigger, chooseTrigger } from '../checker/trigger.js'
import type { PlanStep } from '../core/plan.js'
import {
  AuthoringError,
  StoppedError,
  type ActionKind,
  type ElementInfo,
  type WatchedEvents,
} from '../core/types.js'
import { hostAllowed, judge } from '../policy/gate.js'
import { getProfile } from '../profiles/index.js'
import type { Target } from '../app/driver.js'
import { commit } from './commit.js'
import { find } from './finder.js'
import type { RunState, Work } from './state.js'

/** Entries of a menu or list that closes as soon as one is chosen. */
const isPassing = (info: ElementInfo): boolean =>
  info.kind === 'option' ||
  (info.kind === 'menu-item' && info.menuPath.length === 0 && info.expanded === null && info.section === '')

/** Whether the action can take the screen away, and with it every element that still has to be checked. */
export function mayLeave(action: ActionKind, info: ElementInfo): boolean {
  if (!['click', 'press-enter', 'right-click'].includes(action)) return false
  if (info.kind === 'menu-item' && info.expanded !== null) return false
  return !isPassing(info)
}

export class Author {
  /** Captured or changed since the last save. */
  private open: string[] = []

  constructor(private readonly run: RunState) {}

  async all(steps: readonly PlanStep[], from: number): Promise<void> {
    for (const [index, step] of steps.entries()) {
      if (index < from) continue
      this.run.context.listener.phase(`Step ${index + 1} of ${steps.length}: ${step.name}`)
      await this.one(step, index === steps.length - 1, steps[index - 1] ?? null)
    }
    await this.save()
  }

  private async save(): Promise<void> {
    const ids = this.open
    if (ids.length === 0) return
    await this.run.attempt(ids[0]!, 'The draft could not be saved', () => commit(this.run, ids))
    this.open = []
  }

  private async ensureCapturing(stepId: string): Promise<void> {
    const { studio } = this.run.context
    await this.run.attempt(stepId, 'Studio is not capturing', async () => {
      if (!(await studio.isCapturing())) {
        if (this.run.captured.length === 0) await studio.startWorkflow()
        else await studio.addStepsAtEnd()
      }
      // While paused, clicks reach the application as usual.
      await studio.pause()
    })
  }

  private async one(step: PlanStep, isLast: boolean, before: PlanStep | null): Promise<void> {
    const { run } = this
    const { app, assistant, config } = run.context
    await this.ensureCapturing(step.id)

    if (before && run.work.get(before.id)?.captureOnly) {
      run.context.human.tell(
        `"${before.label}" is never pressed by this tool. If the next step needs it and it is safe, press it yourself.`,
      )
    }
    const found = await find(step, {
      app,
      assistant,
      ask: question => run.ask(question),
      timeout: config.timing.findSeconds * 1000,
    })
    if (!found) {
      run.update(step.id, { state: 'blocked', note: 'You left this step out.' })
      return
    }
    const { target } = found
    const { info } = target
    run.update(step.id, {
      state: 'target-found',
      target: { label: info.label, kind: info.kind, section: info.section, place: app.label(target.frame) },
      checks: [
        {
          name: 'meaning',
          status: found.how === 'exact label' && info.labelSource === 'nearby text' ? 'caution' : 'pass',
          detail: `Found by: ${found.how}.`,
        },
      ],
    })

    if (info.behindClosedShadow) {
      run.update(step.id, {
        state: 'blocked',
        checks: [
          {
            name: 'right-place',
            status: 'fail',
            detail: 'It is inside a closed shadow root, which Apty cannot enter during playback.',
          },
        ],
        note: 'Apty cannot show this step on this application. It was carried out and left out of the workflow.',
      })
      const verdict = await this.permit(step, target)
      if (verdict) await this.act(step, target)
      return
    }

    const permitted = await this.permit(step, target)
    const proof = await prove(app, target, config.profiles)
    const work: Work = {
      step,
      target,
      proof,
      settings: {
        name: step.name,
        text: step.text,
        trigger: chooseTrigger(step.action, info, null),
        optional: step.optional,
      },
      captureOnly: !permitted,
    }
    if (['check', 'uncheck'].includes(step.action)) work.settings.trigger = 'CLICK_NEXT'

    await this.capture(work, before)
    run.work.set(step.id, work)
    run.captured.push(step.id)
    this.open.push(step.id)
    run.update(step.id, { state: 'captured', order: run.captured.length })

    if (!permitted) {
      run.check(step.id, [checkTrigger(work.settings.trigger, false, null)])
      return
    }
    if (mayLeave(step.action, info)) await this.save()
    await this.actAndSettle(work, isLast)
  }

  private async permit(step: PlanStep, target: Target): Promise<boolean> {
    const { run } = this
    const { app, config } = run.context
    const { profileId } = await app.frames.call(target.frame, 'summary')
    const verdict = judge({
      step,
      info: target.info,
      profile: getProfile(profileId, config.profiles),
      pageUrl: app.page.url(),
      allowedHosts: config.application.allowedHosts,
    })
    if (verdict.kind === 'allow') return true
    if (verdict.kind === 'refuse') throw new AuthoringError(verdict.reason)
    if (verdict.kind === 'capture-only') {
      run.note(step.id, `${verdict.reason} It is captured and never pressed.`)
      return false
    }
    const answer = await run.ask({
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
    return answer === 'go'
  }

  private async capture(work: Work, before: PlanStep | null): Promise<void> {
    const { run } = this
    const { app, studio } = run.context
    await run.attempt(work.step.id, `"${work.step.label}" could not be captured`, async () => {
      await studio.hideBalloon()
      let live = await app.renew(work.target)
      if (!live && before && isPassing(work.target.info)) {
        // The menu closed. The step before opened it, and opening it again is harmless.
        const opener = run.work.get(before.id)
        if (opener && !opener.captureOnly)
          await app.perform(await app.show(opener.target), before.action, before.sampleData)
        live = await app.renew(work.target)
      }
      if (!live) throw new AuthoringError(`"${work.step.label}" is no longer on the page.`)
      live = await app.show(live)
      work.target = live
      const { x, y } = await app.aim(live)
      await studio.captureAt(x, y, async () => {
        const state = await app.state(live)
        return state.connected && state.rendered
      })
    })
  }

  private async act(
    step: PlanStep,
    target: Target,
  ): Promise<{ events: WatchedEvents | null; performed: boolean }> {
    const { run } = this
    const { app, studio, config } = run.context
    let events: WatchedEvents | null = null
    let performed = false
    const how = await run.attempt(
      step.id,
      `"${step.name}" could not be carried out`,
      async () => {
        await studio.pause()
        await studio.hideBalloon()
        const renewed = await app.renew(target)
        if (!renewed) throw new AuthoringError(`"${step.label}" is no longer on the page.`)
        const live = await app.show(renewed)
        if (
          live.info.kind === 'menu-item' &&
          step.action === 'click' &&
          (await app.state(live)).expanded === true
        ) {
          run.note(step.id, 'It was open already, so it was not clicked again.')
          return
        }
        await app.watch(live)
        await app.perform(live, step.action, step.sampleData)
        events = await app.events(live)
        performed = true
      },
      {
        byHand: true,
        retries: ['type', 'date', 'lookup', 'select', 'check', 'uncheck'].includes(step.action) ? 2 : 0,
      },
    )
    if (how === 'done') await app.settle()
    for (const { kind, detail } of app.takeSurprises()) {
      if (kind === 'closed') throw new AuthoringError(detail)
      run.note(step.id, detail)
      if (kind === 'new-window') {
        run.note(
          step.id,
          'Steps in a second window cannot be part of this workflow. Bring the application back in its own tab.',
        )
      }
    }
    if (!hostAllowed(app.page.url(), config.application.allowedHosts)) {
      throw new AuthoringError(
        `"${step.label}" led out of the application.`,
        'If that place belongs to it, add its host to "application.allowedHosts".',
      )
    }
    return { events, performed }
  }

  private async actAndSettle(work: Work, isLast: boolean): Promise<void> {
    const { run } = this
    const { step } = work
    const { events, performed } = await this.act(step, work.target)
    run.record(step.id).performed = true
    const best = performed ? chooseTrigger(step.action, work.target.info, events) : work.settings.trigger
    let result = checkTrigger(best, performed, events)
    let trigger = best
    if (result.status === 'fail') {
      trigger = 'CLICK_NEXT'
      result = checkTrigger(trigger, performed, events)
      run.repaired(step.id, 'It now advances with "Next", because the element never sends its own event.')
    }
    if (trigger !== work.settings.trigger) {
      work.settings = { ...work.settings, trigger }
      if (!this.open.includes(step.id)) this.open.push(step.id)
    }
    run.check(step.id, [result])
    if (isLast) run.context.listener.phase('All steps are captured')
  }
}
