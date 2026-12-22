import { describe, expect, it, vi } from 'vitest'
import type { Target } from '../../src/app/driver.js'
import type { ElementInfo } from '../../src/core/types.js'
import { RunState, type RunContext } from '../../src/orchestrator/state.js'
import { sameControl } from '../../src/orchestrator/target.js'
import { info, planStep } from './make.js'

/** A run whose page describes the element as `now`, whatever it was when it was found. */
function runWith(now: Partial<ElementInfo>, url = 'https://app.test/', answer = 'go') {
  const perform = vi.fn(async () => undefined)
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
  return { run, perform, step, target: { frame: null as never, info: info({ label: 'Edit' }) } }
}

describe('acting on the application', () => {
  it('judges the element as it is now, not as it was when it was found', async () => {
    const { run, perform, step, target } = runWith({ label: 'Save' })
    await expect(run.perform(step, target)).rejects.toThrow('commits or removes')
    expect(perform).not.toHaveBeenCalled()
  })

  it('does nothing on another site', async () => {
    const { run, perform, step, target } = runWith({ label: 'Edit' }, 'https://other.test/')
    await expect(run.perform(step, target)).rejects.toThrow('left the application')
    expect(perform).not.toHaveBeenCalled()
    expect(() => run.assertInside(step)).toThrow('led out')
  })

  it('acts on a doubtful control only after a person allowed it', async () => {
    const unclear = { label: '', consequence: 'unclear' } as const
    const { run, perform, step, target } = runWith(unclear)
    await expect(run.perform(step, target)).rejects.toThrow('may commit')
    expect(await run.permit(step, { ...target, info: info(unclear) })).toBe(true)
    await run.perform(step, target)
    expect(perform).toHaveBeenCalledOnce()
    const refused = runWith(unclear, undefined, 'capture')
    expect(await refused.run.permit(step, { ...target, info: info(unclear) })).toBe(false)
    await expect(refused.run.perform(step, target)).rejects.toThrow('may commit')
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
