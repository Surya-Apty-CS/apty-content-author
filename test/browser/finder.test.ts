import type { Browser } from 'playwright'
import { afterAll, beforeAll, expect, it } from 'vitest'
import type { Assistant } from '../../src/ai/assistant.js'
import type { PlanStep } from '../../src/core/plan.js'
import type { ElementInfo } from '../../src/core/types.js'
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

async function search(
  label: string,
  more: Partial<PlanStep> = {},
  body = LIST,
  timeout = 1_000,
  assistant: Assistant | null = null,
) {
  const app = await open(browser, `data:text/html,<!doctype html>${encodeURIComponent(body)}`)
  const questions: HumanQuestion[] = []
  const found = await find(planStep({ label, source: `Select ${label}`, ...more }), {
    app,
    assistant,
    ask: async question => {
      questions.push(question)
      return 'skip'
    },
    timeout,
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

it('does not take a record that only begins like the control that is missing', async () => {
  const { text, questions } = await search('River', {}, LIST.replace('Riverton', 'River Falls'))
  expect(text).toBeNull()
  expect(questions).toHaveLength(1)
})

it('does not wait for a label no record has, and looks further down a list', async () => {
  const rows = Array.from({ length: 200 }, (_, i) => `City ${i + 1}`)
  // Draws only the rows in view, as large lists do.
  const list = `<button>New</button><div id="list" role="grid" style="height: 200px; overflow-y: auto">
    <div style="height: ${rows.length * 25}px; position: relative" id="all"></div></div><script>
    const draw = () => {
      const from = Math.floor(list.scrollTop / 25)
      all.innerHTML = ${JSON.stringify(rows)}.slice(from, from + 9).map((name, i) => '<div role="row" style="position: absolute; top: '
        + (from + i) * 25 + 'px"><div role="gridcell" style="cursor: pointer">' + name + '</div></div>').join('')
    }
    list.onscroll = draw
    draw()</script>`
  const started = Date.now()
  expect(await search('Cities', { kind: 'cell', sampleData: 'City 3' }, list, 10_000)).toMatchObject({
    text: 'City 3',
  })
  expect(Date.now() - started).toBeLessThan(4_000)
  expect(await search('Cities', { kind: 'cell', sampleData: 'City 120' }, list)).toMatchObject({
    text: 'City 120',
  })
}, 40_000)

it('tells the AI of controls, and not of what they show', async () => {
  const told: ElementInfo[] = []
  const assistant = {
    choose: async (_: unknown, candidates: ElementInfo[]) => {
      told.push(...candidates)
      return { choice: null, reason: '' }
    },
  } as unknown as Assistant
  const body = `<section><h1>Jane Example</h1><h2>Orders</h2>
    <button>Address card</button><button>Address list</button>
    <button aria-haspopup="listbox">Example Bikes</button><button>Next</button><i class="icon-9" tabindex="0" onclick="1"></i>
    <div role="listbox"><div role="option">Wheels Ltd</div><div role="option">Bikes Ltd</div></div></section>`
  await search('Address', {}, body, 1_000, assistant)
  expect(told.map(({ label }) => label)).toEqual(expect.arrayContaining(['Address card', 'Address list']))
  expect(told.map(({ label, sectionForAi, beside }) => [label, sectionForAi, beside]).join()).not.toMatch(
    /Example|Ltd/,
  )
})
