import type { Browser } from 'playwright'
import { afterAll, beforeAll, expect, it } from 'vitest'
import type { HumanQuestion } from '../../src/orchestrator/human.js'
import { find } from '../../src/orchestrator/finder.js'
import { planStep } from '../unit/make.js'
import { launch, open } from './open.js'

let browser: Browser
beforeAll(async () => {
  browser = await launch()
})
afterAll(() => browser.close())

const LIST = `<button>New</button><table><thead><tr><th>City</th><th>State</th></tr></thead><tbody>
  <tr role="row"><td role="gridcell">Springfield</td><td role="gridcell">New</td></tr>
  <tr role="row"><td role="gridcell">Riverton</td><td role="gridcell">Old</td></tr>
  <tr role="row"><td role="gridcell">Lakeside</td><td role="gridcell">Old</td></tr></tbody></table>`

async function search(label: string) {
  const app = await open(browser, `data:text/html,<!doctype html>${encodeURIComponent(LIST)}`)
  const questions: HumanQuestion[] = []
  const found = await find(planStep({ label, source: `Select ${label}` }), {
    app,
    assistant: null,
    ask: async question => {
      questions.push(question)
      return 'skip'
    },
    timeout: 1_000,
  })
  const target = found && 'target' in found ? found.target : null
  const text = target && (await (await app.frames.handle(target.frame, target.info.id))!.textContent())
  return { text, kind: target?.info.kind, questions }
}

it('takes the record of that name when no control has it', async () => {
  expect(await search('Riverton')).toEqual({ text: 'RivertonOld', kind: 'row', questions: [] })
})

it('prefers a control, and asks when several records say the same', async () => {
  expect(await search('New')).toMatchObject({ text: 'New', kind: 'button' })
  const { text, questions } = await search('Old')
  expect(text).toBeNull()
  expect(questions).toMatchObject([{ detail: '2 controls fit equally well.' }])
})
