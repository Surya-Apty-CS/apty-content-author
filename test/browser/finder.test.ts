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

/** A list of `names` that only draws the rows in view, `later` milliseconds after it was scrolled. */
const longList = (names: string[], later = 0, more = '') => `
  <div id="list" role="grid" style="height: 200px; overflow-y: auto">
    <div role="row"><div role="columnheader">City</div></div>
    <div style="position: relative" id="all"></div></div><script>
    const names = ${JSON.stringify(names)}
    const draw = () => {
      all.style.height = names.length * 25 + 'px'
      const from = Math.floor(list.scrollTop / 25)
      all.innerHTML = names.slice(from, from + 9).map((name, i) => '<div role="row" style="position: absolute; top: '
        + (from + i) * 25 + 'px"><div role="gridcell" style="cursor: pointer">' + name + '</div></div>').join('')
    }
    list.onscroll = () => { all.innerHTML = ''; setTimeout(draw, ${later}) }
    draw()
    ${more}</script>`
const citiesBut = (changes: Record<number, string>, count = 100) =>
  Array.from({ length: count }, (_, index) => changes[index + 1] ?? `City ${index + 1}`)

it.concurrent.each([
  ['stands below one that only begins like it', { 1: 'Springfield North', 61: 'Springfield' }, 'Springfield'],
  [
    'is marked in what a search found',
    { 1: '<mark>Springfield</mark> North', 9: 'Springfield' },
    'Springfield',
  ],
])('finds a record that %s', async (_, names, text) => {
  const found = await search('Name', { kind: 'cell', sampleData: 'Springfield' }, longList(citiesBut(names)))
  expect(found).toMatchObject({ text, questions: [] })
})

it.concurrent('asks before it takes a record that says more, wherever it stands', async () => {
  const list = longList(citiesBut({ 60: 'Springfield North' }))
  const { text, questions } = await search('Name', { kind: 'row', sampleData: 'Springfield' }, list)
  expect(text).toBeNull()
  expect(questions).toMatchObject([
    {
      detail: 'No record says exactly this. One says this and more.',
      options: [{ id: 'pick:0' }, { id: 'retry' }, { id: 'skip' }, { id: 'stop' }],
    },
  ])
})

it.concurrent('goes by the value, also when the step is named like the column', async () => {
  const found = await search('City', { kind: 'cell', sampleData: 'City 80' }, longList(citiesBut({})))
  expect(found).toMatchObject({ text: 'City 80', questions: [] })
})

it.concurrent.each([
  ['are drawn a moment after it was scrolled', longList(citiesBut({}), 300), 'City 60'],
  ['are many', longList(citiesBut({}, 300)), 'City 250'],
  [
    'are fetched when its end is reached',
    longList(
      citiesBut({}, 20),
      0,
      `list.addEventListener('scroll', () => {
        if (list.scrollTop + 210 < names.length * 25 || names.length > 90) return
        setTimeout(() => { for (let i = 0; i < 20; i++) names.push('City ' + (names.length + 1)); draw() }, 300)
      })`,
    ),
    'City 50',
  ],
])(
  'finds a row in a list whose rows %s',
  async (_, list, sampleData) => {
    const found = await search('Name', { kind: 'cell', sampleData }, list)
    expect(found).toMatchObject({ text: sampleData, questions: [] })
  },
  40_000,
)

it.concurrent(
  'gives up soon on a long list that has all its rows already',
  async () => {
    const rows = Array.from({ length: 3_000 }, (_, index) => `<div role="row">City ${index}</div>`).join('')
    const list = `<div role="grid" style="height: 200px; overflow-y: auto">${rows}</div>`
    const started = Date.now()
    expect((await search('Approve', {}, list)).questions).toHaveLength(1)
    expect(Date.now() - started).toBeLessThan(15_000)
  },
  40_000,
)

it.concurrent(
  'waits while the application shows that it is loading',
  async () => {
    const slow = `<div id="all"></div><script>
    setTimeout(() => { all.innerHTML = '<div class="spinner" style="width: 20px; height: 20px">.</div>' }, 1_000)
    setTimeout(() => { all.innerHTML = '<button>Approve</button>' }, 8_500)</script>`
    expect(await search('Approve', {}, slow, 20_000)).toMatchObject({ text: 'Approve', questions: [] })
  },
  40_000,
)

it.concurrent(
  'waits longer for an application that was given more time',
  async () => {
    const silent = `<div id="all"></div><script>
    setTimeout(() => { all.innerHTML = '<button>Approve</button>' }, 7_500)</script>`
    expect(await search('Approve', {}, silent, 30_000)).toMatchObject({ text: 'Approve', questions: [] })
  },
  40_000,
)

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
