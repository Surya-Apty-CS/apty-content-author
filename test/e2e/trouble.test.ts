import { afterAll, beforeAll, expect, it } from 'vitest'
import { readStoredWorkflow } from '../../src/studio/stored.js'
import { startFixtureApps, type FixtureApps } from '../fixtures/apps/server.js'
import { openBench, step } from './harness.js'

let apps: FixtureApps
beforeAll(async () => {
  apps = await startFixtureApps()
})
afterAll(() => apps.close())

it.concurrent(
  'repairs a selector that only the preview shows to be wrong',
  async () => {
    const bench = await openBench(apps, '/changing')
    try {
      const result = await bench.run({
        workflowName: 'Changing',
        questions: [],
        steps: [step({ id: 's1', label: 'Go on' })],
      })
      expect({ problem: result.problem, questions: bench.questions }).toEqual({
        problem: null,
        questions: [],
      })
      expect(result.records[0]).toMatchObject({ outcome: 'REPAIRED' })
      expect(result.records[0]!.repairs).toContain('Its selector was replaced after the preview.')
      const draft = [...apps.drafts.values()].find(({ locales }) => locales[0]?.name === 'Changing')
      expect(readStoredWorkflow(draft)!.steps[0]!.selection!.selector).not.toContain('alpha')
    } finally {
      await bench.close()
    }
  },
  120_000,
)

it.concurrent(
  'never calls a step good when the server stored something else',
  async () => {
    const bench = await openBench(apps, '/awkward', () => 'leave', { losesTriggers: true })
    try {
      const result = await bench.run({
        workflowName: 'Lossy',
        questions: [],
        steps: [step({ id: 's1', label: 'Continue' })],
      })
      expect(bench.questions[0]).toMatchObject({ title: 'Some steps could not be put right' })
      expect(bench.questions[0]!.detail).toContain('advances on CLICK_NEXT, not CLICK_ELEMENT')
      expect(result.records[0]!.outcome).toBe('NEEDS YOU')
    } finally {
      await bench.close()
    }
  },
  120_000,
)
