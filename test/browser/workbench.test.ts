import type { Browser } from 'playwright'
import { afterAll, beforeAll, expect, it } from 'vitest'
import type { AppDriver } from '../../src/app/driver.js'
import type { Target } from '../../src/app/screen.js'
import type { PlanStep } from '../../src/core/plan.js'
import { find } from '../../src/orchestrator/finder.js'
import type { HumanQuestion } from '../../src/orchestrator/human.js'
import { startFixtureApps, type FixtureApps } from '../fixtures/apps/server.js'
import { planStep } from '../unit/make.js'
import { launch, named, open } from './open.js'

let browser: Browser
let apps: FixtureApps
beforeAll(async () => {
  browser = await launch()
  apps = await startFixtureApps()
})
afterAll(async () => {
  await browser.close()
  await apps.close()
})

async function session(name: string): Promise<AppDriver> {
  const app = await open(browser, `${apps.outer}/workbench-portal`, [], 'infor-ln')
  await app.perform(await named(app, name, 'menu-item'), 'click', null)
  return app
}

async function look(app: AppDriver, step: Partial<PlanStep>) {
  const questions: HumanQuestion[] = []
  const found = await find(planStep(step), {
    app,
    assistant: null,
    ask: async question => (questions.push(question), 'skip'),
    timeout: 1_000,
    harmless: async targets => targets,
  })
  return { found, questions }
}
const press = async (app: AppDriver, step: Partial<PlanStep>): Promise<Target> => {
  const { found, questions } = await look(app, step)
  expect(questions).toEqual([])
  const target = found && ('target' in found ? found.target : found.open)
  await app.perform(target!, 'click', null)
  return target!
}
const bestSelector = async (app: AppDriver, target: Target) => (await app.proposals(target))[0]!.selector
const valueOf = (app: AppDriver, part: string): Promise<string> =>
  app.page.frames()[1]!.locator(`input[id*="${part}"]`).first().inputValue()

const NAMED: Array<[string, string, string, string]> = [
  [
    'Order Intake Workbench',
    'lookup',
    'Purchase Office',
    'input[id*="-f.purchase.office-n"][id$="-lookup-widget"]',
  ],
  ['Order Intake Workbench', 'tab', 'Order Lines', '[id="tdpur4601m200-satellites-bar-page-n3"]'],
  ['Order Intake Workbench', 'filter', 'Supplier', '[id*="-tdpur400.otbp"][id$="-filter-value"]'],
  ['Easy Entry', 'text', 'Name', 'input[id*="-tccom100.nama"]:not([id*="-grid-"])'],
  ['Easy Entry', 'checkbox', 'Sold-to', 'input[id*="-sold.to-n"][id$="-button-input"]'],
  ['Print Trial Balance', 'lookup', 'Year/Period', 'input[id*="-year-n"][id$="-lookup-widget"]'],
  ['Print Trial Balance', 'radio', 'Reporting', 'input[id*="-period.type-n"][id$="-1-button-input"]'],
]
it.each(NAMED)('in "%s", knows the %s "%s" by the words beside it', async (name, kind, label, selector) => {
  const app = await session(name)
  const target = await named(app, label, kind)
  const proposals = await app.proposals(target)
  expect(proposals[0]).toMatchObject({ selector, positional: false })
  expect(await app.problems(target, selector)).toEqual([])
})

it('finds the lookup button that has no name, by the field it belongs to', async () => {
  const app = await session('Easy Entry')
  const { found, questions } = await look(app, { label: 'Address', action: 'click', kind: 'button' })
  expect(questions).toEqual([])
  expect(found).toMatchObject({
    target: { info: { kind: 'button', beside: 'Address', consequence: 'none' } },
  })
  expect(await bestSelector(app, (found as { target: Target }).target)).toBe(
    '[id*="-tccom130.cadr-n"][id$="-lookup-trigger-button"]',
  )
})

it('does not take the code of a field for a value that was typed', async () => {
  const app = await session('Order Intake Workbench')
  app.setSamples(['Office'])
  const button = await named(app, 'Purchase Office', 'lookup')
  const selector = await bestSelector(app, button)
  expect(selector).toContain('purchase.office')
  expect(await app.problems(button, selector)).toEqual([])
  expect(await app.problems(button, '[title="Office South"]')).toHaveLength(1)
})

it('sees that a menu entry is greyed out until a line is chosen', async () => {
  const app = await session('Order Intake Workbench')
  await press(app, { label: 'Order Lines', kind: 'tab' })
  await press(app, { label: 'Actions' })
  const split = await named(app, 'Split', 'menu-item')
  expect(split.info).toMatchObject({ enabled: false, inNavigation: false })
  await expect(app.perform(split, 'click', null)).rejects.toThrow('greyed out')
  await press(app, { label: 'Item', kind: 'cell', sampleData: 'ITEM-B' })
  await press(app, { label: 'Actions' })
  const again = await named(app, 'Split', 'menu-item')
  expect(again.info.enabled).toBe(true)
  expect(await bestSelector(app, again)).toBe('[id*="-form-split.orderline"]')
}, 40_000)

it('gives a chosen record back to the form when the next step is there', async () => {
  const app = await session('Order Intake Workbench')
  await press(app, { label: 'Purchase Office', kind: 'button' })
  await press(app, { label: 'Department', kind: 'cell', sampleData: 'Office South' })
  const { found } = await look(app, { label: 'Order Lines', kind: 'tab' })
  expect(found).toMatchObject({ words: { name: 'Take over the chosen record' } })
  const { open: arrow } = found as { open: Target }
  expect(await bestSelector(app, arrow)).toBe('div.Row.selected div[id*="-drilldown-"]')
  const selector = await bestSelector(app, arrow)
  expect(await app.problems(arrow, selector)).toEqual([])
  // Any other step that relies on a chosen row would show nothing until somebody chose one.
  expect(await app.problems(arrow, 'div.Row.selected [id*="-tcmcs065.dsca"]')).toHaveLength(1)
  await app.perform(arrow, 'click', null)
  expect(await valueOf(app, 'purchase.office')).toBe('PO2')
}, 40_000)

it('narrows a list with the Enter key, as LN wants it', async () => {
  const app = await session('Order Intake Workbench')
  await press(app, { label: 'Purchase Office', kind: 'button' })
  const { found } = await look(app, { label: 'Description', action: 'type', kind: 'filter' })
  await app.perform((found as { target: Target }).target, 'type', 'Office S')
  const rows = app.page.frames()[1]!.locator('.Dialog .Row')
  expect(await rows.filter({ visible: true }).allInnerTexts()).toEqual([
    expect.stringContaining('Office South'),
  ])
}, 40_000)

it('narrows a list whose filter is drawn again after each key', async () => {
  const app = await session('Order Intake Workbench')
  await press(app, { label: 'Purchase Office', kind: 'button' })
  await app.page.frames()[1]!.evaluate(() =>
    document.addEventListener(
      'input',
      ({ target }) => {
        const old = target as HTMLInputElement
        const next = old.cloneNode() as HTMLInputElement
        next.value = old.value
        next.onkeydown = old.onkeydown
        old.replaceWith(next)
        next.focus()
        next.setSelectionRange(99, 99)
      },
      true,
    ),
  )
  const { found } = await look(app, { label: 'Description', action: 'type', kind: 'filter' })
  await app.perform((found as { target: Target }).target, 'type', 'Office S')
}, 40_000)

it('takes the field of the window in front when the form behind it has one of the same name', async () => {
  const app = await open(
    browser,
    `data:text/html,<!doctype html>${encodeURIComponent(`<div class="WindowBase" style="position:absolute;inset:0">
      <label>City <input id="behind"></label></div><div role="dialog" style="position:absolute;inset:0;background:white">
      <label>City <input id="front"></label></div>`)}`,
  )
  const { found, questions } = await look(app, { label: 'City', action: 'type', sampleData: 'Springfield' })
  expect(questions).toEqual([])
  expect(await bestSelector(app, (found as { target: Target }).target)).toContain('front')
})

it('asks about a record in the window in front that says more than its name', async () => {
  const list = `<table><tr><th>City</th><th>State</th></tr><tr><td>Springfield North</td><td>Open</td></tr></table>`
  const app = await open(
    browser,
    `data:text/html,<!doctype html>${encodeURIComponent(`<div style="position:absolute;inset:0">${list}</div>
      <div role="dialog" style="position:absolute;inset:0;background:white">${list}</div>`)}`,
  )
  const { questions } = await look(app, { label: 'City', kind: 'cell', sampleData: 'Springfield' })
  expect(questions).toHaveLength(1)
})

it('tells the person what the application itself says', async () => {
  const app = await session('Select Invoices for Payment')
  const { questions } = await look(app, { label: 'Payment Method', action: 'type', sampleData: 'X' })
  expect(questions[0]!.detail).toContain(
    'The application says: "The current user is not found in Payment Authorizations."',
  )
})

it('waits for what the server sends after a field was left', async () => {
  const app = await open(browser, `${apps.inner}/follows`)
  await app.perform(await named(app, 'Group'), 'type', 'A')
  const city = await named(app, 'City')
  expect(await app.frames.call(city.frame, 'holds', city.info.id, 'Springfield')).toBe(true)
})

it.each(['generic', 'infor-m3'])(
  'names fields by the words beside them with the profile "%s" as well',
  async id => {
    const app = await open(browser, 'about:blank', [], id)
    await app.page.setContent(`<table>
    <tr><td>Customer number</td><td><input id="customer"></td></tr>
    <tr><td>Delivery terms</td><td><input id="terms"></td></tr>
  </table>`)
    expect(await bestSelector(app, await named(app, 'Customer number', 'text'))).toBe('[id="customer"]')
    expect(await bestSelector(app, await named(app, 'Delivery terms', 'text'))).toBe('[id="terms"]')
  },
)
