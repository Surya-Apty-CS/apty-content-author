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
  'renames a frame for all of its steps when only the preview shows that its name does not last',
  async () => {
    const bench = await openBench(apps, '/portal-words')
    try {
      const { problem, records } = await bench.run({
        workflowName: 'Frame of another name',
        questions: [],
        steps: [
          step({ id: 's1', label: 'Common' }),
          step({ id: 's2', label: 'Master Data', menuPath: ['Common'] }),
        ],
      })
      expect({ problem, questions: bench.questions }).toEqual({ problem: null, questions: [] })
      const renamed = 'The frame in its selector was replaced after the preview.'
      expect(
        records.map(({ repairs }) => repairs.filter(text => text.includes('after the preview'))),
      ).toEqual([[renamed], [renamed]])
      const draft = [...apps.drafts.values()].find(
        ({ locales }) => locales[0]?.name === 'Frame of another name',
      )
      for (const { selection } of readStoredWorkflow(draft)!.steps)
        expect(selection!.framePath[0]).toBe('[name="ln_app"]')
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

it.concurrent(
  'says at once that Studio could not save, and saves the draft when it can again',
  async () => {
    let isDown = true
    const bench = await openBench(apps, '/office', ({ title }) => {
      isDown = false
      return title === 'The draft could not be saved' ? 'retry' : 'stop'
    })
    try {
      await bench.session.context.route(/\/workflow/, route =>
        isDown && route.request().method() === 'POST' ? route.abort('connectionrefused') : route.fallback(),
      )
      const result = await bench.run({
        workflowName: 'Server away',
        questions: [],
        steps: [step({ id: 's1', label: 'New' })],
      })
      expect(result.problem).toBeNull()
      expect(bench.questions.map(({ detail }) => detail)).toEqual([
        expect.stringMatching(/^Studio could not save the draft\./),
      ])
      const drafts = [...apps.drafts.values()].filter(({ locales }) => locales[0]?.name === 'Server away')
      expect(drafts).toHaveLength(1)
    } finally {
      await bench.close()
    }
  },
  120_000,
)
