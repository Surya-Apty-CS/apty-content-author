import { afterAll, beforeAll, expect, it } from 'vitest'
import type { Assistant } from '../../src/ai/assistant.js'
import { readStoredWorkflow } from '../../src/studio/stored.js'
import { startFixtureApps, type FixtureApps } from '../fixtures/apps/server.js'
import { openBench, step } from './harness.js'

let apps: FixtureApps
beforeAll(async () => {
  apps = await startFixtureApps()
})
afterAll(() => apps.close())

it.concurrent(
  'asks about what it cannot know, and reports what Apty cannot do',
  async () => {
    const bench = await openBench(apps, '/awkward', ({ title, options }) => {
      if (title.includes('"Edit"')) return options.find(({ label }) => label.includes('Shipping'))!.id
      if (title.includes('"Late entry"'))
        return options.find(({ label }) => label.startsWith('Suggested'))!.id
      return 'stop'
    })
    const seen: string[] = []
    const assistant: Assistant = {
      plan: () => Promise.reject(new Error('not used')),
      choose: async (_step, candidates) => {
        seen.push(JSON.stringify(candidates))
        return {
          choice: candidates.findIndex(({ label }) => label === 'Late arrival') + 1 || null,
          reason: '',
        }
      },
    }
    try {
      const result = await bench.run(
        {
          workflowName: 'Awkward',
          questions: [],
          steps: [
            step({ id: 's1', label: 'Edit' }),
            step({ id: 's2', label: 'Inside closed' }),
            step({ id: 's3', label: 'Late entry' }),
            step({ id: 's4', label: 'Continue' }),
          ],
        },
        { assistant },
      )
      expect(result.problem).toBeNull()
      expect(bench.questions.map(({ title }) => title)).toEqual([
        'Where is "Edit"?',
        'Where is "Late entry"?',
      ])
      expect(result.records.map(({ state, outcome }) => [state, outcome === 'NEEDS YOU'])).toEqual([
        ['previewed', false],
        ['blocked', true],
        ['previewed', false],
        ['previewed', false],
      ])
      expect(seen.join()).not.toContain('Do not leak this')
      const [draft] = [...apps.drafts.values()].filter(({ locales }) => locales[0]?.name === 'Awkward')
      expect(readStoredWorkflow(draft)!.steps[0]!.selection!.selector).toContain('[name="edit-shipping"]')
    } finally {
      await bench.close()
    }
  },
  120_000,
)

it.concurrent(
  'goes on after a stop, from the last saved step',
  async () => {
    const bench = await openBench(apps, '/portal')
    const plan = {
      workflowName: 'Stopped halfway',
      questions: [],
      steps: [
        step({ id: 's1', label: 'Common' }),
        step({ id: 's2', label: 'Master Data', menuPath: ['Common'] }),
        step({ id: 's3', label: 'Business Partners', menuPath: ['Common', 'Master Data'] }),
        step({ id: 's4', label: 'New' }),
      ],
    }
    try {
      const stopper = new AbortController()
      const first = await bench.run(plan, {
        signal: stopper.signal,
        onPhase: text => {
          if (text.startsWith('Step 4')) stopper.abort()
        },
      })
      expect(first.status).toBe('stopped')
      expect(first.records.map(({ state }) => state)).toEqual(['saved', 'saved', 'saved', 'planned'])

      const second = await bench.run(plan, { resume: first.ledger.runId })
      expect({ problem: second.problem, questions: bench.questions }).toEqual({
        problem: null,
        questions: [],
      })
      expect(second.records.map(({ outcome }) => outcome)).not.toContain('NEEDS YOU')
      expect(second.records.map(({ order }) => order)).toEqual([1, 2, 3, 4])
    } finally {
      await bench.close()
    }
  },
  120_000,
)
