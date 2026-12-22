import { afterAll, beforeAll, expect, it } from 'vitest'
import { startFixtureApps, type FixtureApps } from '../fixtures/apps/server.js'
import { openBench, step, type Bench } from './harness.js'

let apps: FixtureApps
let bench: Bench
beforeAll(async () => {
  apps = await startFixtureApps()
  bench = await openBench(apps, '/portal')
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

  const again = await bench.run(plan)
  expect(again.problem).toContain('already has a workflow named')
  expect(apps.drafts.size).toBe(1)

  const popup = bench.session.context.pages().find(page => page.url().includes('studio-popup'))!
  await popup.locator('[data-qa="studio-popup-content-list-publish-button"]').click()
  await expect.poll(() => bench.session.blockedPublishes()).toBe(1)
  expect(apps.publishes()).toBe(0)
}, 90_000)
