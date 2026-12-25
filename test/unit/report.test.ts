import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { Ledger, type StepRecord } from '../../src/core/ledger.js'
import { freshRecord } from '../../src/orchestrator/records.js'
import { renderHtml } from '../../src/report/page.js'
import { buildReport, headline } from '../../src/report/report.js'
import { planStep } from './make.js'

const reportOf = (records: StepRecord[], label = 'Save') => {
  const plan = {
    workflowName: 'W',
    questions: [],
    steps: records.map(({ stepId }, index) =>
      planStep({ id: stepId, label, name: `Step number ${index + 1}` }),
    ),
  }
  const ledger = Ledger.create(mkdtempSync(join(tmpdir(), 'report-')), plan, 'text')
  ledger.write({ type: 'live', event: { type: 'timing', stepId: 's1', phase: 'capture', milliseconds: 400 } })
  ledger.write({ type: 'live', event: { type: 'timing', stepId: 's2', phase: 'capture', milliseconds: 900 } })
  return buildReport(plan, ledger, {
    status: 'finished',
    problem: null,
    advice: null,
    workflowId: null,
    records,
    studioVersion: '5.0.1',
    metrics: {
      wallSeconds: 1,
      activeSeconds: 1,
      waitedSeconds: 0,
      retries: 0,
      questions: 0,
      blockedPublishes: 0,
    },
  } as unknown as Parameters<typeof buildReport>[2])
}
const done = (id: string, changes: Partial<StepRecord> = {}): StepRecord => ({
  ...freshRecord(id),
  order: 1,
  state: 'previewed',
  performed: true,
  outcome: 'PASSED',
  ...changes,
})

it('says what was not tried even when every step is ready', () => {
  expect(headline(reportOf([done('s1')]))).toBe('All 1 steps are ready for your review.')
  expect(headline(reportOf([done('s1'), done('s2', { performed: false })]))).toBe(
    'All 2 steps are ready for your review. "Save" is never pressed, so what happens after it is not tested.',
  )
})

it('names the first step that needs a person, and why', () => {
  const open = done('s2', {
    outcome: 'NEEDS YOU',
    checks: [{ name: 'only-one', status: 'fail', detail: 'It also finds another control.' }],
  })
  expect(headline(reportOf([done('s1'), open, { ...open, stepId: 's3' }]))).toBe(
    '1 of 3 steps are ready. Step 2, "Step number 2", needs you: It also finds another control. So does one more.',
  )
})

it('shows at once what a step that passed is not sure about', () => {
  const unsure = done('s1', {
    checks: [{ name: 'lasting', status: 'caution', detail: 'It goes by a place.' }],
  })
  expect(renderHtml(reportOf([unsure]))).toContain('<details open>')
  expect(renderHtml(reportOf([done('s1')]))).not.toContain('<details open>')
})

it('shows text from the application as text', () => {
  const html = renderHtml(reportOf([done('s1', { performed: false })], '<img src=x onerror=alert(1)>'))
  expect(html).not.toContain('<img')
  expect(html).toContain("default-src 'none'")
})

it('tells how long the work took, and with which Studio', () => {
  const report = reportOf([done('s1')])
  expect(report.phases).toEqual([{ phase: 'capture', times: 2, median: 900, longest: 900 }])
  expect(renderHtml(report)).toContain('Studio 5.0.1')
})

it('can be passed on: it holds no sample value', () => {
  const ledger = Ledger.create(
    mkdtempSync(join(tmpdir(), 'report-')),
    {
      workflowName: 'Create Example Bikes',
      questions: [],
      steps: [planStep({ action: 'type', sampleData: 'Example Bikes', name: 'Enter Example Bikes' })],
    },
    'text',
  )
  const record = done('s1', { note: 'It has no choice named "Example Bikes".' })
  const result = {
    status: 'failed',
    problem: 'No "Example Bikes" here.',
    advice: null,
    records: [record],
    studioVersion: '5.0.1',
    metrics: {},
  }
  const report = buildReport(ledger.plan, ledger, result as unknown as Parameters<typeof buildReport>[2])
  expect(JSON.stringify(report) + renderHtml(report) + headline(report)).not.toContain('Example Bikes')
  expect(report.steps[0]!.name).toBe('Enter [sample]')
})
