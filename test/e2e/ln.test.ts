import { afterAll, beforeAll, expect, it } from 'vitest'
import { readStoredWorkflow } from '../../src/studio/stored.js'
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

it('builds a whole LN workflow, repairs poor selectors, previews it, and never saves or publishes', async () => {
  const result = await bench.run({
    workflowName: 'Create a business partner',
    questions: [],
    steps: [
      step({ id: 's1', label: 'Common' }),
      step({ id: 's2', label: 'Master Data', menuPath: ['Common'] }),
      step({ id: 's3', label: 'Business Partners', menuPath: ['Common', 'Master Data'] }),
      step({ id: 's4', label: 'New' }),
      step({ id: 's5', label: 'Name', action: 'type', sampleData: 'Example Bikes' }),
      step({ id: 's6', label: 'Search Key', action: 'type', sampleData: 'EXAMPLE', optional: true }),
      step({ id: 's7', label: 'Save', final: true }),
    ],
  })

  expect({ problem: result.problem, questions: bench.questions }).toEqual({ problem: null, questions: [] })
  expect(result.status).toBe('finished')
  expect(result.records.map(({ outcome }) => outcome)).not.toContain('NEEDS YOU')

  const [draft] = [...apps.drafts.values()]
  const stored = readStoredWorkflow(draft)!
  expect(stored.steps.map(({ selection }) => selection?.selector)).toEqual([
    '[id="node-mtccom00000000"]',
    '[id="node-mtccom00000003"]',
    '[id="node-mtccom40000001"]',
    '[id*="-std-edit.new"]',
    'input[id*="-tccom100.nama"]:not([id*="-grid-"])',
    'input[id*="-tccom100.seak"]:not([id*="-grid-"])',
    '[id*="-std-file.save"]',
  ])
  expect(stored.steps.map(({ triggers }) => triggers)).toEqual([
    ['CLICK_ELEMENT'],
    ['CLICK_ELEMENT'],
    ['CLICK_ELEMENT'],
    ['CLICK_ELEMENT'],
    ['CLICK_NEXT'],
    ['CLICK_NEXT'],
    ['CLICK_ELEMENT'],
  ])
  expect(stored.steps[5]!.optional).toBe(true)
  expect(stored.steps[4]!.selection!.screenToken).toBe('tccom4100s000')

  const save = result.records.at(-1)!
  expect(save.performed).toBe(false)
  expect(save.checks.find(({ name }) => name === 'trigger')?.status).toBe('not-tested')
  const saves = await Promise.all(
    bench.session.context
      .pages()
      .flatMap(page => page.frames())
      .filter(frame => frame.url().includes('/ln?'))
      .map(frame => frame.evaluate(() => (window as unknown as { saved: number }).saved)),
  )
  expect(saves.every(count => count === 0)).toBe(true)
  expect(JSON.stringify(result.ledger.entries())).not.toContain('Example Bikes')
}, 180_000)

it('hides the balloon that Studio draws over the next control, inside of a frame, too', async () => {
  const covered = await openBench(apps, '/portal')
  try {
    const result = await covered.run({
      workflowName: 'Under the balloon',
      questions: [],
      steps: [
        step({ id: 's1', label: 'Common' }),
        step({ id: 's2', label: 'Master Data', menuPath: ['Common'] }),
      ],
    })
    expect({ problem: result.problem, questions: covered.questions }).toEqual({
      problem: null,
      questions: [],
    })
  } finally {
    await covered.close()
  }
}, 120_000)
