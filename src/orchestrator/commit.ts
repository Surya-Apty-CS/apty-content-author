import { checkSaved } from '../checker/saved.js'
import { checkSelection, type SelectionReview } from '../checker/selection.js'
import type { CheckResult } from '../core/types.js'
import { StoppedError } from '../core/types.js'
import type { StoredStep } from '../studio/stored.js'
import type { RunState, Work } from './state.js'

const ROUNDS = 3

interface Verdict {
  checks: CheckResult[]
  settingsWrong: boolean
  selectionWrong: boolean
}

const failed = (checks: readonly CheckResult[]): boolean => checks.some(({ status }) => status === 'fail')

/** Checks what was really stored against the live page, while the step's own screen is still open. */
async function judgeStored(
  run: RunState,
  work: Work,
  order: number,
  stored: StoredStep | undefined,
): Promise<Verdict> {
  const { app, config } = run.context
  const saved = checkSaved(stored, order, work.settings)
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
    review = {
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
  return {
    checks: [...review.checks, saved],
    settingsWrong: saved.status === 'fail',
    selectionWrong: !review.passed,
  }
}

async function repairSelection(
  run: RunState,
  work: Work,
  order: number,
  stored: StoredStep | undefined,
): Promise<void> {
  const { app, studio, config } = run.context
  const { proof } = work
  const live = await app.renew(work.target)
  if (proof && stored?.selection) {
    const corrected = { ...stored.selection, selector: proof.selection.selector }
    const works = !live || (await checkSelection(app, corrected, live, config.profiles, true)).passed
    if (works) {
      await studio.editSelector(order, proof.selection.selector)
      run.repaired(work.step.id, 'Its selector was replaced by one that lasts.')
      return
    }
  }
  if (!live) return
  await studio.reRecord(order, () => app.aim(live))
  run.repaired(work.step.id, 'It was captured again.')
}

/** Saves everything captured so far, then checks and repairs it until it is right or a person takes over. */
export async function commit(run: RunState, stepIds: readonly string[]): Promise<void> {
  if (stepIds.length === 0) return
  const { studio, app, ledger, listener } = run.context
  listener.phase('Saving and checking the draft')
  await studio.endCapture()
  await app.restPointer()
  const orderOf = (id: string) => run.captured.indexOf(id) + 1

  for (const id of stepIds) {
    await studio.configureStep(orderOf(id), run.work.get(id)!.settings)
    run.move(id, 'configured')
  }

  for (let round = 1; ; round++) {
    const stored = await studio.save(ledger.plan.workflowName)
    run.stored = stored
    ledger.write({ type: 'saved', workflowId: stored.id, steps: stored.steps.length })
    const open: Array<{ id: string; verdict: Verdict }> = []
    for (const id of stepIds) {
      const order = orderOf(id)
      const step = stored.steps[order - 1]
      const verdict = await judgeStored(run, run.work.get(id)!, order, step)
      run.record(id).selection = step?.selection ?? null
      run.record(id).trigger = run.work.get(id)!.settings.trigger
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
      const work = run.work.get(id)!
      if (verdict.selectionWrong) await repairSelection(run, work, order, stored.steps[order - 1])
      if (verdict.settingsWrong) {
        await studio.configureStep(order, work.settings)
        run.repaired(id, 'Its settings were entered again.')
      }
    }
  }
}
