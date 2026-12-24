import { afterAll, beforeAll, expect, it } from 'vitest'
import { readStoredWorkflow } from '../../src/studio/stored.js'
import { startFixtureApps, type FixtureApps } from '../fixtures/apps/server.js'
import { openBench, step, type Bench } from './harness.js'

let apps: FixtureApps
let bench: Bench
beforeAll(async () => {
  apps = await startFixtureApps()
  // Longer than any three tries: Studio takes no other pick in this frame until it has given up on the last one.
  // And its parts in the frames are ready only after the first step was given up in the preview.
  bench = await openBench(apps, '/portal', undefined, { pickHold: 8_000, frameDelay: 6_000 })
})
afterAll(async () => {
  await bench.close()
  await apps.close()
})

const plan = {
  workflowName: 'Open the folder',
  questions: [],
  steps: [
    step({ id: 's1', label: 'Common' }),
    step({ id: 's2', label: 'Master Data', menuPath: ['Common'] }),
  ],
}

it('builds a short workflow, refuses to reuse its name, and blocks publishing', async () => {
  const first = await bench.run(plan)
  expect({ problem: first.problem, questions: bench.questions }).toEqual({ problem: null, questions: [] })
  expect(first.records.map(({ outcome }) => outcome)).toEqual(['REPAIRED', 'REPAIRED'])
  expect(first.records.map(({ retries }) => retries)).toEqual([0, 0])
  // The portal gives its frame another ID on every visit. Nothing else had to be put right after the preview.
  const { steps } = readStoredWorkflow([...apps.drafts.values()][0])!
  expect(steps.map(({ selection }) => selection!.framePath[0])).toEqual(Array(2).fill('[name="ln_app"]'))
  expect(first.records.flatMap(({ repairs }) => repairs).join()).not.toContain('after the preview')

  const again = await bench.run(plan)
  expect(again.problem).toContain('already has a workflow named')
  expect(apps.drafts.size).toBe(1)

  const popup = bench.session.context.pages().find(page => page.url().includes('studio-popup'))!
  await popup.locator('[data-qa="studio-popup-content-list-publish-button"]').click()
  await expect.poll(() => bench.session.blockedPublishes()).toBe(1)
  expect(apps.publishes()).toBe(0)
}, 90_000)
