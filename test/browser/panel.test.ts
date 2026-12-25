import { mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { chromium, type Browser, type Page } from 'playwright'
import { afterAll, beforeAll, expect, it } from 'vitest'
import { openRules } from '../../src/orchestrator/house-rules.js'
import { startPanel } from '../../src/panel/server.js'
import { freshRecord } from '../../src/orchestrator/records.js'
import { planStep } from '../unit/make.js'

const chooseStep = (page: Page, number: number) =>
  page.getByRole('button', { name: new RegExp(`^Step ${number}:`) }).click()

const SHOTS = process.env.SHOTS
const shoot = async (page: Page, name: string) => {
  if (!SHOTS) return
  for (const colorScheme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme })
    await page.screenshot({ path: `${SHOTS}/${name}-${colorScheme}.png`, animations: 'disabled' })
  }
  await page.emulateMedia({ colorScheme: 'light' })
}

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
    await page.getByLabel('The steps, as read').fill('1. Click New\n2. Enter the name')
    await page.getByLabel('Show me the steps before the work begins').check()
    await page.getByRole('button', { name: 'Build the workflow' }).click()
    const { text, check } = await request
    expect(check).toBe(true)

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
    await chooseStep(page, 2)
    const second = page.getByRole('region', { name: 'Step 2' })
    await second.getByLabel('Sample value').fill('Example')
    await second.getByLabel('What the user reads').fill('Type the name.')
    await page.getByRole('button', { name: 'Approve and start' }).click()
    await expect.poll(() => page.getByText('Which name?').count()).toBe(1)
    await page.getByText('1 thing to settle before it can start').waitFor()
    await shoot(page, 'plan')
    await page.getByRole('button', { name: 'Settled' }).click()
    // Nobody has to ask for a check.
    await page.getByText('2 steps, ready to start').waitFor()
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
    await page.getByRole('button', { name: 'text "Name" in Address' }).click()
    expect(await answer).toBe('pick:1')

    panel.listener.step({
      ...freshRecord('s1'),
      order: 1,
      state: 'previewed',
      outcome: 'REPAIRED',
      repairs: ['Its selector was replaced by one that lasts.'],
      checks: [{ name: 'identity', status: 'pass', detail: 'Its selector finds this element only.' }],
    })
    panel.listener.step({ ...freshRecord('s2'), order: 2, state: 'previewed', outcome: 'PASSED' })
    panel.finish(
      {
        headline: 'All 2 steps are ready for your review.',
        problem: null,
        advice: null,
        hasDraft: true,
      },
      '<!doctype html><title>Report</title><h1>Done</h1>',
    )
    await page.getByText('1 repaired').waitFor()
    await shoot(page, 'done')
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
    expect(await page.locator('#steps [aria-current="step"]').textContent()).toContain('Open Master Data')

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
    await shoot(page, 'live')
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
    await page.getByRole('tab', { name: 'From one sentence' }).click()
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
    await page.getByRole('region', { name: 'Step 1' }).locator('.notice.bad').waitFor()
    await shoot(page, 'outline')
    await page.getByRole('button', { name: 'Use it' }).click()
    await page.getByRole('button', { name: 'Approve and start' }).click()
    expect((await approved).steps[0]!.sampleData).toBe('Example GmbH')
  } finally {
    await page.close()
    await panel.close()
  }
})

it('lets a person set how a step looks, and add a message and a branch', async () => {
  const panel = await startPanel()
  const page = await browser.newPage({ viewport: { width: 1100, height: 1000 } })
  page.setDefaultTimeout(5_000)
  const errors: string[] = []
  page.on('pageerror', error => errors.push(error.message))
  // The incomplete plan below is refused on purpose, and the browser notes that as an error.
  page.on('console', message => {
    if (message.type() === 'error' && !message.text().includes('400')) errors.push(message.text())
  })
  try {
    const procedure = 'Click New\nIf the office is new, go straight to the end\nClick Edit\nClick Close'
    const steps = ['New', 'Edit', 'Close'].map((label, index) =>
      planStep({ id: `s${index + 1}`, source: `Click ${label}`, label, name: `Use ${label}` }),
    )
    await page.goto(panel.url)
    const approved = panel.approve({ workflowName: 'Offices', questions: [], steps }, procedure)
    const card = (number: number) => page.getByRole('region', { name: `Step ${number}`, exact: true })

    await card(1).getByLabel('Optional').check()
    // Whoever works with the keyboard stays where they are when the panel is drawn again.
    expect(await page.evaluate(() => document.activeElement?.closest('label')?.textContent)).toBe(
      'Optional step',
    )
    await card(1).getByRole('tab', { name: 'Settings' }).click()
    await card(1).getByLabel('Highlight').selectOption('blink')
    await card(1).getByLabel("Colour, in Studio's order").selectOption('4')
    await card(1).getByLabel('Balloon stands').selectOption('TOP_LEFT')
    await card(1).getByLabel('Distance in pixels').fill('8')
    await card(1).getByLabel('Scroll to the control').uncheck()
    await card(1).getByLabel('Seconds to wait for its control').fill('20')
    await card(1).getByLabel('Can start here by this rule').fill('User is new')
    await card(1).getByRole('button', { name: 'Add a button or link to the balloon' }).click()
    await card(1).getByLabel('Label').fill('Watch')
    await shoot(page, 'settings')

    await page.getByRole('button', { name: 'Approve and start' }).click()
    await page.getByText('A button in the balloon needs a label and the name of what it opens.').waitFor()
    await card(1).getByLabel('Its name in Studio').fill('How to approve')

    await page.getByRole('button', { name: 'Add after step 3' }).click()
    // A branch needs a step after it.
    expect(await page.getByRole('button', { name: 'Branch', exact: true }).count()).toBe(0)
    await page.getByRole('button', { name: 'Message', exact: true }).click()
    await card(4).getByLabel('Step name').fill('All done')
    await card(4).getByLabel('What the user reads').fill('That was it.')
    await card(4).getByRole('button', { name: 'Move up' }).click()
    await page.getByRole('button', { name: /^Add a branch for "If the office is new/ }).click()
    await card(2).getByLabel("While this rule in Studio's library holds").fill('User is new')
    await card(2).getByRole('combobox', { name: 'Step', exact: true }).selectOption({ label: 'Use Close' })
    await shoot(page, 'branch')
    await page.getByRole('button', { name: 'Approve and start' }).click()

    const plan = await approved
    expect(plan.steps.map(({ action }) => action)).toEqual(['click', 'branch', 'click', 'message', 'click'])
    expect(plan.steps[0]).toMatchObject({
      optional: true,
      settings: {
        highlight: 'blink',
        colour: 4,
        side: 'TOP_LEFT',
        distance: 8,
        scroll: false,
        wait: 20,
        entryRule: 'User is new',
        buttons: [{ label: 'Watch', as: 'button', opens: 'video', target: 'How to approve' }],
      },
    })
    expect(plan.steps[1]).toMatchObject({
      origin: 'person',
      text: 'While "User is new" holds, it goes to "Use Close".',
      branch: { rule: 'User is new', to: 'step', stepId: 's3' },
    })
    expect(errors).toEqual([])
  } finally {
    await page.close()
    await panel.close()
  }
})

it('leads from one open point of a long plan to the next, and on a small window as well', async () => {
  const panel = await startPanel()
  const page = await browser.newPage({ viewport: { width: 700, height: 600 } })
  try {
    const steps = Array.from({ length: 12 }, (_, index) =>
      planStep({ id: `s${index + 1}`, label: `Field ${index + 1}`, name: `Step number ${index + 1}` }),
    )
    for (const at of [4, 10]) Object.assign(steps[at]!, { action: 'type' })
    void panel
      .approve({ workflowName: 'Long', questions: ['Which site?'], steps }, 'Click New')
      .catch(() => undefined)
    await page.goto(panel.url)
    const chosen = page.locator('[aria-pressed="true"]')
    // It opens at the first step that is not ready.
    await expect.poll(() => chosen.getAttribute('aria-label')).toContain('Step 5: Step number 5.')
    await page.getByText('3 things to settle before it can start').waitFor()
    const show = page.getByRole('button', { name: 'Show it' })
    await show.click()
    await expect.poll(() => chosen.getAttribute('aria-label')).toContain('Step 11: Step number 11.')
    const top = async (selector: string) => (await page.locator(selector).boundingBox())!.y
    expect(await top('#card-s11')).toBeLessThan(600)
    // After the last step comes what concerns the whole plan, and then the first step again.
    await show.click()
    await expect.poll(() => top('.overall .notice')).toBeGreaterThan(0)
    await show.click()
    await expect.poll(() => chosen.getAttribute('aria-label')).toContain('Step 5: Step number 5.')
    expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBe(0)
  } finally {
    await page.close()
    await panel.close()
  }
})

it('keeps changes to the plan that were not sent yet when the page is loaded again', async () => {
  const panel = await startPanel()
  const page = await browser.newPage()
  try {
    void panel.approve({ workflowName: 'W', questions: [], steps: [planStep()] }, 'Click New').catch(() => 0)
    await page.goto(panel.url)
    const name = page.getByLabel('Workflow name')
    await name.fill('A better name')
    // Something else that happens is no reason to forget it either.
    panel.tell('Something else')
    await page.reload()
    await expect.poll(() => name.inputValue()).toBe('A better name')
    // A plan that is really another one wins.
    void panel
      .approve({ workflowName: 'Other', questions: [], steps: [planStep()] }, 'Click New')
      .catch(() => 0)
    await expect.poll(() => name.inputValue()).toBe('Other')
  } finally {
    await page.close()
    await panel.close()
  }
})

it('reads a document, and keeps the rules before it makes a plan', async () => {
  const panel = await startPanel()
  const page = await browser.newPage({ viewport: { width: 1100, height: 1400 } })
  const folder = mkdtempSync(join(tmpdir(), 'rules-'))
  const rulesFile = join(folder, 'author.rules.txt')
  const everyStep = { kinds: [], actions: [], label: null, position: 'any' as const }
  try {
    const readRules = async (lines: readonly string[]) => ({
      settings: [{ line: lines[0]!, ...everyStep, setting: 'highlight' as const, value: 'blink' }],
      wording: lines.slice(1),
      unused: [],
    })
    panel.offerRules(openRules({ rulesFile, runsDir: folder }, { readRules }))
    const request = panel.request()
    await page.goto(panel.url)
    await page.locator('#file').setInputFiles({
      name: 'steps.csv',
      mimeType: 'text/csv',
      buffer: Buffer.from('Step;Action\n1;Click New\n2;Enter the name'),
    })
    await expect
      .poll(() => page.locator('#procedure').inputValue())
      .toBe('Step | Action\n1 | Click New\n2 | Enter the name')
    expect(await page.locator('#file-name').textContent()).toBe('steps.csv')

    const rules = page.getByLabel('What counts for every step')
    await rules.fill('Every step blinks\nSay please\nPublish it at the end')
    await page.getByRole('button', { name: 'Save the rules' }).click()
    const read = page.locator('#rules-read')
    await expect
      .poll(() => read.locator('.used').allInnerTexts())
      .toEqual([
        'Every step blinks\nEvery step: blinking in colour 1',
        'Say please\nFor the names and texts, when a plan is made',
      ])
    expect(await read.locator('.unused').innerText()).toContain('This tool never publishes.')
    // What was typed since then and what was read from the document both stay.
    expect(await page.locator('#procedure').inputValue()).toContain('Click New')
    await shoot(page, 'start')

    await rules.fill('Every step blinks')
    await page.getByRole('button', { name: 'Build the workflow' }).click()
    const { text, check } = await request
    expect(text).toContain('1 | Click New')
    expect(check).toBe(false)
    expect(readFileSync(rulesFile, 'utf8')).toBe('Every step blinks\n')

    void panel
      .approve(
        { workflowName: 'Rules', questions: [], steps: [planStep()] },
        'Click New\nOverview of all\nMy notes',
      )
      .catch(() => undefined)
    await page.getByText('One line of the text has no step').click()
    await page.getByText('My notes', { exact: true }).waitFor()
    await page.getByText('Your rules', { exact: true }).click()
    await page.getByText('Every step: blinking in colour 1').waitFor()
    await shoot(page, 'rules-plan')
  } finally {
    await page.close()
    await panel.close()
  }
})
