import { describe, expect, it, vi } from 'vitest'
import type { Target } from '../../src/app/driver.js'
import type { ElementInfo } from '../../src/core/types.js'
import { RunState, type RunContext } from '../../src/orchestrator/state.js'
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
