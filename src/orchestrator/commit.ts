import { checkBranch, checkMessage, checkSaved } from '../checker/saved.js'
import { checkSelection, lastingPath, reviewPath, type SelectionReview } from '../checker/selection.js'
import { isDrawn, type PlanStep } from '../core/plan.js'
import type { Settings } from '../core/settings.js'
import {
  AuthoringError,
  CHECK_NAMES,
  StoppedError,
  type CheckResult,
  type StoredSelection,
} from '../core/types.js'
import { getProfile } from '../profiles/index.js'
import type { BranchWay } from '../studio/drawing.js'
import type { StoredStep, StoredWorkflow } from '../studio/stored.js'
import { NotInStudio } from '../studio/window.js'
import type { RunState } from './state.js'
import { settingsOf, type Work } from './records.js'

const ROUNDS = 3

interface Verdict {
  checks: CheckResult[]
  settingsWrong: boolean
  selectionWrong: boolean
}

const SELECTION_CHECKS: readonly string[] = CHECK_NAMES.slice(1, 5)

/** Checks of an element that has left the screen since. They hold as long as the stored element is the same. */
function earlierReview(run: RunState, stepId: string, selection: StoredSelection): SelectionReview | null {
  const { checks, selection: before } = run.record(stepId)
  if (JSON.stringify(before) !== JSON.stringify(selection)) return null
  const kept = checks.filter(({ name }) => SELECTION_CHECKS.includes(name))
  return kept.some(({ name }) => name === 'identity') ? { checks: kept, passed: !failed(kept) } : null
}

const failed = (checks: readonly CheckResult[]): boolean => checks.some(({ status }) => status === 'fail')

/** The settings that belong into Studio at this point of the run. */
const dueNow = (run: RunState, settings: Settings): Settings =>
  run.keepsEntryRules ? { ...settings, entryRule: null } : settings
const dueFor = (run: RunState, { settings }: Work): Work['settings'] => ({
  ...settings,
  look: dueNow(run, settings.look),
})

/** Whether the server has a step as it was meant, for steps, messages and branches alike. */
export function savedCheck(run: RunState, stepId: string, { steps }: StoredWorkflow): CheckResult {
  const order = run.captured.indexOf(stepId) + 1
  const stored = steps[order - 1]
  const step = run.planned(stepId)
  if (step.action === 'message') return checkMessage(stored, order, settingsOf(step, 'CLICK_NEXT'))
  if (step.action !== 'branch') return checkSaved(stored, order, dueFor(run, run.work.get(stepId)!))
  const target = run.captured.indexOf(step.branch!.stepId ?? '') + 1
  return checkBranch(stored, order, step.branch!, target || null)
}

/** Our own path to the element, from when its frame was there. */
const ownPath = async ({ context }: RunState, { proof, target }: Work): Promise<string[] | null> => {
  if (proof) return proof.selection.framePath
  return target.frame.isDetached() ? null : context.app.frames.path(target.frame)
}

/** Checks what was really stored against the live page, while the step's own screen is still open. */
async function judgeStored(
  run: RunState,
  work: Work,
  order: number,
  stored: StoredStep | undefined,
): Promise<Verdict> {
  const { app, config } = run.context
  const saved = checkSaved(stored, order, dueFor(run, work))
  const selection = stored?.selection
  if (!selection) return { checks: [saved], settingsWrong: true, selectionWrong: true }

  const live = await app.renew(work.target)
  let review: SelectionReview
  if (live && (await app.state(live)).rendered) {
    work.target = live
    const nothingBetter =
      !work.proof ||
      work.proof.review.checks.some(({ name, status }) => name === 'lasting' && status === 'caution')
    review = await checkSelection(app, selection, live, config.profiles, nothingBetter)
  } else if (work.proof && selection.selector === work.proof.selection.selector) {
    // A menu entry that is gone after its click. This exact selector was tested while it was there.
    review = work.proof.review
  } else {
    review = earlierReview(run, work.step.id, selection) ?? {
      passed: false,
      checks: [
        {
          name: 'identity',
          status: 'fail',
          detail: 'The element left the screen before its selector could be tested.',
        },
      ],
    }
  }
  const own = await ownPath(run, work)
  if (own) review = reviewPath(review, selection.framePath, own)
  return {
    checks: [...review.checks, saved],
    settingsWrong: saved.status === 'fail',
    selectionWrong: !review.passed,
  }
}

/** Whether nothing is wrong with the selector itself, whatever is wrong with the frames around it. */
const selectorPassed = ({ checks }: Verdict): boolean =>
  !failed(checks.filter(({ name }) => SELECTION_CHECKS.includes(name) && name !== 'right-place'))

async function repairSelection(
  run: RunState,
  work: Work,
  order: number,
  stored: StoredStep | undefined,
  verdict: Verdict,
): Promise<void> {
  const { app, studio, config } = run.context
  const { proof } = work
  const live = await app.renew(work.target)
  const works = async (corrected: StoredSelection) =>
    !live || (await checkSelection(app, corrected, live, config.profiles, true)).passed
  if (stored?.selection) {
    const { selector, framePath } = stored.selection
    const own = await ownPath(run, work)
    const path = own && lastingPath(framePath, own).path
    const isPathNew = path !== null && path.join('\n') !== framePath.join('\n')
    const isFine = selectorPassed(verdict)
    if (isPathNew && isFine && (await works({ ...stored.selection, framePath: path }))) {
      await studio.editSelection(order, { framePath: path })
      run.repaired(work.step.id, 'The frame in its selector was replaced by a name that lasts.')
      return
    }
    const corrected = { ...stored.selection, framePath: path ?? framePath }
    if (proof && (await works({ ...corrected, selector: proof.selection.selector }))) {
      const { selector: better } = proof.selection
      await studio.editSelection(order, {
        ...(better !== selector && { selector: better }),
        ...(isPathNew && { framePath: path }),
      })
      run.repaired(work.step.id, 'Its selector was replaced by one that lasts.')
      return
    }
  }
  if (!live) return
  await studio.reRecord(
    order,
    () => app.aim(live),
    press => app.shielded(press),
  )
  run.repaired(work.step.id, 'It was captured again.')
}

/**
 * LN and M3 steps are tied to their screen, but only while Studio's settings for the application say which
 * one it is. A saved step without its screen is the one sign of that from outside.
 */
async function askAboutPreset(run: RunState, work: Work, stored: StoredStep | undefined): Promise<void> {
  const { app, config } = run.context
  if (run.presetSettled || !stored?.selection || work.target.info.kind === 'menu-item') return
  const live = await app.renew(work.target)
  if (!live) return
  const { profileId, screenToken } = await app.frames.call(live.frame, 'identity')
  const { name, screenToken: hasScreens } = getProfile(profileId, config.profiles)
  if (!hasScreens || !screenToken) return
  run.presetSettled = true
  if (stored.selection.screenToken) return
  const answer = await run.ask({
    stepId: work.step.id,
    title: `Is "${name}" set as this application's type in Apty?`,
    detail:
      "The saved step does not say which screen it belongs to. Balloons can then show up on another screen with the same field. The type is set in the application's settings in Apty Admin.",
    options: [
      { id: 'go', label: 'Go on without it' },
      { id: 'stop', label: 'Stop, I set it first' },
    ],
  })
  if (answer === 'stop') throw new StoppedError()
  run.note(work.step.id, 'It is not tied to its screen.')
}

function wayOf(run: RunState, { branch }: PlanStep): BranchWay {
  const { to, stepId, workflow, step } = branch!
  if (to === 'end') return { to }
  if (to === 'workflow') return { to, workflow: workflow!, step: step! }
  if (!run.captured.includes(stepId ?? ''))
    throw new AuthoringError('The step this branch leads to is not in the workflow.')
  return { to, step: run.planned(stepId!).name }
}

/** The settings without what Studio does not have. */
const without = (settings: Settings, item: string): Settings => ({
  ...settings,
  entryRule: settings.entryRule === item ? null : settings.entryRule,
  startRule: settings.startRule === item ? null : settings.startRule,
  buttons: settings.buttons.filter(({ target, step }) => target !== item && step !== item),
})

/**
 * Does something that relies on names in Studio. What Studio does not have is for a person to decide.
 * Returns whether it was done.
 */
async function withNames(run: RunState, stepId: string, work: () => Promise<void>): Promise<boolean> {
  for (;;) {
    try {
      await work()
      run.entered.set(stepId, dueNow(run, run.planned(stepId).settings))
      return true
    } catch (error) {
      if (!(error instanceof NotInStudio)) throw error
      const step = run.planned(stepId)
      const isBranch = step.action === 'branch'
      const answer = await run.ask({
        stepId,
        title: `Studio does not offer "${error.item}"`,
        detail: `"${step.name}" needs it. ${error.message} This tool only uses rules and content that are there. If you make it now, do it in another window, not in this Studio.`,
        options: [
          { id: 'again', label: 'It is there now, try again' },
          { id: 'leave', label: isBranch ? 'Leave this branch out' : 'Do without it' },
          { id: 'stop', label: 'Stop the run' },
        ],
      })
      if (answer === 'stop') throw new StoppedError()
      if (answer !== 'leave') continue
      if (isBranch) return false
      run.adjust(stepId, { settings: without(step.settings, error.item) }, `It does without "${error.item}".`)
      run.note(stepId, `Studio does not offer "${error.item}", so it was left out.`)
    }
  }
}

/** Enters what the plan says about a step that is in Studio already. */
async function enter(run: RunState, stepId: string): Promise<void> {
  const { studio } = run.context
  await withNames(run, stepId, async () => {
    const order = run.captured.indexOf(stepId) + 1
    const step = run.planned(stepId)
    const entered = run.entered.get(stepId) ?? null
    if (step.action === 'message')
      await studio.configureMessage(order, run.nth(stepId), settingsOf(step, 'CLICK_NEXT'), entered)
    else if (step.action === 'branch')
      await studio.configureBranch(run.nth(stepId), step.branch!.rule, wayOf(run, step))
    else await studio.configureStep(order, dueFor(run, run.work.get(stepId)!), entered)
  })
}

/**
 * Puts a message or a branch in, at its place among the captured steps. Returns false when a person leaves
 * it out because of something Studio does not have.
 */
export async function insertDrawn(run: RunState, stepId: string): Promise<boolean> {
  const { studio, ledger } = run.context
  const { steps } = ledger.plan
  const placeOf = (id: string) => steps.findIndex(step => step.id === id)
  const at = run.captured.filter(id => placeOf(id) < placeOf(stepId)).length
  const step = run.planned(stepId)
  if (step.action === 'message') {
    // One that an earlier try left behind would be a second one.
    if ((await studio.countSteps()) > run.cards) await studio.deleteStep(at + 1)
    await studio.addMessage(at + 1, step.name)
  } else {
    const nth = run.captured.slice(0, at).filter(id => run.planned(id).action === 'branch').length + 1
    const isAdded = await withNames(run, stepId, () =>
      studio.addBranch(at + 1, nth, step.branch!.rule, wayOf(run, step)),
    )
    if (!isAdded) {
      // To Studio, a branch that came and went is a change, and it does not leave a workflow with changes.
      await run.save()
      return false
    }
  }
  run.captured.splice(at, 0, stepId)
  run.renumber()
  // Nothing in the application belongs to it, so there is nothing left to do for it there.
  run.update(stepId, { state: 'captured', performed: true })
  return true
}

/**
 * Saves everything captured so far, then checks and repairs it until it is right or a person takes over. `onSaved`
 * hears what Studio has now, before anything about it is noted.
 */
export async function commit(
  run: RunState,
  stepIds: readonly string[],
  onSaved?: (stored: StoredWorkflow) => void,
): Promise<void> {
  if (stepIds.length === 0) return
  const { studio, app, listener } = run.context
  listener.phase('Saving and checking the draft')
  await studio.endCapture()
  await app.restPointer()
  const orderOf = (id: string) => run.captured.indexOf(id) + 1

  for (const id of stepIds) {
    // A branch is entered as a whole when it is put in.
    if (run.record(id).state !== 'captured' || run.planned(id).action !== 'branch') await enter(run, id)
    run.move(id, 'configured')
  }

  for (let round = 1; ; round++) {
    const stored = await run.save()
    onSaved?.(stored)
    const open: Array<{ id: string; verdict: Verdict }> = []
    for (const id of stepIds) {
      const order = orderOf(id)
      const step = stored.steps[order - 1]
      const work = run.work.get(id)
      let verdict: Verdict
      if (work && !isDrawn(work.step)) {
        verdict = await judgeStored(run, work, order, step)
        await askAboutPreset(run, work, step)
        run.record(id).selection = step?.selection ?? null
        run.record(id).trigger = work.settings.trigger
      } else {
        const saved = savedCheck(run, id, stored)
        verdict = { checks: [saved], settingsWrong: saved.status === 'fail', selectionWrong: false }
        run.record(id).trigger = run.planned(id).action === 'message' ? 'CLICK_NEXT' : null
      }
      run.check(id, verdict.checks)
      if (failed(verdict.checks)) open.push({ id, verdict })
      else {
        run.move(id, 'verified')
        run.move(id, 'saved')
      }
    }
    if (open.length === 0) return

    if (round % ROUNDS === 0) {
      const names = open.map(({ id, verdict }) => {
        const reasons = verdict.checks.filter(({ status }) => status === 'fail').map(({ detail }) => detail)
        return `Step ${orderOf(id)}: ${reasons.join(' ')}`
      })
      const answer = await run.ask({
        stepId: open[0]!.id,
        title: 'Some steps could not be put right',
        detail: names.join('\n'),
        options: [
          { id: 'again', label: 'I corrected it in Studio, check again' },
          { id: 'leave', label: 'Go on, and list it as open' },
          { id: 'stop', label: 'Stop the run' },
        ],
      })
      if (answer === 'stop') throw new StoppedError()
      if (answer === 'leave') {
        for (const { id } of open) run.move(id, 'saved')
        return
      }
      continue
    }
    for (const { id, verdict } of open) {
      const order = orderOf(id)
      const work = run.work.get(id)
      if (verdict.selectionWrong && work)
        await repairSelection(run, work, order, stored.steps[order - 1], verdict)
      if (verdict.settingsWrong) {
        run.entered.delete(id)
        await enter(run, id)
        run.repaired(id, 'Its settings were entered again.')
      }
    }
  }
}

/** Takes out entry rules that an earlier run has put in, so that a preview starts at the first step. */
export async function keepEntryRules(run: RunState, stored: StoredWorkflow): Promise<void> {
  const early = run.captured.filter((id, index) => stored.steps[index]?.look.hasEntryRule && run.work.has(id))
  if (early.length > 0) await commit(run, early)
}

/** Puts the entry rules in, once nothing is played any more. */
export async function addEntryRules(run: RunState): Promise<void> {
  const { context, captured } = run
  run.keepsEntryRules = false
  const ids = captured.filter(id => run.work.has(id) && run.planned(id).settings.entryRule)
  if (ids.length === 0) return
  context.listener.phase('Adding the entry points')
  const states = new Map(ids.map(id => [id, run.record(id).state]))
  await run.attempt(ids[0]!, 'The entry points could not be added', () => commit(run, ids))
  for (const id of ids) {
    run.move(id, states.get(id)!)
    run.note(
      id,
      "Its entry rule went in after the preview, because Studio's preview would start at this step. Try it with the rule, too.",
    )
  }
}
