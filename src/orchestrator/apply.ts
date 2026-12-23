import type { Target } from '../app/driver.js'
import { prove } from '../checker/selection.js'
import { checkSaved } from '../checker/saved.js'
import { checkTrigger, chooseTrigger } from '../checker/trigger.js'
import type { PlanStep } from '../core/plan.js'
import { AuthoringError, type Trigger } from '../core/types.js'
import { commit } from './commit.js'
import { revise, type Effect, type Pending } from './corrections.js'
import type { RunState, Work } from './state.js'
import { decide, rank } from './target.js'

/**
 * Carries out what a person typed since the last safe point: first in the plan, then in Studio. `open` are
 * the steps that are not saved yet; what is returned are the ones that still are not.
 */
export async function applyCorrections(run: RunState, open: readonly string[] = []): Promise<string[]> {
  let unsaved = [...open]
  for (let next = run.context.conversation?.take(); next; next = run.context.conversation?.take())
    unsaved = await applyOne(run, next, unsaved)
  return unsaved
}

async function applyOne(run: RunState, pending: Pending, unsaved: string[]): Promise<string[]> {
  const { ledger, human } = run.context
  const revision = revise(ledger.plan, pending, {
    procedure: ledger.procedure,
    captured: run.captured,
    currentId: run.currentId,
  })
  if (!revision.ok) {
    human.tell(`That was not changed. ${revision.reason}`)
    return unsaved
  }
  const { plan, stepId, text, effect } = revision
  const refused = refusalOf(run, pending, effect)
  if (refused) {
    human.tell(`That was not changed. ${refused}`)
    return unsaved
  }
  run.changePlan(plan, { stepId, origin: 'person', text })
  if (effect.kind === 'plan-only') return unsaved
  if (effect.kind === 'delete') return remove(run, stepId, unsaved)

  const step = plan.steps.find(({ id }) => id === stepId)!
  const work = run.work.get(stepId)!
  if (effect.kind === 'other-control') {
    work.step = step
    const target = await onScreen(run, step)
    if (!target) {
      run.toRetarget.add(stepId)
      human.tell('Its screen is not open now. The step is captured again when the preview gets there.')
      return unsaved
    }
    await retarget(run, stepId, target)
    return unsaved
  }
  const trigger = pending.correction.kind === 'trigger' ? pending.correction.trigger : work.settings.trigger
  work.step = step
  work.settings = { ...work.settings, name: step.name, text: step.text, trigger }
  if (pending.correction.kind === 'trigger') run.check(stepId, [triggerCheck(run, work, trigger)])
  if (unsaved.includes(stepId)) return unsaved
  await run.attempt(stepId, 'The correction could not be saved', () => commit(run, [stepId]))
  return unsaved
}

const triggerCheck = (run: RunState, { step, events }: Work, trigger: Trigger) =>
  checkTrigger(trigger, run.record(step.id).performed, events)

function refusalOf(run: RunState, { correction }: Pending, effect: Effect): string | null {
  if (effect.kind === 'plan-only') return null
  if (effect.kind === 'delete')
    return run.captured.length === 1 ? 'It is the only step in Studio so far. Say it again later.' : null
  const work = run.work.get(effect.stepId)
  if (!work) return 'That step was captured in an earlier run. Change it in Studio.'
  if (correction.kind !== 'trigger') return null
  const check = triggerCheck(run, work, correction.trigger)
  return check.status === 'fail' ? check.detail : null
}

/** The control on the screen as it is now, if its label alone settles it. */
async function onScreen(run: RunState, step: PlanStep): Promise<Target | null> {
  const decision = decide(rank(step, await run.context.app.inventory(), ({ info }) => info))
  return decision.kind === 'certain' ? decision.item : null
}

/** Ties a captured step to another control, and checks it like a new one. */
export async function retarget(run: RunState, stepId: string, target: Target): Promise<void> {
  const { app, studio, config } = run.context
  const work = run.work.get(stepId)!
  const { step } = work
  const { info } = target
  const permitted = await run.permit(step, target)
  const settings = {
    ...work.settings,
    name: step.name,
    text: step.text,
    trigger: chooseTrigger(step.action, info, null),
  }
  Object.assign(work, {
    target,
    proof: await prove(app, target, config.profiles),
    captureOnly: !permitted,
    events: null,
    settings,
  })
  run.toRetarget.delete(stepId)
  run.update(stepId, {
    target: { label: info.label, kind: info.kind, section: info.section, place: app.label(target.frame) },
    checks: [{ name: 'meaning', status: 'pass', detail: 'Found by: chosen by you.' }],
    selection: null,
    performed: permitted,
  })
  // Nobody has pressed it yet, so what it sends is only known once the preview does.
  run.check(stepId, [checkTrigger(settings.trigger, permitted, null)])
  await run.attempt(stepId, `"${step.label}" could not be captured`, async () => {
    await studio.endCapture()
    const live = await app.renew(target)
    if (!live) throw new AuthoringError(`"${step.label}" is no longer on the page.`)
    work.target = await app.show(live)
    await studio.reRecord(
      run.captured.indexOf(stepId) + 1,
      () => app.aim(work.target),
      press => app.shielded(press),
    )
    await commit(run, [stepId])
  })
}

async function remove(run: RunState, stepId: string, unsaved: string[]): Promise<string[]> {
  const { studio, ledger } = run.context
  await run.attempt(stepId, 'The step could not be taken out', async () => {
    await studio.endCapture()
    const at = run.captured.indexOf(stepId)
    if (at >= 0) {
      await studio.deleteStep(at + 1)
      run.captured.splice(at, 1)
    }
    run.work.delete(stepId)
    run.toRetarget.delete(stepId)
    run.renumber()
    const stored = await studio.save(ledger.plan.workflowName)
    run.stored = stored
    if (stored.steps.length !== run.captured.length) {
      throw new AuthoringError(
        `The saved draft has ${stored.steps.length} steps, not ${run.captured.length}.`,
      )
    }
    for (const [index, id] of run.captured.entries()) {
      const work = run.work.get(id)
      if (work && !unsaved.includes(id))
        run.check(id, [checkSaved(stored.steps[index], index + 1, work.settings)])
    }
  })
  return unsaved.filter(id => id !== stepId)
}
