import type { Target } from '../app/screen.js'
import { prove } from '../checker/selection.js'
import { checkTrigger, chooseTrigger } from '../checker/trigger.js'
import { isDrawn, type Plan, type PlanStep } from '../core/plan.js'
import { AuthoringError } from '../core/types.js'
import type { StoredWorkflow } from '../studio/stored.js'
import { commit, savedCheck } from './commit.js'
import { revise, type Effect, type Pending } from './corrections.js'
import type { RunState } from './state.js'
import { settingsOf, type Work } from './records.js'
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
    style: run.context.config.steps,
    used: new Set(run.records.keys()),
  })
  if (!revision.ok) {
    human.tell(`That was not changed. ${revision.reason}`)
    return unsaved
  }
  const { plan, stepId, text, effect } = revision
  const refused = refusalOf(run, pending, plan, effect)
  if (refused) {
    human.tell(`That was not changed. ${refused}`)
    return unsaved
  }
  const isBranch = ledger.plan.steps.some(({ id, action }) => id === stepId && action === 'branch')
  const branch = isBranch && effect.kind === 'delete' ? run.nth(stepId) : null
  if (effect.kind === 'settings' || effect.kind === 'other-control') {
    // Noted before the plan: until Studio has it, neither the saved step nor what was seen of it counts.
    run.move(stepId, 'configured')
    for (const name of ['preview', 'balloon', 'look'] as const) run.forget(stepId, name)
  }
  if (effect.kind === 'other-control') {
    // Until the right one is captured, however the run goes on or ends.
    run.toRetarget.add(stepId)
    const detail = 'You said that it is about another control, which was not found yet.'
    run.check(stepId, [{ name: 'meaning', status: 'fail', detail }])
  }
  run.changePlan(plan, { stepId, origin: 'person', text })
  if (effect.kind === 'plan-only') return unsaved
  if (effect.kind === 'delete') return remove(run, stepId, unsaved, branch)

  const step = plan.steps.find(({ id }) => id === stepId)!
  const save = async (): Promise<string[]> => {
    if (!unsaved.includes(stepId))
      await run.attempt(stepId, 'The correction could not be saved', () => commit(run, [stepId]))
    return unsaved
  }
  if (isDrawn(step)) return save()
  const work = run.work.get(stepId)!
  if (effect.kind === 'other-control') {
    work.step = step
    const target = await onScreen(run, step)
    if (!target) {
      human.tell('Its screen is not open now. The step is captured again when the preview gets there.')
      return unsaved
    }
    await retarget(run, stepId, target)
    return unsaved
  }
  const trigger = saysAdvance(pending)
    ? chooseTrigger(step, work.target.info, work.events)
    : work.settings.trigger
  work.step = step
  work.settings = settingsOf(step, trigger)
  if (saysAdvance(pending)) run.check(stepId, [triggerCheck(run, work, step)])
  return save()
}

const saysAdvance = ({ correction }: Pending): boolean =>
  correction.kind === 'setting' && correction.setting === 'advance'

const triggerCheck = (run: RunState, { target, events }: Work, step: PlanStep) =>
  checkTrigger(chooseTrigger(step, target.info, events), run.record(step.id).performed, events)

function refusalOf(run: RunState, pending: Pending, { steps }: Plan, effect: Effect): string | null {
  if (effect.kind === 'plan-only') return null
  if (effect.kind === 'delete')
    return run.captured.length === 1 ? 'It is the only step in Studio so far. Say it again later.' : null
  if (isDrawn(run.planned(effect.stepId))) return null
  const work = run.work.get(effect.stepId)
  if (!work) return 'That step was captured in an earlier run. Change it in Studio.'
  if (!saysAdvance(pending)) return null
  const check = triggerCheck(
    run,
    work,
    steps.find(({ id }) => id === effect.stepId)!,
  )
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
  const { info } = target
  const step = run.followRules(work.step, info.kind)
  // Before the pointer goes there for a question, because some controls have another class under it.
  const proof = await prove(app, target, config.profiles)
  const permitted = await run.permit(step, target)
  const settings = settingsOf(step, chooseTrigger(step, info, null))
  Object.assign(work, {
    step,
    target,
    proof,
    captureOnly: !permitted,
    events: null,
    settings,
  })
  // Until Studio has it, the record says what Studio has. A run that is stopped before captures it when it goes on.
  run.toRetarget.add(stepId)
  const detail = 'It is about another control, which was not captured yet.'
  run.check(stepId, [{ name: 'meaning', status: 'fail', detail }])
  const place = app.label(target.frame)
  const onSaved = ({ steps }: StoredWorkflow) => {
    // What was seen of the old control says nothing about this one.
    if (run.toRetarget.delete(stepId)) run.update(stepId, { checks: [] })
    run.update(stepId, {
      target: { label: info.label, kind: info.kind, section: info.section, place },
      selection: steps[run.captured.indexOf(stepId)]?.selection ?? null,
      performed: permitted,
    })
    run.check(stepId, [
      { name: 'meaning', status: 'pass', detail: 'Found by: chosen by you.' },
      // Nobody has pressed it yet, so what it sends is only known once the preview does.
      checkTrigger(settings.trigger, permitted, null),
    ])
  }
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
    await commit(run, [stepId], onSaved)
  })
}

/** `branch` is the number among the branches, if it is one. The plan has forgotten the step already. */
async function remove(
  run: RunState,
  stepId: string,
  unsaved: string[],
  branch: number | null,
): Promise<string[]> {
  const { studio } = run.context
  await run.attempt(stepId, 'The step could not be taken out', async () => {
    await studio.endCapture()
    const at = run.captured.indexOf(stepId)
    if (at >= 0) {
      if (branch) await studio.deleteBranch(branch)
      else await studio.deleteStep(at + 1)
      run.captured.splice(at, 1)
    }
    run.work.delete(stepId)
    run.entered.delete(stepId)
    run.toRetarget.delete(stepId)
    run.renumber()
    const stored = await run.save()
    if (stored.steps.length !== run.captured.length) {
      throw new AuthoringError(
        `The saved draft has ${stored.steps.length} steps, not ${run.captured.length}.`,
      )
    }
    for (const id of run.captured) {
      if ((run.work.has(id) || isDrawn(run.planned(id))) && !unsaved.includes(id))
        run.check(id, [savedCheck(run, id, stored)])
    }
  })
  return unsaved.filter(id => id !== stepId)
}
