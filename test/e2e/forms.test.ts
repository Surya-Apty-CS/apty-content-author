import { afterAll, beforeAll, expect, it } from 'vitest'
import { readStoredWorkflow } from '../../src/studio/stored.js'
import { startFixtureApps, type FixtureApps } from '../fixtures/apps/server.js'
import { openBench, step } from './harness.js'

let apps: FixtureApps
beforeAll(async () => {
  apps = await startFixtureApps()
})
afterAll(() => apps.close())

const draftNamed = (name: string) =>
  readStoredWorkflow([...apps.drafts.values()].find(({ locales }) => locales[0]?.name === name))!

it.concurrent(
  'athena: framesets, a frame of another site and a form in a shadow root',
  async () => {
    const bench = await openBench(apps, '/athena')
    try {
      const result = await bench.run({
        workflowName: 'Register a patient',
        questions: [],
        steps: [
          step({ id: 's1', label: 'Department', action: 'select', sampleData: 'Main Office' }),
          step({ id: 's2', label: 'Last name', action: 'type', sampleData: 'Example' }),
          step({ id: 's3', label: 'No email address', action: 'check' }),
          step({ id: 's4', label: 'Save', final: true }),
        ],
      })
      expect({ problem: result.problem, questions: bench.questions }).toEqual({
        problem: null,
        questions: [],
      })
      expect(result.records.map(({ outcome }) => outcome)).not.toContain('NEEDS YOU')
      const { steps } = draftNamed('Register a patient')
      expect(steps.map(({ triggers }) => triggers[0])).toEqual([
        'CLICK_NEXT',
        'CLICK_NEXT',
        'CLICK_ELEMENT',
        'CLICK_ELEMENT',
      ])
      expect(steps[1]!.selection).toMatchObject({
        framePath: ['[name="GlobalWrapper"]', '[name="frameContent"]'],
      })
      expect(steps[1]!.selection!.shadowHosts).toHaveLength(1)
    } finally {
      await bench.close()
    }
  },
  120_000,
)

it.concurrent(
  'Lightning: nested shadow roots, changing IDs and a hidden copy of the form',
  async () => {
    const bench = await openBench(apps, '/lightning')
    try {
      const result = await bench.run({
        workflowName: 'Create an account',
        questions: [],
        steps: [
          step({ id: 's1', label: 'Account Name', action: 'type', sampleData: 'Example Ltd' }),
          step({ id: 's2', label: 'Rating', action: 'select', sampleData: 'Warm' }),
          step({ id: 's3', label: 'Save', final: true }),
        ],
      })
      expect({ problem: result.problem, questions: bench.questions }).toEqual({
        problem: null,
        questions: [],
      })
      expect(result.records.map(({ outcome }) => outcome)).not.toContain('NEEDS YOU')
      const { steps } = draftNamed('Create an account')
      expect(steps.map(({ selection }) => selection!.shadowHosts.length)).toEqual([2, 2, 1])
      expect(steps[0]!.selection!.selector).toBe('[name="Name"]')
    } finally {
      await bench.close()
    }
  },
  120_000,
)

it.concurrent(
  'does not stop at a made-up value that the application refuses, but says so',
  async () => {
    const bench = await openBench(apps, '/athena')
    try {
      const madeUp = { sampleData: 'Sample', proposedData: 'Sample' }
      const result = await bench.run({
        workflowName: 'Made-up values',
        questions: [],
        steps: [
          step({ id: 's1', label: 'Department', action: 'select', ...madeUp }),
          step({ id: 's2', label: 'Last name', action: 'type', ...madeUp }),
        ],
      })
      expect({ problem: result.problem, questions: bench.questions }).toEqual({
        problem: null,
        questions: [],
      })
      expect(result.records.map(({ note }) => note?.includes('did not take') ?? false)).toEqual([true, false])
      expect(result.records.map(({ outcome }) => outcome)).not.toContain('NEEDS YOU')
    } finally {
      await bench.close()
    }
  },
  120_000,
)
