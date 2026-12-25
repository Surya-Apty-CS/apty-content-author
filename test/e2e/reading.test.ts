import { afterAll, beforeAll, expect, it } from 'vitest'
import type { Plan } from '../../src/core/plan.js'
import { readStoredWorkflow } from '../../src/studio/stored.js'
import { startFixtureApps, type FixtureApps } from '../fixtures/apps/server.js'
import { openBench, step } from './harness.js'

const TIMEOUT = 120_000
let apps: FixtureApps
beforeAll(async () => {
  apps = await startFixtureApps()
})
afterAll(() => apps.close())

const LABELS = ['New', 'Close', 'Settings', 'Regions']
const planOf = (workflowName: string, count: number, questions: string[] = []): Plan => ({
  workflowName,
  questions,
  steps: LABELS.slice(0, count).map((label, index) => step({ id: `s${index + 1}`, label })),
})
const namesIn = (name: string) =>
  readStoredWorkflow([...apps.drafts.values()].find(({ locales }) => locales[0]?.name === name))!.steps.map(
    ({ name: step }) => step,
  )

/** Something that happens later, for others to wait for. */
function later() {
  let happen!: () => void
  const happened = new Promise<void>(resolve => (happen = resolve))
  return { happen, happened }
}

it.concurrent(
  'clicks and records the first steps while the rest of the text is still being read',
  async () => {
    const bench = await openBench(apps, '/office')
    try {
      const whole = planOf('Bit by bit', 4, ['Which region?'])
      const [firstIsDone, secondIsAsked] = [later(), later()]
      const begun: string[] = []
      const result = await bench.run(whole, {
        async read(onPart) {
          onPart(planOf('Bit by bit', 1))
          await new Promise(resolve => setTimeout(resolve, 500))
          onPart(planOf('Bit by bit', 2))
          // The rest is only there once the first step was clicked.
          await firstIsDone.happened
          onPart(planOf('Bit by bit', 3))
          await secondIsAsked.happened
          return whole
        },
        onLive: event => {
          if (event.type === 'target') begun.push(event.label)
          if (event.type === 'timing' && event.phase === 'act' && event.stepId === 's1') firstIsDone.happen()
          if (event.type === 'target' && event.stepId === 's2') secondIsAsked.happen()
        },
      })
      expect(result).toMatchObject({ status: 'finished', problem: null })
      expect(bench.questions).toEqual([])
      expect(begun.slice(0, 4)).toEqual(LABELS)
      expect(namesIn('Bit by bit')).toEqual(whole.steps.map(({ name }) => name))
      expect(result.ledger.plan.open).toEqual(['Which region?'])
      expect(bench.told).toContain('Which region?')
      expect(result.ledger.isHalfRead).toBe(false)
    } finally {
      await bench.close()
    }
  },
  TIMEOUT,
)

it.concurrent(
  'keeps what was made when the reading breaks off, and reads the rest when the run is resumed',
  async () => {
    const bench = await openBench(apps, '/office')
    try {
      const whole = planOf('Broken off', 4)
      const broken = await bench.run(whole, {
        async read(onPart) {
          onPart(planOf('Broken off', 2))
          throw new Error('The connection is gone.')
        },
      })
      expect(broken).toMatchObject({ status: 'failed', problem: 'The connection is gone.' })
      expect(broken.ledger.isHalfRead).toBe(true)
      expect(broken.records.map(({ performed }) => performed)).toEqual([true, false])

      const resumed = await bench.run(whole, { resume: broken.ledger.runId, read: async () => whole })
      expect(resumed).toMatchObject({ status: 'finished', problem: null })
      expect(namesIn('Broken off')).toEqual(whole.steps.map(({ name }) => name))
    } finally {
      await bench.close()
    }
  },
  TIMEOUT,
)

it.concurrent(
  'does not bring a step back that a person took out, when the AI had answered in one go',
  async () => {
    const bench = await openBench(apps, '/office')
    try {
      const whole = planOf('In one go', 3)
      const stopper = new AbortController()
      const first = await bench.run(whole, {
        signal: stopper.signal,
        // A plan file can hold the note of another run.
        read: async () => ({ ...whole, read: whole.steps.slice(0, 1) }),
        assistant: {
          plan: () => Promise.reject(new Error('not used')),
          choose: async () => ({ choice: null, reason: '' }),
          understand: async () => ({ kind: 'remove-step', stepId: 's3' }),
        },
        onLive: (event, { say }) => {
          if (event.type === 'target' && event.stepId === 's1') void say('leave the settings out')
          if (event.type === 'target' && event.stepId === 's2') stopper.abort()
        },
      })
      expect(first).toMatchObject({ status: 'stopped' })
      expect(first.ledger.isHalfRead).toBe(false)
      const resumed = await bench.run(whole, { resume: first.ledger.runId, read: async () => whole })
      expect(resumed).toMatchObject({ status: 'finished', problem: null })
      expect(namesIn('In one go')).toEqual(whole.steps.slice(0, 2).map(({ name }) => name))
    } finally {
      await bench.close()
    }
  },
  TIMEOUT,
)
