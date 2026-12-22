import type { Target } from '../app/driver.js'
import { prove } from '../checker/selection.js'
import { normalise, squash } from '../core/text.js'
import { AuthoringError, StoppedError, type CheckResult } from '../core/types.js'
import { poll } from '../core/wait.js'
import type { PreviewSign } from '../studio/driver.js'
import type { RunState } from './state.js'

const NEXT: ReadonlySet<string> = new Set(['CLICK_NEXT'])

interface Failure {
  stepId: string
  /** The element meant, when it is on the screen, so that a better selector can be looked for. */
  target: Target | null
}

const result = (status: CheckResult['status'], detail: string): CheckResult => ({
  name: 'preview',
  status,
  detail,
})

/** Plays the saved draft from a fresh start, as a user would, and judges every balloon. */
class Preview {
  constructor(private readonly run: RunState) {}

  private async signFor(name: string, order: number): Promise<PreviewSign | null> {
    const { studio, config, signal } = this.run.context
    return poll(
      async () => {
        const sign = await studio.previewSign()
        if (sign?.kind === 'broken') return sign.order === order ? sign : null
        return sign && squash(sign.stepName) === squash(name) ? sign : null
      },
      { timeout: config.timing.previewSeconds * 1000, interval: 200, signal },
    )
  }

  /** The element the balloon belongs to, by Apty's own lookup, if it is still the one that was captured. */
  private async targetOf(stepId: string): Promise<{ target: Target | null; problem: string | null }> {
    const { app } = this.run.context
    const record = this.run.record(stepId)
    if (!record.selection) return { target: null, problem: 'The saved step has no element.' }
    const { hits } = await app.lookUp(record.selection)
    const hit = hits.find(({ result: found }) => found.chosenRendered && found.chosenId !== null)
    const info = hit && (await app.frames.call(hit.frame, 'describe', hit.result.chosenId!))
    if (!hit || !info) return { target: null, problem: 'Its element is not on the screen.' }
    const target = { frame: hit.frame, info }
    const wanted = this.run.work.get(stepId)?.target.info
    const known = record.target
    const same =
      info.isRecordData || wanted?.isRecordData || !known
        ? true
        : normalise(info.label) === normalise(known.label) && info.kind === known.kind
    return { target, problem: same ? null : `The balloon is on "${info.label}", not on "${known!.label}".` }
  }

  async play(): Promise<Failure | null> {
    const { studio, app, ledger, config, signal } = this.run.context
    const { captured } = this.run
    await app.goto(config.application.startUrl)
    await studio.startPreview()
    try {
      for (const [index, stepId] of captured.entries()) {
        const step = ledger.plan.steps.find(({ id }) => id === stepId)!
        const record = this.run.record(stepId)
        const isLast = index === captured.length - 1
        const sign = await this.signFor(step.name, index + 1)
        if (sign?.kind !== 'balloon') {
          const ended = !(await studio.isPreviewing())
          const why = ended
            ? 'The preview ended before this step.'
            : sign
              ? 'Apty could not find the element and showed its recovery card.'
              : 'Its balloon did not appear.'
          this.run.check(stepId, [result('fail', why)])
          this.skipRest(index + 1)
          const work = this.run.work.get(stepId)
          const { target: known } = await this.targetOf(stepId)
          return { stepId, target: known ?? (work ? await app.renew(work.target) : null) }
        }
        const { target, problem } = await this.targetOf(stepId)
        if (!target || problem) {
          this.run.check(stepId, [result('fail', problem ?? 'Its element is not on the screen.')])
          this.skipRest(index + 1)
          return { stepId, target: null }
        }
        const inFrame = sign.frame === target.frame
        const shown = inFrame
          ? 'Its balloon appeared on the right element.'
          : 'Its balloon appeared, drawn by another frame than the element.'
        this.run.check(stepId, [result('pass', shown)])
        this.run.move(stepId, 'previewed')

        const captureOnly = this.run.work.get(stepId)?.captureOnly ?? !record.performed
        if (captureOnly) {
          if (!isLast)
            this.skipRest(index + 1, 'The step before is never pressed, so the preview stops there.')
          return null
        }
        await this.act(stepId, target, sign, isLast)
        if (record.checks.some(({ name, status }) => name === 'trigger' && status === 'caution')) {
          const name =
            captured[index + 1] && ledger.plan.steps.find(({ id }) => id === captured[index + 1])!.name
          if (!name || (await this.signFor(name, index + 2))?.kind === 'balloon') {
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
      if (!signal.aborted && !app.page.isClosed()) await studio.stopPreview()
    }
  }

  private async act(stepId: string, target: Target, sign: PreviewSign, isLast: boolean): Promise<void> {
    const { app, studio, ledger } = this.run.context
    const step = ledger.plan.steps.find(({ id }) => id === stepId)!
    const record = this.run.record(stepId)
    try {
      await app.perform(target, step.action, step.sampleData)
      if (target.info.expanded === true && step.action === 'click') {
        // It was open already, and the click has just closed it.
        const now = await app.renew(target)
        if (now && (await app.state(now)).expanded === false) await app.perform(now, 'click', null)
      }
    } catch (error) {
      if (!(error instanceof AuthoringError)) throw error
      throw new AuthoringError(
        `During the preview, "${step.name}" could not be carried out. ${error.message}`,
        error.advice,
      )
    }
    if (record.trigger && NEXT.has(record.trigger) && sign.kind === 'balloon') {
      const now = (await studio.previewSign()) ?? sign
      if (now.kind !== 'balloon') return
      await studio.pressPreviewButton(now.frame, isLast && now.hasDone ? 'done' : 'next')
    }
    app.takeSurprises()
  }

  private skipRest(from: number, why = 'The preview did not get this far.'): void {
    for (const id of this.run.captured.slice(from)) this.run.check(id, [result('not-tested', why)])
  }
}

/** Previews, repairs what the preview shows to be wrong, and previews again. */
export async function previewAll(run: RunState): Promise<void> {
  const { studio, ledger, app, config, listener, signal } = run.context
  const tried = new Map<string, Set<string>>()
  for (let round = 1; ; round++) {
    listener.phase(round === 1 ? 'Preview from a fresh start' : `Preview again (${round})`)
    const stored = await studio.reopen(ledger.plan.workflowName)
    run.stored = stored
    if (stored.steps.length !== run.captured.length) {
      throw new AuthoringError(
        `The saved draft has ${stored.steps.length} steps, not ${run.captured.length}.`,
      )
    }
    let failure: Failure | null = null
    let problem: string | null = null
    try {
      failure = await new Preview(run).play()
    } catch (error) {
      if (signal.aborted) throw new StoppedError()
      if (!(error instanceof AuthoringError)) throw error
      problem = error.message
    }
    if (!failure && !problem) return

    if (failure?.target) {
      const { stepId, target } = failure
      const used = tried.get(stepId) ?? new Set([run.record(stepId).selection?.selector ?? ''])
      tried.set(stepId, used)
      const better = used.size < 3 ? await prove(app, target!, config.profiles, used) : null
      if (better) {
        used.add(better.selection.selector)
        await studio.editSelector(run.captured.indexOf(stepId) + 1, better.selection.selector)
        const again = await studio.save(ledger.plan.workflowName)
        run.record(stepId).selection = again.steps[run.captured.indexOf(stepId)]?.selection ?? null
        run.repaired(stepId, 'Its selector was replaced after the preview.')
        continue
      }
    }
    const stepId = failure?.stepId ?? null
    const detail = stepId ? run.record(stepId).checks.find(({ name }) => name === 'preview')?.detail : problem
    const answer = await run.ask({
      stepId,
      title: 'The preview did not get through',
      detail: detail ?? '',
      options: [
        { id: 'again', label: 'Preview again' },
        { id: 'leave', label: 'Finish, and list it as open' },
      ],
    })
    if (answer !== 'again') {
      for (const id of run.captured) {
        if (!run.record(id).checks.some(({ name }) => name === 'preview')) {
          run.check(id, [result('not-tested', 'The preview did not get this far.')])
        }
      }
      return
    }
  }
}
