import { checkTrigger, chooseTrigger } from '../checker/trigger.js'
import type { StepRecord } from '../core/ledger.js'
import { isDrawn, type PlanStep } from '../core/plan.js'
import { AuthoringError, StoppedError } from '../core/types.js'
import type { StoredStep } from '../studio/stored.js'
import type { RunState } from './state.js'
import { freshRecord, settingsOf, type Work } from './records.js'

/** A step as Studio has to have it. Without a name, the step was being changed when the run was stopped. */
interface Expected {
  action: PlanStep['action']
  name: string | null
}

/**
 * What Studio stored and does not belong in the draft: steps at the end and messages or branches anywhere that
 * this run did not get to note (`unnoted`), and what the plan has dropped since, which is null in `expected`
 * (`dropped`). Null when the draft is not the one this run left.
 */
export function leftOver(
  stored: readonly StoredStep[],
  expected: ReadonlyArray<Expected | null>,
): { unnoted: StoredStep[]; dropped: StoredStep[] } | null {
  const unnoted: StoredStep[] = []
  const dropped: StoredStep[] = []
  let next = 0
  for (const found of stored) {
    const wanted = expected[next]
    if (wanted === null) {
      dropped.push(found)
      next++
      continue
    }
    // Studio gives a branch a name of its own.
    const isWanted =
      wanted?.action === 'branch'
        ? found.kind === 'branch'
        : found.kind !== 'branch' && wanted && (wanted.name === null || wanted.name === found.name)
    if (isWanted) next++
    else if (!wanted || found.kind !== 'control') unnoted.push(found)
    else return null
  }
  return next === expected.length ? { unnoted, dropped } : null
}

/** Whether Studio has a step as the record says. Otherwise a change of it was under way. */
const isSettled = (record: StepRecord | undefined): boolean =>
  record !== undefined && ['verified', 'saved', 'previewed'].includes(record.state)

/** Opens the draft and takes out what does not belong there. Returns the steps that do, in their order. */
async function openDraft(run: RunState): Promise<PlanStep[]> {
  const { ledger, studio } = run.context
  const records = ledger.steps()
  const { steps } = ledger.plan
  const order = ledger.entries().findLast(entry => entry.type === 'saved')?.order ?? []
  if (order.length === 0) return []
  const kept = order.map(id => steps.find(step => step.id === id) ?? null)
  const stored = await run.reopen()
  const extra = leftOver(
    stored.steps,
    kept.map(step => step && { ...step, name: isSettled(records.get(step.id)) ? step.name : null }),
  )
  if (!extra) {
    throw new AuthoringError(
      'The draft in Studio no longer matches this run.',
      'Start a new run under another name.',
    )
  }
  const { unnoted, dropped } = extra
  const waiting = steps.filter(({ id }) => !order.includes(id))
  const isOurs = ({ kind, name }: StoredStep) =>
    waiting.some(step => (kind === 'branch' ? step.action === 'branch' : step.name === name))
  const foreign = unnoted.filter(step => !isOurs(step))
  if (foreign.length > 0) {
    const answer = await run.ask({
      stepId: null,
      title: 'The draft has steps that are not from this run',
      detail: `${foreign.map(({ name, order: at }) => `Step ${at}: ${name}`).join('\n')}\nTo go on, they have to be taken out. If someone added them on purpose, stop here.`,
      options: [
        { id: 'remove', label: 'Take them out and go on' },
        { id: 'stop', label: 'Stop, and leave the draft as it is' },
      ],
    })
    if (answer !== 'remove') throw new StoppedError()
  }
  const branches = stored.steps.filter(({ kind }) => kind === 'branch')
  // From the last one up, so that the numbers of the others stay right.
  const goes = [...unnoted, ...dropped].toSorted((a, b) => b.order - a.order)
  for (const step of goes)
    await (step.kind === 'branch'
      ? studio.deleteBranch(branches.indexOf(step) + 1)
      : studio.deleteStep(step.order))
  const saved = kept.filter(step => step !== null)
  run.captured.push(...saved.map(({ id }) => id))
  if (goes.length > 0) await run.save()
  return saved
}

interface CaughtUp {
  /** Steps that are done with. */
  handled: Set<string>
  /** Steps whose last change did not get to Studio. */
  unsaved: string[]
}

/** Takes the application back to where a saved draft ends, by doing its steps once more. */
export async function catchUp(run: RunState): Promise<CaughtUp> {
  const { ledger } = run.context
  const before = ledger.steps()
  const { steps } = ledger.plan
  const saved = await openDraft(run)
  const unsaved: string[] = []

  const settled = steps.slice(0, Math.max(-1, ...saved.map(step => steps.indexOf(step))) + 1)
  for (const { id } of steps.slice(settled.length)) run.records.set(id, freshRecord(id))
  for (const step of settled) {
    const record = before.get(step.id)
    if (!saved.includes(step)) continue
    const isChanged = !isSettled(record)
    if (!isChanged) run.entered.set(step.id, step.settings)
    if (isDrawn(step) || !record) {
      if (isChanged) unsaved.push(step.id)
      continue
    }
    // A stop can come right after Studio saved it, before anything about it was noted.
    record.selection ??= run.stored?.steps[run.captured.indexOf(step.id)]?.selection ?? null
    if (await doAgain(run, step, record)) {
      // A person said that it is about another control. The preview captures it once that one is there.
      if (record.checks.some(({ name, status }) => name === 'meaning' && status === 'fail'))
        run.toRetarget.add(step.id)
      if (isChanged) unsaved.push(step.id)
    } else if (isChanged) {
      const detail = 'The run was stopped while this step was being changed. Look at it in Studio.'
      run.check(step.id, [{ name: 'saved', status: 'fail', detail }])
    }
  }
  run.renumber()
  // A message or branch is put in last, so one that is not saved yet can stand among steps that are.
  const isDone = (id: string) => run.captured.includes(id) || run.record(id).state === 'blocked'
  const handled = settled.filter(step => !isDrawn(step) || isDone(step.id)).map(({ id }) => id)
  return { handled: new Set(handled), unsaved }
}

/** Does a saved step once more. Returns whether its control was found, so that it can still be changed. */
async function doAgain(run: RunState, step: PlanStep, record: StepRecord): Promise<boolean> {
  const { app } = run.context
  const { hits } = record.selection ? await app.lookUp(record.selection) : { hits: [] }
  const hit = hits.find(({ result }) => result.chosenRendered && result.chosenId !== null)
  const info = hit && (await app.frames.call(hit.frame, 'describe', hit.result.chosenId!))
  // A selector that nobody checked yet can lead to another control of the same name.
  const isProven = record.checks.some(({ name, status }) => name === 'identity' && status === 'pass')
  const isOnlyOne = hits.reduce((sum, { result }) => sum + result.rendered, 0) === 1
  const isSure = isProven || (isOnlyOne && info?.section === record.target?.section)
  if (!hit || !info || !isSure || !run.isTargetOf(step.id, info)) {
    await bringBack(run, step, {
      title: `"${step.label}" is not on the screen`,
      detail: 'Bring the application to where this step ends, then go on.',
    })
    return false
  }
  const target = { frame: hit.frame, info }
  // On the disk, a sample value in it is hidden.
  if (record.target && !info.isRecordData)
    run.update(step.id, { target: { ...record.target, label: info.label } })
  // Every step gets this check, except one the run was stopped in the middle of.
  const isLeftAlone = !record.performed && record.checks.some(({ name }) => name === 'trigger')
  const permitted = !isLeftAlone && (await run.permit(step, target))
  const work: Work = {
    step,
    target,
    proof: null,
    settings: settingsOf(step, record.trigger ?? chooseTrigger(step, info, null)),
    captureOnly: !permitted,
    events: null,
  }
  run.work.set(step.id, work)
  if (isLeftAlone) return true
  if (!permitted) {
    if (!record.performed) run.check(step.id, [checkTrigger(work.settings.trigger, false, null)])
    else
      await bringBack(run, step, {
        title: `"${step.label}" was pressed once and is not pressed again`,
        detail: 'Bring the application to the screen that follows it, then go on.',
      })
    return true
  }
  const isOpen = info.expanded === true && step.action === 'click'
  if (isOpen && record.performed) return true
  if (!isOpen) {
    await run.attempt(
      step.id,
      `"${step.name}" could not be carried out`,
      async () => {
        await app.watch(target)
        await run.perform(step, target)
        work.events = await app.events(target)
      },
      { byHand: true, retries: 0 },
    )
    await run.assertInside(step)
  }
  if (!record.performed) {
    run.update(step.id, { performed: true })
    run.check(step.id, [checkTrigger(work.settings.trigger, true, work.events)])
  }
  return true
}

async function bringBack(
  run: RunState,
  { id }: PlanStep,
  { title, detail }: { title: string; detail: string },
): Promise<void> {
  const answer = await run.ask({
    stepId: id,
    title,
    detail,
    options: [
      { id: 'done', label: 'It is there now, go on' },
      { id: 'stop', label: 'Stop the run' },
    ],
  })
  if (answer === 'stop') throw new StoppedError()
}
