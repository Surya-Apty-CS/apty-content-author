import type { Target } from '../app/screen.js'
import { prove } from '../checker/selection.js'
import { checkTrigger, chooseTrigger } from '../checker/trigger.js'
import { HandedBack } from '../core/control.js'
import { isDrawn, MAX_STEP_NAME, type PlanStep } from '../core/plan.js'
import { STUDIO_DEFAULTS } from '../core/settings.js'
import { clip, normalise } from '../core/text.js'
import {
  AuthoringError,
  IN_A_RECORD,
  MAYBE_RECORD,
  StoppedError,
  type ActionKind,
  type ElementInfo,
} from '../core/types.js'
import { applyCorrections } from './apply.js'
import { commit, insertDrawn } from './commit.js'
import { insertStep, renamed } from './corrections.js'
import { find, hasOwnName, lookAhead, place, type Found, type WayThere } from './finder.js'
import type { RunState } from './state.js'
import { CORRECTED, settingsOf, type Work } from './records.js'
import { sameControl } from './target.js'

/** Menus and tabs opened in a row without getting on with the plan. After that, a person has to say. */
const MAX_OPENED = 3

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

const DOES: Record<ActionKind, string> = {
  click: 'Clicking',
  type: 'Filling in',
  select: 'Choosing a value in',
  check: 'Ticking',
  uncheck: 'Clearing',
  date: 'Filling in',
  lookup: 'Filling in',
  'press-enter': 'Pressing Enter in',
  hover: 'Pointing at',
  'right-click': 'Right-clicking',
  message: 'Showing',
  branch: 'Deciding by',
}

/** What is about to happen, and why, in words for the person who watches. */
export function explain(
  step: PlanStep,
  info: Pick<ElementInfo, 'kind' | 'expanded'>,
  next: PlanStep | null,
): { text: string; why: string } {
  const opens = step.action === 'click' && (info.expanded !== null || info.kind === 'tab')
  const text = `${opens ? 'Opening' : DOES[step.action]} "${step.label}"`
  const inside = next?.menuPath.at(-1)
  if (next && inside && normalise(inside) === normalise(step.label))
    return { text, why: `"${next.label}" is inside it.` }
  switch (step.origin) {
    case 'screen':
      return { text, why: step.reason ?? '' }
    case 'person':
      return { text, why: `You said: "${step.source}"` }
    case 'wish':
      return { text, why: `You asked for: "${step.source}"` }
    case 'procedure':
      return { text, why: `The procedure says: "${step.source}"` }
  }
}

const FIELD_ACTION: Partial<Record<ElementInfo['kind'], ActionKind>> = {
  text: 'type',
  lookup: 'lookup',
  date: 'date',
  select: 'select',
  combobox: 'select',
}

export class Author {
  /** Captured or changed since the last save. */
  private open: string[] = []
  private openedInARow = 0
  /** Controls that were seen when their step was made, so they need no looking for. */
  private readonly seen = new Map<string, Target>()
  /** Final controls a person does not want to press. */
  private readonly left = new Set<string>()
  /** Mandatory fields a person does not want a step for. */
  private readonly declined = new Set<string>()

  constructor(
    private readonly run: RunState,
    /** Steps that are done with: captured, or left out. */
    private readonly handled: Set<string>,
    /** Steps whose last change did not get to Studio before an earlier run was stopped. */
    unsaved: readonly string[] = [],
  ) {
    this.open = [...unsaved]
  }

  /** Works through the plan as it is at each moment: steps can be added, changed and taken out on the way. */
  async all(): Promise<void> {
    const { run } = this
    const { ledger, listener, app } = run.context
    run.isAuthoring = true
    for (;;) {
      await run.control.hold()
      this.open = await applyCorrections(run, this.open)
      const steps = ledger.plan.steps.filter(step => !isDrawn(step))
      const index = steps.findIndex(({ id }) => !this.handled.has(id))
      // What the last step does depends on being the last one, so the step after this one has to be known.
      if (await run.readOn(index === -1 || index === steps.length - 1)) continue
      const step = steps[index]
      if (!step) {
        await this.save()
        // Something can have been typed meanwhile.
        if (await this.addDrawn()) continue
        break
      }
      run.currentId = step.id
      const number = ledger.plan.steps.indexOf(step) + 1
      listener.phase(`Step ${number} of ${ledger.plan.steps.length}: ${step.name}`)
      // From here the screen is read from the start, so what a person did before does not matter.
      run.control.takeHandedOver()
      try {
        if (await this.one(step, steps[index - 1] ?? null, steps[index + 1] ?? null))
          this.handled.add(step.id)
      } catch (error) {
        if (!(error instanceof HandedBack)) throw error
        run.doing(step.id, 'Looking at the screen again', error.message)
        await app.settle(5_000)
      }
    }
    run.currentId = null
    run.isAuthoring = false
    run.control.takeSkip()
    listener.phase('All steps are captured')
    await this.save()
  }

  /**
   * Messages and branches have no control to find, so they are put in once all other steps stand. A branch
   * can lead to a message, which is why branches come last. Returns whether there was any to add.
   */
  private async addDrawn(): Promise<boolean> {
    const { run } = this
    const { ledger, listener, studio, human } = run.context
    const waiting = ledger.plan.steps.filter(step => isDrawn(step) && !this.handled.has(step.id))
    if (waiting.length === 0 || run.captured.length === 0) return false
    listener.phase('Adding messages and branches')
    await studio.endCapture()
    const next = waiting.find(({ action }) => action === 'message') ?? waiting[0]!
    const { id, name, branch } = next
    run.currentId = id
    this.handled.add(id)
    if (run.control.takeSkip()) return this.leaveOut(id)
    run.followRules(next)
    if (branch?.to === 'step' && !run.captured.includes(branch.stepId ?? '')) {
      human.tell(`"${name}" is left out, because the step it leads to is not in the workflow.`)
      run.update(id, { state: 'blocked', note: 'The step it leads to is not in the workflow.' })
      return true
    }
    const after = ledger.plan.steps.slice(ledger.plan.steps.indexOf(next) + 1)
    if (branch && !after.some(step => step.action !== 'branch' && run.captured.includes(step.id))) {
      human.tell(`"${name}" is left out, because no step of the workflow follows it.`)
      run.update(id, { state: 'blocked', note: 'No step of the workflow follows it.' })
      return true
    }
    run.doing(id, `Adding "${name}"`)
    await run.timed(id, 'capture', () =>
      run.attempt(id, `"${name}" could not be added`, async () => {
        if (await insertDrawn(run, id)) this.open.push(id)
        else this.leaveOut(id)
      }),
    )
    return true
  }

  private async save(): Promise<void> {
    const { run } = this
    const ids = this.open
    if (ids.length === 0) return
    await run.timed(ids.at(-1)!, 'save', () =>
      run.attempt(ids[0]!, 'The draft could not be saved', async () => {
        if ((await run.context.studio.stepCount()) > run.cards) {
          await run.context.studio.endCapture()
          await this.dropStrays(0)
        }
        await commit(run, ids)
      }),
    )
    this.open = []
  }

  /** Takes out steps this run did not mean to capture, except for `keep`. They are always the last ones. */
  private async dropStrays(keep: 0 | 1): Promise<void> {
    const { studio, human } = this.run.context
    human.tell(
      'Studio had captured a step that is not in the plan, from the moment you took over. It is not kept. If you want one more step, type it here.',
    )
    const strays = (await studio.stepCount()) - this.run.cards
    for (let stray = strays; stray > keep; stray--) await studio.deleteStep(this.run.captured.length + stray)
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

  private async locate(step: PlanStep): Promise<Found | WayThere | null> {
    const { run } = this
    const { app, assistant, config } = run.context
    const seen = this.seen.get(step.id)
    const target = seen && (await app.renew(seen))
    if (target) return { target, how: 'seen on the way' }
    return find(step, {
      app,
      assistant,
      ask: async question => {
        // After a person had the application, the question can be out of date.
        await run.control.checkpoint()
        if (run.control.takeSkip()) return 'skip'
        const answer = await run.ask(question, true)
        if (answer !== CORRECTED) return answer
        if (run.control.takeSkip()) return 'skip'
        throw new HandedBack('You corrected something.')
      },
      timeout: config.timing.findSeconds * 1000,
      usable: async ({ frame, info }) =>
        info.enabled &&
        !info.behindClosedShadow &&
        (await prove(app, { frame, info }, config.profiles)) !== null,
      ...(this.openedInARow < MAX_OPENED ? { harmless: targets => this.harmless(step, targets) } : {}),
    })
  }

  /** The gate has the last word on what may be opened, too. What it has doubts about is not offered at all. */
  private async harmless(step: PlanStep, targets: Target[]): Promise<Target[]> {
    const verdicts = await Promise.all(
      targets.map(target =>
        this.run.verdictOn({ ...step, action: 'click', sampleData: null, final: false }, target),
      ),
    )
    return targets.filter((_, index) => verdicts[index]!.kind === 'allow')
  }

  private addBefore(
    step: PlanStep,
    added: Omit<PlanStep, 'id' | 'settings' | 'own' | 'branch'>,
    target: Target,
  ): void {
    const { run } = this
    const { ledger, config } = run.context
    const at = ledger.plan.steps.findIndex(({ id }) => id === step.id)
    const settings = { ...STUDIO_DEFAULTS, ...config.steps }
    const { plan, id } = insertStep(
      ledger.plan,
      { ...added, id: '', settings, own: [], branch: null },
      at,
      'x',
      new Set(run.records.keys()),
    )
    this.seen.set(id, target)
    run.changePlan(plan, {
      stepId: id,
      origin: added.origin,
      text: `New step ${at + 1}: ${plan.steps[at]!.name}. ${added.reason ?? ''}`.trim(),
    })
  }

  private openFirst(step: PlanStep, { open, reason, words }: WayThere): void {
    this.openedInARow++
    const { kind, label, sectionForAi, menuPath } = open.info
    this.addBefore(
      step,
      {
        source: '',
        origin: 'screen',
        reason,
        action: 'click',
        label,
        kind,
        // Goes to the AI with the step.
        section: sectionForAi || null,
        menuPath,
        sampleData: null,
        proposedData: null,
        name: clip(`Open ${label}`, MAX_STEP_NAME),
        text: `Open ${clip(label, 200)}.`,
        ...words,
        optional: false,
        final: false,
      },
      open,
    )
  }

  /**
   * Before something final: a mandatory field nobody mentioned would stop the user there. Returns whether a
   * step was added for one. The value is always the person's own.
   */
  private async askForMandatory(step: PlanStep): Promise<boolean> {
    const { run } = this
    const { app, ledger } = run.context
    const planned = new Set(ledger.plan.steps.map(({ label }) => normalise(label)))
    // The step of a field can have another name, and a dropdown that is no field of the browser never says it has a value.
    const known = [...[...run.work.values()].map(({ target }) => target), ...this.seen.values()]
    for (const target of await app.inventory()) {
      const { info } = target
      const action = FIELD_ACTION[info.kind]
      const isNamed = hasOwnName(info)
      // What can be the name of a record can stand in a list, with a field like it in every row.
      const isOneOfMany = !isNamed && info.labelSource !== IN_A_RECORD
      const key = `${normalise(info.section)} ${isOneOfMany ? '' : normalise(info.label)}`
      if (!action || !info.required || info.hasValue || !info.rendered || !info.enabled || info.readOnly)
        continue
      // Some pages use one element for several fields, one after the other.
      const isKnown = known.some(
        ({ frame, info: before }) =>
          frame === target.frame && before.id === info.id && sameControl(info, before),
      )
      if (isKnown) continue
      if (!info.label || info.isRecordData || planned.has(normalise(info.label)) || this.declined.has(key))
        continue
      const { option, text } = await run.askFor({
        stepId: step.id,
        title: `"${info.label}" is mandatory and empty`,
        detail: 'Nothing in the plan fills it in, so a user would get stuck here.',
        options: [
          { id: 'add', label: 'Add a step for it, with this value' },
          { id: 'leave', label: isOneOfMany ? 'It and the fields like it need no step' : 'It needs no step' },
          { id: 'stop', label: 'Stop the run' },
        ],
        input: { label: 'Sample value', value: '' },
      })
      if (option === 'stop') throw new StoppedError()
      const value = text.trim()
      if (option !== 'add' || !value) {
        this.declined.add(key)
        run.note(step.id, `"${info.label}" is mandatory and has no step.`)
        continue
      }
      // The plan goes to the AI, and its words into the workflow.
      const label = isNamed ? info.label : 'the mandatory field'
      this.addBefore(
        step,
        {
          source: '',
          origin: 'screen',
          reason: 'It is mandatory on this screen.',
          action,
          label,
          kind: info.kind,
          // Goes to the AI with the step.
          section: info.sectionForAi || null,
          menuPath: [],
          sampleData: value,
          proposedData: null,
          name: clip(`Fill in ${label}`, MAX_STEP_NAME),
          text: `Fill in ${clip(label, 200)}.`,
          optional: false,
          final: false,
        },
        target,
      )
      return true
    }
    return false
  }

  /** The words of a wish were written before anyone saw the screen. The control's real name goes in now. */
  private withRealName(step: PlanStep, info: ElementInfo): PlanStep {
    const { ledger } = this.run.context
    if (step.origin !== 'wish' || info.isRecordData || !info.label || info.label === step.label) return step
    // One that can be the name of a record stays out of the plan, unless the wish says it already.
    if (!hasOwnName(info) && normalise(info.label) !== normalise(step.label)) return step
    const next: PlanStep = { ...step, ...renamed(step, info.label), label: info.label }
    const isTaken = ledger.plan.steps.some(
      ({ id, name }) => id !== step.id && normalise(name) === normalise(next.name),
    )
    if (isTaken) next.name = step.name
    this.run.changePlan(
      { ...ledger.plan, steps: ledger.plan.steps.map(other => (other.id === step.id ? next : other)) },
      { stepId: step.id, origin: 'screen', text: `The control is called "${info.label}" here.` },
    )
    return next
  }

  private leaveOut(stepId: string): true {
    this.run.update(stepId, { state: 'blocked', note: 'You left this step out.' })
    return true
  }

  /** Does one step. Returns false when the plan got another step to do first. */
  private async one(planned: PlanStep, before: PlanStep | null, next: PlanStep | null): Promise<boolean> {
    const { run } = this
    const { app, assistant, config } = run.context
    if (run.control.takeSkip()) return this.leaveOut(planned.id)
    await this.waitForPress()
    await this.ensureCapturing(planned.id)

    run.doing(planned.id, `Looking for "${planned.label}"`)
    const found = await run.timed(planned.id, 'find', () => this.locate(planned))
    if (!found || run.control.takeSkip()) return this.leaveOut(planned.id)
    if ('open' in found) {
      this.openFirst(planned, found)
      return false
    }
    const { target } = found
    const { info } = target
    const [marked] = await app.mark([target])
    await app.clearPointer()
    run.say({
      type: 'target',
      stepId: planned.id,
      label: planned.label,
      place: `${place({ ...target, info: { ...info, label: planned.label } })}, ${app.label(target.frame)}`,
      ...(marked?.box ? { box: marked.box } : {}),
    })
    const step = run.followRules(this.withRealName(planned, info), info.kind)
    run.update(step.id, {
      state: 'target-found',
      target: { label: info.label, kind: info.kind, section: info.section, place: app.label(target.frame) },
      checks: [
        {
          name: 'meaning',
          status:
            found.how === 'exact label' && ['nearby text', MAYBE_RECORD].includes(info.labelSource)
              ? 'caution'
              : 'pass',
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
      const verdict = await run.permit(step, target)
      if (verdict) await this.act(step, target, next)
      return true
    }

    if ((await run.verdictOn(step, target)).kind === 'capture-only' && (await this.askForMandatory(step)))
      return false
    // Before the pointer goes there for a question, because some controls have another class under it.
    const proof = await prove(app, target, config.profiles)
    const permitted = await run.permit(step, target)
    const work: Work = {
      step,
      target,
      proof,
      settings: settingsOf(step, chooseTrigger(step, info, null)),
      captureOnly: !permitted,
      events: null,
    }

    // The next field is on this same screen, so the AI can be asked about it while Studio is busy.
    if (next && assistant && permitted && !mayLeave(step.action, info))
      void lookAhead(next, app, assistant).catch(() => undefined)

    // Said only once it is true: after a take-over this waits here.
    await run.control.hold()
    run.doing(step.id, `Capturing "${step.label}" in Studio`)
    await run.timed(step.id, 'capture', () => this.capture(work, before))
    run.work.set(step.id, work)
    run.captured.push(step.id)
    this.open.push(step.id)
    run.update(step.id, { state: 'captured', order: run.captured.length })
    if (step.origin !== 'screen') this.openedInARow = 0

    if (!permitted) {
      run.check(step.id, [checkTrigger(work.settings.trigger, false, null)])
      if (next && (await run.canSaveOnce(work.target))) await this.saveOnce(work)
      return true
    }
    const leaves = mayLeave(step.action, info)
    if (leaves || (run.context.studio.isHolding && !isPassing(info))) {
      run.doing(
        step.id,
        'Saving the draft and checking what was stored',
        leaves ? 'The next click can leave this screen.' : 'Studio needs a pause before the next step.',
      )
      await this.save()
    }
    await this.actAndSettle(work, next)
    if (run.control.takeSkip()) {
      run.context.human.tell(
        `"${step.name}" was done already. To leave it out, say "remove this step" and its number.`,
      )
    }
    return true
  }

  private async capture(work: Work, before: PlanStep | null): Promise<void> {
    const { run } = this
    const { app, studio } = run.context
    await run.attempt(
      work.step.id,
      `"${work.step.label}" could not be captured`,
      async () => {
        await studio.hideBalloon()
        let live = await app.renew(work.target)
        if (!live && before && isPassing(work.target.info)) {
          // The menu closed. The step before opened it, and opening it again is harmless.
          const opener = run.work.get(before.id)
          if (opener && !opener.captureOnly) await run.perform(before, opener.target)
          live = await app.renew(work.target)
        }
        if (!live) throw new AuthoringError(`"${work.step.label}" is no longer on the page.`)
        live = await app.show(live)
        work.target = live
        await app.clearPointer()
        const shielded = (press: () => Promise<void>) => app.shielded(press)
        const strays = (await studio.stepCount()) - run.cards
        if (strays > 0) {
          // A person pressed something while Studio was picking. Its step becomes this one.
          await studio.endCapture()
          await this.dropStrays(1)
          await studio.reRecord(run.captured.length + 1, () => app.aim(live), shielded)
          return
        }
        const { x, y } = await app.aim(live)
        const { interruptions } = run.control
        await studio.captureAt(
          x,
          y,
          async () => {
            const state = await app.state(live)
            return state.connected && state.rendered
          },
          shielded,
        )
        // Pressed at the same time, Studio may have taken the person's element.
        if (run.control.interruptions !== interruptions) await run.control.checkpoint()
      },
      {
        // Nothing is captured yet, so the step starts over from what is on the screen now.
        onReturn: () => {
          throw new HandedBack()
        },
      },
    )
  }

  /** A person had the application. What the step does may be done already, and is not done twice unasked. */
  private async stillToDo(step: PlanStep, target: Target): Promise<'done' | 'again'> {
    const { run } = this
    if (!(await this.looksDone(step, target))) return 'again'
    const answer = await run.ask({
      stepId: step.id,
      title: `Did you do "${step.name}" yourself?`,
      detail: 'It looks as if it was done while you had the application.',
      options: [
        { id: 'done', label: 'Yes, go on with the next step' },
        { id: 'again', label: 'No, do it' },
        { id: 'stop', label: 'Stop the run' },
      ],
    })
    if (answer === 'stop') throw new StoppedError()
    return answer === 'done' ? 'done' : 'again'
  }

  private async looksDone(step: PlanStep, target: Target): Promise<boolean> {
    const { app } = this.run.context
    const live = await app.renew(target)
    const state = live && (await app.state(live))
    if (!live || !state?.rendered) return true
    if (step.action === 'check') return state.checked === true
    if (step.action === 'uncheck') return state.checked === false
    if (step.sampleData) return app.frames.call(live.frame, 'valueMatches', live.info.id, step.sampleData)
    return target.info.expanded === false && state.expanded === true
  }

  private async act(
    step: PlanStep,
    target: Target,
    next: PlanStep | null,
  ): Promise<{ events: Work['events']; performed: boolean }> {
    const { run } = this
    const { app, studio } = run.context
    let events: Work['events'] = null
    let performed = false
    const { text, why } = explain(step, target.info, next)
    await run.control.hold()
    run.doing(step.id, text, why)
    const how = await run.timed(step.id, 'act', () =>
      run.attempt(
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
          await run.perform(step, live)
          events = await app.events(live)
          performed = true
        },
        {
          byHand: true,
          retries: ['type', 'date', 'lookup', 'select', 'check', 'uncheck'].includes(step.action) ? 2 : 0,
          onReturn: () => this.stillToDo(step, target),
        },
      ),
    )
    if (how === 'done') await app.settle()
    this.takeSurprises(step)
    await run.assertInside(step)
    return { events, performed }
  }

  private takeSurprises(step: PlanStep): void {
    const { run } = this
    for (const { kind, detail } of run.context.app.takeSurprises()) {
      if (kind === 'closed') throw new AuthoringError(detail)
      run.note(step.id, detail)
      if (kind === 'new-window') {
        run.note(
          step.id,
          'Steps in a second window cannot be part of this workflow. Bring the application back in its own tab.',
        )
      }
    }
  }

  /** A final control before this step is the person's to press. What comes after it needs that. */
  private async waitForPress(): Promise<void> {
    const { run } = this
    const { app } = run.context
    const id = run.captured.at(-1)
    const work = id === undefined ? undefined : run.work.get(id)
    if (!work?.captureOnly || run.record(work.step.id).performed || this.left.has(work.step.id)) return
    const { step } = work
    const live = await app.renew(work.target)
    if (!live) return this.askWhetherPressed(work)
    // Whoever said that a doubtful control is only captured has answered this already.
    if ((await run.verdictOn(step, live)).kind !== 'capture-only') return
    await app.watch(live)
    await this.clearTheWay()
    // Nobody has to wait for the question.
    const early = await run.pressOf(live)
    const events = early
      ? early.events
      : await run.leaveToPerson(step, live, 'It stores or sends something, so this tool never presses it.')
    if (events === 'left') this.left.add(step.id)
    else await this.wasPressed(work, events)
  }

  /** The screen has changed since it was captured, and only the person knows whether they did it. */
  private async askWhetherPressed(work: Work): Promise<void> {
    const { step } = work
    const answer = await this.run.ask({
      stepId: step.id,
      title: `Did you press "${step.label}"?`,
      detail: 'It is no longer on the screen.',
      options: [
        { id: 'done', label: 'Yes, I pressed it' },
        { id: 'leave', label: 'No, go on without it' },
        { id: 'stop', label: 'Stop the run' },
      ],
    })
    if (answer === 'stop') throw new StoppedError()
    if (answer === 'done') await this.wasPressed(work, null)
    else this.left.add(step.id)
  }

  /** Everything has to be safe in Studio before the screen goes, and Studio must not take the press for itself. */
  private async clearTheWay(): Promise<void> {
    const { studio } = this.run.context
    await this.save()
    await studio.pause()
    await studio.hideBalloon()
  }

  private async wasPressed(work: Work, events: Work['events']): Promise<void> {
    const { run } = this
    const { step } = work
    work.events = events
    run.update(step.id, { performed: true })
    run.check(step.id, [checkTrigger(work.settings.trigger, true, events)])
    this.takeSurprises(step)
    await run.assertInside(step)
  }

  /** Presses a plain "Save" once, if a person allows it now, because the steps after it need what follows. */
  private async saveOnce(work: Work): Promise<void> {
    const { run } = this
    const { app } = run.context
    const { step } = work
    await this.clearTheWay()
    // It is judged as it is now, so what a person did before does not matter.
    run.control.takeHandedOver()
    const live = await app.renew(work.target)
    if (!live) return
    await app.watch(live)
    try {
      if (!(await run.saveOnce(step, live))) return
    } catch (error) {
      if (error instanceof HandedBack && !run.saveSpent) return this.saveOnce(work)
      // Whether it was pressed is not certain after this, so nothing here tries again.
      if (!(error instanceof AuthoringError || error instanceof HandedBack) || !run.saveSpent) throw error
      const answer = await run.ask({
        stepId: step.id,
        title: `"${step.label}" did not go smoothly`,
        detail: `${error.message} It is not pressed again. Look at the application, and bring it to where the next step starts.`,
        options: [
          { id: 'go', label: 'Go on with the next step' },
          { id: 'stop', label: 'Stop the run' },
        ],
      })
      if (answer !== 'go') throw new StoppedError()
    }
    await this.wasPressed(work, await app.events(live))
  }

  private async actAndSettle(work: Work, next: PlanStep | null): Promise<void> {
    const { run } = this
    const { step } = work
    const { events, performed } = await this.act(step, work.target, next)
    work.events = events
    run.record(step.id).performed = true
    const best = performed ? chooseTrigger(step, work.target.info, events) : work.settings.trigger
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
  }
}
