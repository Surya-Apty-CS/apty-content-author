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
    const request = panel.request()
    await page.goto(panel.url)
    await page.getByLabel('Procedure').fill('1. Click New\n2. Enter the name')
    await page.getByRole('button', { name: 'Make the plan' }).click()
    const { text } = await request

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

it('shows a run live, and can be worked with the keyboard alone', async () => {
  const panel = await startPanel({ drawsPointer: true })
  const context = await browser.newContext({
    viewport: { width: 1500, height: 900 },
    colorScheme: process.env.DARK ? 'dark' : 'light',
  })
  const page = await context.newPage()
  const errors: string[] = []
  page.on('pageerror', error => errors.push(error.message))
  page.on('console', message => message.type() === 'error' && errors.push(message.text()))
  try {
    const steps = [
      planStep({
        id: 's1',
        label: 'Common',
        name: 'Open Common',
        origin: 'screen',
        reason: '"Master Data" is inside it.',
      }),
      planStep({ id: 's2', label: 'Master Data', name: 'Open Master Data' }),
      planStep({ id: 's3', label: 'Name', name: 'Enter the name', action: 'type', sampleData: 'Example' }),
    ]
    panel.resume({ workflowName: 'Create a partner', questions: [], steps }, 'Open Master Data')
    panel.converse(async text => ({ understood: true, text: `Step 3 gets the name "${text}".` }), true)
    await page.goto(panel.url)
    await expect.poll(() => page.locator('#mode').textContent()).toBe('I am working')

    const { listener } = panel
    listener.phase('Step 2 of 3: Open Master Data')
    listener.step({
      ...freshRecord('s1'),
      order: 1,
      state: 'saved',
      checks: [{ name: 'identity', status: 'pass', detail: 'Its selector finds this element only.' }],
    })
    const screen = await context.newPage()
    await screen.setContent(
      '<body style="font:16px sans-serif;background:#eef2f6"><h1>Partners</h1><button>Common</button> <button>Master Data</button> <input placeholder="Name">',
    )
    panel.picture(await screen.screenshot({ type: 'jpeg' }))
    await screen.close()
    listener.live?.({
      type: 'doing',
      stepId: 's2',
      text: 'Opening "Common"',
      why: '"Master Data" is inside it.',
    })
    listener.live?.({
      type: 'target',
      stepId: 's2',
      label: 'Master Data',
      place: 'menu',
      box: { x: 0.06, y: 0.08, width: 0.07, height: 0.03 },
    })
    listener.live?.({ type: 'pointer', x: 0.1, y: 0.1 })
    await page.locator('.pointer').waitFor()
    await page.locator('.frame').waitFor()
    await expect
      .poll(() => page.locator('#shot').evaluate(shot => (shot as HTMLImageElement).naturalWidth))
      .toBeGreaterThan(0)
    await page.getByText('"Master Data" is inside it.').first().waitFor()
    expect(await page.locator('[aria-current="step"]').textContent()).toContain('Open Master Data')

    // Text that is being typed survives everything that happens meanwhile, a question included.
    const said = page.getByLabel('Tell me what to change')
    await said.fill('Partner')
    const box = { x: 0.3, y: 0.3, width: 0.1, height: 0.05 }
    const answer = panel.ask(
      {
        stepId: 's3',
        title: 'Where is "Name"?',
        detail: '2 controls fit equally well.',
        options: [
          { id: 'pick:0', label: 'text "Name" in General', box },
          { id: 'pick:1', label: 'text "Name" in Address', box: { ...box, y: 0.5 } },
          { id: 'stop', label: 'Stop the run' },
        ],
      },
      panel.signal,
    )
    await page.getByRole('alertdialog').waitFor()
    expect(await page.locator('.frame').count()).toBe(2)
    expect(await page.locator('#mode').textContent()).toBe('I need an answer')
    listener.live?.({ type: 'repair', stepId: 's1', text: 'Its selector was replaced by one that lasts.' })
    await page.keyboard.type(' name')
    if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/live.png` })
    await page.keyboard.press('Enter')
    await page.getByText('Step 3 gets the name "Partner name".').waitFor()
    await page.getByRole('button', { name: 'text "Name" in Address' }).focus()
    await page.keyboard.press('Enter')
    expect(await answer).toBe('pick:1')
    await expect.poll(() => page.getByRole('alertdialog').count()).toBe(0)

    await page.keyboard.press('F8')
    await expect.poll(() => panel.control.mode).toBe('paused')
    await page.getByRole('button', { name: 'Continue' }).waitFor()
    await page.keyboard.press('F8')
    await expect.poll(() => panel.control.mode).toBe('running')
    panel.control.takeOver()
    await expect.poll(() => page.locator('#mode').textContent()).toBe('You are in control')
    await page.getByLabel('Speed').selectOption('fast')
    await expect.poll(() => panel.speed()).toBe('fast')
    await page.keyboard.press('F9')
    await expect.poll(() => panel.signal.aborted).toBe(true)
    expect(errors).toEqual([])
  } finally {
    await context.close()
    await panel.close()
  }
})

it('shows where an outline comes from, and takes a proposed value only when a person says so', async () => {
  const panel = await startPanel()
  const page = await browser.newPage({ viewport: { width: 1100, height: 900 } })
  try {
    const request = panel.request()
    await page.goto(panel.url)
    await page.getByLabel('What should the workflow show?').fill('show how to enter a name')
    await page.keyboard.press('Enter')
    const { basis, text } = await request
    const approved = panel.approve(
      {
        workflowName: 'Enter a name',
        basis,
        questions: [],
        steps: [
          planStep({
            id: 's1',
            action: 'type',
            label: 'Name',
            origin: 'wish',
            source: text,
            reason: 'A partner needs one.',
            proposedData: 'Example GmbH',
          }),
        ],
      },
      text,
    )
    await page.getByRole('heading', { name: 'Is this what you want?' }).waitFor()
    await page.getByText('For your wish: A partner needs one.').waitFor()
    await page.getByRole('button', { name: 'Approve and start' }).click()
    await expect.poll(() => page.locator('p.bad').count()).toBeGreaterThan(0)
    if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/outline.png` })
    await page.getByRole('button', { name: 'Use it' }).click()
    await page.getByRole('button', { name: 'Approve and start' }).click()
    expect((await approved).steps[0]!.sampleData).toBe('Example GmbH')
  } finally {
    await page.close()
    await panel.close()
  }
})
