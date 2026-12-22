import { chromium, type Browser } from 'playwright'
import { afterAll, beforeAll, expect, it } from 'vitest'
import { startPanel } from '../../src/panel/server.js'
import { freshRecord } from '../../src/orchestrator/state.js'
import { planStep } from '../unit/make.js'

let browser: Browser
beforeAll(async () => {
  browser = await chromium.launch()
})
afterAll(() => browser.close())

it('takes a person from the procedure to the report', async () => {
  const panel = await startPanel()
  const page = await browser.newPage({ viewport: { width: 1100, height: 900 } })
  const errors: string[] = []
  page.on('pageerror', error => errors.push(error.message))
  page.on('console', message => message.type() === 'error' && errors.push(message.text()))
  try {
    const procedure = panel.procedure()
    await page.goto(panel.url)
    await page.getByLabel('Procedure').fill('1. Click New\n2. Enter the name')
    await page.getByRole('button', { name: 'Make the plan' }).click()
    const text = await procedure

    const steps = [
      planStep(),
      planStep({
        id: 's2',
        source: 'Enter the name',
        action: 'type',
        label: 'Name',
        name: 'Enter the name',
        text: 'Type the <b>name</b>.',
      }),
    ]
    const approved = panel.approve(
      { workflowName: 'Create a partner', questions: ['Which name?'], steps },
      text,
    )
    const second = page.getByRole('region', { name: 'Step 2' })
    await second.getByLabel('Sample value').fill('Example')
    await second.getByLabel('What the user reads').fill('Type the name.')
    await page.getByRole('button', { name: 'Approve and start' }).click()
    await expect.poll(() => page.getByText('Which name?').count()).toBe(1)
    await page.getByRole('button', { name: 'Settled' }).click()
    if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/plan.png` })
    await page.getByRole('button', { name: 'Approve and start' }).click()
    expect((await approved).steps[1]!.sampleData).toBe('Example')

    panel.listener.phase('Step 2 of 2: Enter the name')
    panel.listener.step({
      ...freshRecord('s1'),
      order: 1,
      state: 'saved',
      repairs: ['Its selector was replaced by one that lasts.'],
    })
    const answer = panel.ask(
      {
        stepId: 's2',
        title: 'Where is "Name"?',
        detail: '2 controls fit equally well.',
        options: [
          { id: 'pick:0', label: 'text "Name" in General' },
          { id: 'pick:1', label: 'text "Name" in Address' },
          { id: 'stop', label: 'Stop the run' },
        ],
      },
      panel.signal,
    )
    await page.getByRole('alertdialog').waitFor()
    if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/question.png` })
    await page.getByRole('button', { name: 'text "Name" in Address' }).click()
    expect(await answer).toBe('pick:1')

    panel.finish(
      'All 2 steps are ready for your review.',
      '<!doctype html><title>Report</title><h1>Done</h1>',
    )
    await page.getByRole('link', { name: 'Open the full report' }).click()
    await expect.poll(() => page.title()).toBe('Report')
    expect(errors).toEqual([])
  } finally {
    await page.close()
    await panel.close()
  }
})
