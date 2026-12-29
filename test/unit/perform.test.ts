import { describe, expect, it, vi } from 'vitest'
import type { Target } from '../../src/app/screen.js'
import type { LedgerEvent } from '../../src/core/ledger.js'
import type { Plan } from '../../src/core/plan.js'
import { AuthoringError, StoppedError, type ElementInfo } from '../../src/core/types.js'
import type { HumanQuestion } from '../../src/orchestrator/human.js'
import { RunState } from '../../src/orchestrator/state.js'
import { freshRecord, type RunContext } from '../../src/orchestrator/records.js'
import { sameControl } from '../../src/orchestrator/target.js'
import { info, planStep } from './make.js'

const frame = { url: () => 'https://app.test/', parentFrame: () => null } as unknown as Target['frame']

/** A run whose page describes the element as `now`, whatever it was when it was found. */
function runWith(now: Partial<ElementInfo>, url = 'https://app.test/', answer = 'go') {
  const pressed = vi.fn()
  /** Like the driver: checks the element once more, then acts. `beforePress` is what the page does meanwhile. */
  const page = { beforePress: (): void => undefined }
  const perform = async (_t: unknown, _a: unknown, _d: unknown, check: (target: Target) => Promise<void>) => {
    page.beforePress()
    await check({ frame, info: info(now) })
    pressed()
  }
  const step = planStep()
  const app = {
    page: { url: () => url },
    show: async (target: Target) => target,
    pointedAt: async (target: Target) => ({ ...target, info: info(now) }),
    mark: async () => [],
    clearPointer: async () => undefined,
    message: async () => '',
    perform,
    frames: {
      call: async (_: unknown, name: string) => (name === 'describe' ? info(now) : { profileId: 'generic' }),
    },
  }
  const run = new RunState({
    app,
    config: { application: { allowedHosts: ['app.test'] }, profiles: {} },
    ledger: { plan: { steps: [step] }, write: () => undefined },
    listener: { step: () => undefined, phase: () => undefined },
    human: { ask: async () => answer, tell: () => undefined },
    signal: new AbortController().signal,
  } as unknown as RunContext)
  return {
    run,
    page,
    perform: pressed,
    step,
    target: { frame, info: info({ label: 'Edit' }) },
  }
}

describe('acting on the application', () => {
  it('judges the element as it is now, not as it was when it was found', async () => {
    const { run, perform, step, target } = runWith({ label: 'Save' })
    await expect(run.perform(step, target)).rejects.toThrow('was not pressed')
    expect(perform).not.toHaveBeenCalled()
  })

  it('does nothing on another site', async () => {
    const { run, perform, step, target } = runWith({ label: 'Edit' }, 'https://other.test/')
    await expect(run.perform(step, target)).rejects.toThrow('left the application')
    expect(perform).not.toHaveBeenCalled()
    await expect(run.assertInside(step)).rejects.toThrow('stopped')
  })

  it('goes on there only when a person says that it belongs to the test system', async () => {
    const { run, perform, step, target } = runWith({ label: 'Edit' }, 'https://other.test/', 'allow')
    await run.assertInside(step)
    await run.perform(step, target)
    expect(perform).toHaveBeenCalledOnce()
  })

  it('asks about a doubtful control once, and again when it is another one', async () => {
    const now: Partial<ElementInfo> = { label: '', consequence: 'unclear' }
    const { run, perform, step, target } = runWith(now)
    await run.perform(step, target)
    await run.perform(step, target)
    expect(perform).toHaveBeenCalledTimes(2)
    expect(run.questions).toBe(1)
    now.fingerprint = 'b'
    await run.perform(step, target)
    expect(run.questions).toBe(2)
  })

  it('asks again when the same press would now do something else', async () => {
    const now: Partial<ElementInfo> = { label: '', consequence: 'unclear', selected: false }
    const { run, step, target } = runWith(now)
    await run.perform(step, target)
    await run.perform(step, target)
    expect(run.questions).toBe(1)
    now.selected = true
    await run.perform(step, target)
    expect(run.questions).toBe(2)
    await run.perform({ ...step, action: 'press-enter' }, target)
    expect(run.questions).toBe(3)
  })

  it('gives a step that is read later no ID and no results of one that was taken out', async () => {
    const { run, step } = runWith({})
    run.records.set('s2', { ...freshRecord('s2'), performed: true })
    const save = planStep({ id: 's2', label: 'Save', name: 'Save it', source: 'Save' })
    Object.assign(run.context, {
      reading: { hasMore: true, isOver: true, take: async () => ({ steps: [save] }) },
      ledger: {
        plan: { workflowName: 'Test', steps: [step], questions: [] },
        procedure: 'Click New\nSave',
        changePlan: (plan: Plan) => void Object.assign(run.context.ledger, { plan }),
        write: () => undefined,
      },
    })
    Object.assign(run.context.app, { setSamples: () => undefined })
    await run.readOn(true)
    expect(run.context.ledger.plan.steps.map(({ id }) => id)).toEqual(['s1', 's2-2'])
    expect(run.record('s2-2').performed).toBe(false)
  })

  it('does not take a control for the same one because both labels hold a sample value', () => {
    const { run, step } = runWith({})
    const hideSamples = (text: string) => text.replace(/Berlin|Paris/, '[sample]')
    run.context.ledger.hideSamples = hideSamples
    const isKnown = (label: string, now: string) => {
      const target = { ...info({ label }), place: '' }
      run.records.set(step.id, { ...freshRecord(step.id), target })
      return run.isTargetOf(step.id, info({ label: now }))
    }
    expect(isKnown('Open Berlin', 'Open Berlin')).toBe(true)
    expect(isKnown('Open Berlin', 'Open Paris')).toBe(false)
    // Read back from the disk.
    expect(isKnown('Open [sample]', 'Open Berlin')).toBe(true)
    expect(isKnown('Open [sample]', 'Close Berlin')).toBe(false)
  })

  it('does not press what the page put in its place after the approval', async () => {
    const now: Partial<ElementInfo> = { label: '', consequence: 'unclear' }
    const { run, page, perform, step, target } = runWith(now)
    page.beforePress = () => void (now.fingerprint = 'another record')
    await expect(run.perform(step, target)).rejects.toThrow('changed before it could be pressed')
    page.beforePress = () => Object.assign(now, { label: 'Delete', consequence: 'final' })
    await expect(run.perform(step, target)).rejects.toThrow('changed before it could be pressed')
    expect(perform).not.toHaveBeenCalled()
  })

  it('approves what the person was asked about, not what is there after the answer', async () => {
    const now: Partial<ElementInfo> = { label: 'One', consequence: 'unclear', fingerprint: 'one' }
    const { run, step, target } = runWith(now)
    const titles: string[] = []
    run.context.human.ask = async ({ title }) => {
      titles.push(title)
      Object.assign(now, { label: 'Two', fingerprint: 'two' })
      return 'go'
    }
    await expect(run.perform(step, target)).rejects.toThrow('changed before it could be pressed')
    await run.perform(step, target)
    expect(titles.map(title => title.split('"')[1])).toEqual(['One', 'Two'])
  })

  it('leaves it alone when the person does not allow it', async () => {
    const { run, perform, step, target } = runWith(
      { label: '', consequence: 'unclear' },
      undefined,
      'capture',
    )
    await expect(run.perform(step, target)).rejects.toThrow('was not pressed')
    expect(perform).not.toHaveBeenCalled()
  })
})

describe('what fails', () => {
  /** A run in which a person gives these answers, one after the other. */
  const attempting = (answers: string[]) => {
    const questions: HumanQuestion[] = []
    const written: LedgerEvent[] = []
    const run = new RunState({
      app: {
        message: async () => '',
        settle: async () => ({ ready: true, busy: false }),
        page: { isClosed: () => false },
      },
      ledger: { plan: { steps: [planStep()] }, write: (event: LedgerEvent) => written.push(event) },
      listener: { step: () => undefined, phase: () => undefined },
      human: {
        ask: async (question: HumanQuestion) => {
          questions.push(question)
          return answers.shift() ?? 'stop'
        },
        tell: () => undefined,
      },
      signal: new AbortController().signal,
    } as unknown as RunContext)
    return { run, questions, written }
  }
  const failing = (times: number) => {
    let left = times
    return vi.fn(async () => {
      if (left-- > 0) throw new AuthoringError('It is covered.', 'Close what covers it.')
    })
  }

  it('is tried twice more before a person is asked, and as often again after "Try again"', async () => {
    const { run, questions, written } = attempting(['retry'])
    const action = failing(4)
    expect(await run.attempt('s1', 'It could not be done', action)).toBe('ok')
    expect(action).toHaveBeenCalledTimes(5)
    expect(questions).toMatchObject([
      {
        stepId: 's1',
        title: 'It could not be done',
        detail: 'It is covered. Close what covers it.',
        options: [{ id: 'retry' }, { id: 'stop' }],
      },
    ])
    expect(run.record('s1').retries).toBe(4)
    expect(written.filter(({ type }) => type === 'retry')).toEqual(
      Array(4).fill({
        type: 'retry',
        stepId: 's1',
        what: 'It could not be done',
        detail: 'It is covered.',
      }),
    )
  })

  it('leaves on record what never came, not only that time was up', async () => {
    const { run, written } = attempting([])
    const late = new Error(
      "click: Timeout.\nCall log:\n\u001b[2m  - waiting for locator('x')\u001b[22m\n  - more",
    )
    await run.attempt('s1', 'x', vi.fn().mockRejectedValueOnce(late).mockResolvedValue(undefined))
    expect(written).toMatchObject([{ detail: "click: Timeout. waiting for locator('x')" }])
  })

  it('is left to a person only where that is possible, and then not done again', async () => {
    const { run, questions } = attempting(['done'])
    const action = failing(9)
    expect(await run.attempt('s1', 'x', action, { byHand: true, retries: 0 })).toBe('done')
    expect(action).toHaveBeenCalledOnce()
    expect(questions[0]!.options.map(({ id }) => id)).toEqual(['retry', 'done', 'stop'])
  })

  it('ends the run when the person says so, and is not tried again when it is a mistake of ours', async () => {
    await expect(attempting(['stop']).run.attempt('s1', 'x', failing(9))).rejects.toThrow(StoppedError)
    const broken = vi.fn(async () => {
      throw new TypeError('x is not a function')
    })
    const { run, questions } = attempting([])
    await expect(run.attempt('s1', 'x', broken)).rejects.toThrow(TypeError)
    expect([broken.mock.calls.length, questions.length]).toEqual([1, 0])
  })
})

it('starts from what an earlier run noted, so that nothing of it is lost when it gets no further', () => {
  const record = { ...freshRecord('s1'), state: 'saved', order: 1 }
  const run = new RunState({
    ledger: {
      plan: { steps: [planStep(), planStep({ id: 's2' })] },
      entries: () => [{ type: 'step', record }],
    },
    signal: new AbortController().signal,
  } as unknown as RunContext)
  expect([run.record('s1'), run.record('s2')]).toEqual([record, freshRecord('s2')])
})

it('knows a control again by kind and label, and a record by kind', () => {
  const known = { label: 'Edit', kind: 'button' }
  expect(sameControl(info({ label: 'edit' }), known)).toBe(true)
  expect(sameControl(info({ label: 'Delete' }), known)).toBe(false)
  expect(sameControl(info({ kind: 'cell', isRecordData: true }), { label: 'Example', kind: 'cell' })).toBe(
    true,
  )
  expect(sameControl(info({ kind: 'button', isRecordData: true }), { label: 'Example', kind: 'cell' })).toBe(
    false,
  )
})
