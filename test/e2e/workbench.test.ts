import { afterAll, beforeAll, expect, it } from 'vitest'
import { readStoredWorkflow } from '../../src/studio/stored.js'
import { startFixtureApps, type FixtureApps } from '../fixtures/apps/server.js'
import { openBench, step, type Bench } from './harness.js'

let apps: FixtureApps
let bench: Bench
beforeAll(async () => {
  apps = await startFixtureApps()
  bench = await openBench(apps, '/workbench-portal', undefined, {}, { profile: 'infor-ln' })
})
afterAll(async () => {
  await bench.close()
  await apps.close()
})

it('builds a workflow through a lookup, a tab, a list and a menu of LN, with nobody helping', async () => {
  const result = await bench.run({
    workflowName: 'Split a purchase order line',
    questions: [],
    steps: [
      step({ id: 's1', label: 'Order Intake Workbench' }),
      step({ id: 's2', label: 'Purchase Office', kind: 'button' }),
      step({ id: 's3', label: 'Description', kind: 'cell', sampleData: 'Office South' }),
      step({ id: 's4', label: 'Order Lines', kind: 'tab' }),
      step({ id: 's5', label: 'Item', kind: 'cell', sampleData: 'ITEM-B' }),
      step({ id: 's6', label: 'Actions' }),
      step({ id: 's7', label: 'Split', menuPath: ['Actions'] }),
      step({ id: 's8', label: 'Ordered Quantity', action: 'type', sampleData: '5' }),
    ],
  })

  expect({ problem: result.problem, questions: bench.questions }).toEqual({ problem: null, questions: [] })
  const [draft] = [...apps.drafts.values()]
  const stored = readStoredWorkflow(draft)!
  expect(stored.steps.map(({ selection }) => selection?.selector)).toEqual([
    '#node-mttdpur0001.TreeItem',
    '[id*="-f.purchase.office-n"][id$="-lookup-trigger-button"]',
    '[id^="tcmcs0565m000-grid-"][id$="-scrollable-n1"]',
    'div.Row.selected div[id*="-drilldown-"]',
    '#tdpur4601m200-satellites-bar-page-n3.Tab',
    '[id^="tdpur4101m500-grid-"][id$="-scrollable-n1"]',
    '[id$="button-std:action"]',
    '[id*="-form-split.orderline"]',
    'input[id*="-tdpur401.qoor"]:not([id*="-grid-"])',
  ])
  expect(result.records.map(({ outcome }) => outcome)).not.toContain('NEEDS YOU')
}, 180_000)
