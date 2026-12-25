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

const rowsWith = (field: string) =>
  ['Riverton', 'Lakeside']
    .map(name => `<tr style="cursor: pointer"><td>${name}</td><td>${field}</td></tr>`)
    .join('')
const TICK = '<input type="checkbox">'
it.each([
  ['a tick box', `<table><tr><th>City</th><th>Active</th></tr>${rowsWith(TICK)}</table>`],
  [
    'a tick box in a column without a name',
    `<table><thead><tr><th>City</th><th></th></tr></thead>${rowsWith(TICK)}</table>`,
  ],
  [
    'a list',
    `<table><tr><th>City</th><th>State</th></tr>${rowsWith('<select><option>Open</select>')}</table>`,
  ],
  [
    'a lookup button',
    `<table><tr><th>City</th><th>Site</th></tr>${rowsWith('<input><button class="icon-lookup"></button>')}</table>`,
  ],
])('takes the record, and not %s beside its name', async (_, list) => {
  const { text, questions } = await search('Riverton', {}, list)
  expect(questions).toEqual([])
  expect(text).toMatch(/^Riverton/)
})

it('takes the tick box or lookup button beside a name when the plan says so', async () => {
  const form = `<table><tr><th>Active</th><td>${TICK}</td></tr>
    <tr><th>Site</th><td><input><button class="icon-lookup"></button></td></tr></table>`
  expect(await search('Active', { kind: 'checkbox' }, form)).toMatchObject({
    kind: 'checkbox',
    questions: [],
  })
  expect(await search('Site', { kind: 'button' }, form)).toMatchObject({ kind: 'button', questions: [] })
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

/** A link as Bootstrap draws it: the border is there, and nobody sees it. */
const BUTTON = 'display: inline-block; border: 1px solid transparent; border-radius: 6px'
const TAG = 'display: inline-block; border: 1px solid; border-radius: 4px; padding: 0 4px; margin: 0 2px'

it.concurrent.each([
  ['stands below one that only begins like it', { 1: 'Springfield North', 61: 'Springfield' }, 'Springfield'],
  [
    'is marked in what a search found',
    { 1: '<mark>Springfield</mark> North', 9: 'Springfield' },
    'Springfield',
  ],
  ...[
    '<div style="display: flex"><mark>Springfield</mark>&nbsp;North</div>',
    '<div style="display: flex; gap: 6px"><span>Springfield</span><span>North</span></div>',
    '<span style="display: inline-flex"><b>Springfield</b> North</span>',
    '<b style="float: left">Springfield</b>&nbsp;North',
    '<div style="width: 90px"><b>Springfield</b> Northern</div>',
    '<div style="display: flex; flex-wrap: wrap; width: 90px"><b>Springfield</b><span>Northern</span></div>',
    '<a>Springfield</a> &amp; <a>North</a>',
    '<b>Springfield</b> &mdash; <span>North</span>',
    '<a>Springfield</a><span style="padding: 0 8px">/</span><a>North</a>',
    '<b>Springfield</b> <svg width="12" height="12"><path d="M0 0h12v12z"/></svg> <b>North</b>',
    `<a style="${BUTTON}">Springfield</a> <a style="${BUTTON}">North</a>`,
    `<span style="${TAG}">Springfield</span><span style="${TAG}">Riverton</span>`,
    '<div style="width: 300px"><a>Springfield</a> <svg style="float: right" width="12" height="12"><path d="M0 0h12v12z"/></svg><a>North</a></div>',
    '<div style="width: 100px"><a><span style="display: inline-block; padding-left: 20px">Springfield</span> Northern</a></div>',
    'Springfield North<div style="display: none"><div>City</div><div>Springfield</div></div>',
    'Springfield North<div style="position: absolute; width: 1px; height: 1px; overflow: hidden"><p>Springfield</p></div>',
  ].map((longer): [string, Record<number, string>, string] => [
    `stands below ${longer}`,
    { 1: longer, 9: 'Springfield' },
    'Springfield',
  ]),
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
      detail: 'No record was found that says exactly this. One says this and more.',
      options: [{ id: 'pick:0' }, { id: 'retry' }, { id: 'skip' }, { id: 'stop' }],
    },
  ])
})

it.concurrent('goes by the value, also when the step is named like the column', async () => {
  const found = await search('City', { kind: 'cell', sampleData: 'City 80' }, longList(citiesBut({})))
  expect(found).toMatchObject({ text: 'City 80', questions: [] })
})

/** Rows that stay where they are in the page and only get another text and place. */
const reusingList = (count: number) => `
  <div id="list" role="grid" style="height: 250px; overflow-y: auto">
    <div role="row"><div role="columnheader">City</div></div>
    <div id="all" style="position: relative; height: ${count * 25}px"></div></div><script>
    all.innerHTML = '<div role="row" style="position: absolute"><div role="gridcell" style="cursor: pointer">-</div></div>'.repeat(11)
    const draw = () => [...all.children].forEach((row, i) => {
      const at = Math.min(${count - 11}, Math.floor(list.scrollTop / 25)) + i
      row.style.top = at * 25 + 'px'
      row.firstChild.firstChild.data = 'City ' + (at + 1)
    })
    list.onscroll = draw
    draw()</script>`

/** Draws `size` rows at a time, and leaves the rest of its height empty. */
const blockList = (count: number, size: number) => `
  <div id="list" role="grid" style="height: 250px; overflow-y: auto">
    <div role="row"><div role="columnheader">City</div></div>
    <div id="all" style="position: relative; height: ${count * 25}px"></div></div><script>
    let block = -1
    const draw = () => {
      const now = Math.floor(list.scrollTop / 25 / ${size})
      if (now === block) return
      block = now
      all.innerHTML = Array.from({ length: ${size} }, (_, i) => '<div role="row" style="position: absolute; height: 25px; top: '
        + (now * ${size} + i) * 25 + 'px"><div role="gridcell" style="cursor: pointer">City ' + (now * ${size} + i + 1) + '</div></div>').join('')
    }
    list.onscroll = draw
    draw()</script>`

/** Rows that are all there with their number, and get the rest when they come into view. */
const lateList = (count: number) => `
  <div id="list" role="grid" style="height: 300px; overflow-y: auto">
    <div role="row"><div role="columnheader">City</div></div>${Array.from(
      { length: count },
      (_, at) => `<div role="row" style="display: flex; gap: 30px; height: 25px"><div>${at + 1}</div></div>`,
    ).join('')}</div><script>
    const seen = new IntersectionObserver(all => all.forEach(({ isIntersecting, target }) => {
      if (!isIntersecting) return
      seen.unobserve(target)
      target.insertAdjacentHTML('beforeend', '<div role="gridcell" style="cursor: pointer">City ' + target.textContent + '</div>')
    }), { root: list })
    for (const row of [...list.children].slice(1)) seen.observe(row)</script>`

it.concurrent.each([
  ['get their words when they come into view', lateList(200), 'City 120'],
  ['are drawn a moment after it was scrolled', longList(citiesBut({}), 300), 'City 60'],
  ['are many', longList(citiesBut({}, 300)), 'City 250'],
  ['are the same ones with other words in them', reusingList(300), 'City 60'],
  ['are drawn in blocks', blockList(400, 100), 'City 150'],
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
    expect(found.questions).toEqual([])
    expect(found.text).toMatch(new RegExp(`${sampleData}$`))
  },
  40_000,
)

it.concurrent.each([
  [
    'a cell of a grid without roles',
    '<i class="osp-display-none"></i>',
    '<div class="slick-row"><div class="slick-cell" style="cursor: pointer">NAME</div><div class="slick-cell">2</div></div>',
  ],
  [
    'the heading of a tile',
    '<i data-automation-id="fsm-list"></i>',
    '<div class="listview"><ul><li style="cursor: pointer"><p class="listview-heading">NAME</p><p>Second line</p></li></ul></div>',
  ],
  [
    'the name of a tile without lines of its own',
    '<i data-automation-id="fsm-list"></i>',
    '<div class="listview"><ul><li style="cursor: pointer"><b>NAME</b><br>Second line</li></ul></div>',
  ],
  [
    'a link with a remark that nobody sees',
    '',
    '<tr><td style="cursor: pointer"><a>NAME</a><!-- a word --><span hidden>more</span><br>Second line</td></tr>',
  ],
  [
    'a column of a row that is laid out as flexible boxes',
    '',
    '<div role="row" style="display: flex; gap: 20px; cursor: pointer"><span>NAME</span><span>2</span></div>',
  ],
  ...[
    [
      'the first of two lines in a grid of flexible boxes',
      '',
      '<div style="width: 100%">NAME</div><div style="width: 100%">Second line</div>',
    ],
    [
      'a name beside a picture with letters',
      '',
      '<div style="border-radius: 50%; background: #ccc">SP</div><a>NAME</a>',
    ],
    [
      'a name beside a badge',
      '',
      '<a>NAME</a><span style="border-radius: 4px; border: 1px solid">New</span>',
    ],
    [
      'a name beside a button whose border nobody sees',
      '',
      `<a>NAME</a><button style="${BUTTON}; background: none">Edit</button>`,
    ],
    ['a name beside an icon that is made of a word', '', '<i aria-hidden="true">place</i><a>NAME</a>'],
  ].map(([what, mark, parts]): [string, string, string] => [
    what!,
    mark!,
    `<tr><td style="cursor: pointer"><div style="display: flex; flex-wrap: wrap; gap: 0 8px">${parts}</div></td></tr>`,
  ]),
  ['a link above a second line', '', '<tr><td style="cursor: pointer"><a>NAME</a><br>Second line</td></tr>'],
  [
    'a part of a row, one deeper',
    '',
    '<div role="row" style="cursor: pointer"><div><span>NAME</span></div><div><span>2</span></div></div>',
  ],
])('takes %s for the record that says exactly this', async (_, mark, row) => {
  const rows = ['Riverton', 'Springfield', 'Lakeside'].map(name => row.replace('NAME', name)).join('')
  const sampleData = 'Springfield'
  const head = '<div role="row"><div role="columnheader">City</div></div>'
  const list = row.startsWith('<tr')
    ? `<table><tr><th>City</th></tr>${rows}</table>`
    : `<div role="grid">${head}${rows}</div>`
  const found = await search('Name', { kind: 'cell', sampleData }, mark + list)
  expect(found.questions).toEqual([])
  expect(found.text).toContain(sampleData)
})

it.concurrent('asks about a marked word in a tile, and does not take it for the name', async () => {
  const list =
    '<i data-automation-id="fsm-list"></i><div class="listview"><ul><li><mark>Springfield</mark> North</li><li>Riverton</li></ul></div>'
  const { text, questions } = await search('Name', { kind: 'cell', sampleData: 'Springfield' }, list)
  expect(text).toBeNull()
  expect(questions[0]!.detail).toContain('One says this and more.')
})

/** Sections with a heading, whose fields are only made when they come into view. */
const lazyForm = (sections: number, fields: number) => `
  ${Array.from({ length: sections }, (_, at) => `<h2>Section ${at}</h2><div id="s${at}" style="min-height: ${fields * 60}px"></div>`).join('')}<script>
    const draw = () => {
      for (const part of document.querySelectorAll('div[id]')) {
        const { top, bottom } = part.getBoundingClientRect()
        if (part.childElementCount || bottom < 0 || top > innerHeight) continue
        const from = Number(part.id.slice(1)) * ${fields}
        for (let i = 1; i <= ${fields}; i++) part.insertAdjacentHTML('beforeend', '<label style="display: block; height: 60px">Field ' + (from + i) + ' <input></label>')
      }
    }
    onscroll = draw
    draw()</script>`

it.concurrent.each([
  ['in the middle of short sections', lazyForm(10, 8), 'Amount'],
  ['at the end of a long form', lazyForm(12, 25), 'Amount'],
])(
  'finds a field that is only drawn when it comes into view, %s',
  async (where, form, label) => {
    const place = where.includes('middle') ? 47 : 300
    const body = form.replace(
      '60px">Field \' + (from + i)',
      `60px">' + (from + i === ${place} ? 'Amount' : 'Field ' + (from + i))`,
    )
    const app = await open(browser, `data:text/html,<!doctype html>${encodeURIComponent(body)}`)
    const items = await app.inventoryWith(label, { timeout: 500 })
    expect(items.map(({ info }) => info.label)).toContain(label)
  },
  60_000,
)

it.concurrent(
  'does not read a long log or note page by page',
  async () => {
    const lines = Array.from({ length: 2_000 }, (_, line) => `line ${line}`).join('\n')
    const log = `<pre style="height: 200px; overflow: auto">${lines}</pre><textarea rows="5">${lines}</textarea>`
    const started = Date.now()
    const { questions } = await search('Name', { kind: 'cell', sampleData: 'Dover' }, log + LIST)
    expect(questions[0]!.detail).not.toContain('scroll')
    expect(Date.now() - started).toBeLessThan(15_000)
  },
  60_000,
)

it.concurrent('opens the way that the plan names, whatever it is marked as', async () => {
  const body = `<button aria-haspopup="listbox" aria-expanded="false">More</button>`
  const app = await open(browser, `data:text/html,<!doctype html>${encodeURIComponent(body)}`)
  const way = await find(planStep({ label: 'Export', source: 'Export', menuPath: ['More'] }), {
    app,
    assistant: null,
    ask: async () => 'skip',
    harmless: async targets => targets,
    timeout: 500,
  })
  expect(way).toMatchObject({ open: { info: { label: 'More' } } })
})

it.concurrent(
  'does not go through a long list for a control, and says when a record can stand further down',
  async () => {
    // A button that counts the seconds is no new control each time.
    const count = `let left = 600; setInterval(() => { refresh.textContent = 'Refresh in ' + --left + ' s' }, 1_000)`
    const cities = citiesBut({ 2: 'Springfield North', 2_500: 'Springfield' }, 3_000)
    const list = '<button id="refresh">Refresh</button>' + longList(cities, 0, count)
    const started = Date.now()
    expect((await search('Approve', {}, list)).questions).toHaveLength(1)
    expect(Date.now() - started).toBeLessThan(20_000)
    const { questions } = await search('Name', { kind: 'cell', sampleData: 'Springfield' }, list)
    expect(questions[0]!.detail).toBe(
      'No record was found that says exactly this. One says this and more. There is more to scroll through than was looked at.',
    )
  },
  90_000,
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

/** Rows that all stay on the page. `more` rows come each time the end is near, until there are `most`. */
const growingList = (rows: number, more: number, most: number) => `
  <p id="clock">0</p><table><thead><tr><th>City</th></tr></thead></table>
  <div id="list" role="grid" style="height: 200px; overflow-y: auto"></div><script>
    let count = 0, steps = 0, isBusy = false
    const add = size => {
      for (let i = 0; i < size; i++) list.insertAdjacentHTML('beforeend', '<div role="row" style="height: 25px"><div role="gridcell" style="cursor: pointer">City ' + ++count + '</div></div>')
      isBusy = false
    }
    add(${rows})
    setInterval(() => { clock.textContent = Date.now() }, 1_000)
    list.onscroll = () => {
      steps++
      if (isBusy || count >= ${most} || list.scrollTop + 300 < list.scrollHeight) return
      isBusy = true
      setTimeout(add, 100, ${more})
    }</script>`

/** Rows that are all there, each with a time that goes on. */
const runningList = `
  <div id="list" role="grid" style="height: 200px; overflow-y: auto">${'<div role="row" style="height: 25px"><div role="gridcell">City</div><div class="left">600 s</div></div>'.repeat(1_000)}</div><script>
    let steps = 0, left = 600
    list.onscroll = () => { steps++ }
    setInterval(() => { left--; document.querySelectorAll('.left').forEach(cell => { cell.firstChild.data = left + ' s' }) }, 300)</script>`

/** Rows that show one more word while the pointer is on them. */
const pointedList = `
  <style>.act { display: none } [role="row"]:hover .act { display: inline }</style>
  <div id="list" role="grid" style="height: 200px; overflow-y: auto">${'<div role="row" style="height: 25px"><span role="gridcell">City</span> <a class="act" href="#">Edit</a></div>'.repeat(1_000)}</div><script>
    let steps = 0
    list.onscroll = () => { steps++ }</script>`

it.concurrent.each([
  ['with a word more under the pointer', pointedList, 'Dover', 12],
  ['with a time in each row', runningList, 'Dover', 12],
  ['with a clock beside it', growingList(1_000, 0, 1_000), 'Dover', 12],
  ['that fetches more rows at its end', growingList(100, 100, 5_000), 'City 850', 20],
])(
  'goes through a list %s in few steps',
  async (_, list, name, most) => {
    const app = await open(browser, `data:text/html,<!doctype html>${encodeURIComponent(list)}`)
    await app.page.mouse.move(60, 100)
    let isCut = false
    const found = await app.inventoryWith('', {
      isEnough: async items => (await app.recordsWith(items, name, true)).length > 0,
      onCut: () => {
        isCut = true
      },
    })
    expect((await app.recordsWith(found, name, true)).length).toBe(name === 'Dover' ? 0 : 1)
    expect(isCut).toBe(false)
    expect(await app.page.evaluate('steps')).toBeLessThan(most)
  },
  60_000,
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

it('knows a field by the words before it, also when they are not told to the AI', async () => {
  const table = `<table><tr><td>Number</td><td>10</td></tr><tr><td>Remark</td><td><input></td></tr></table>`
  expect(await search('Remark', { action: 'type' }, table)).toMatchObject({ kind: 'text', questions: [] })
})

it.each([
  ['in heading cells', '<tr><th>City</th><td><input></td></tr><tr><th>Remark</th><td><input></td></tr>'],
  ['below a title', '<tr><th colspan="2">Address</th></tr><tr><td>Remark:</td><td><input></td></tr>'],
])('knows a field by the words before it %s', async (_, rows) => {
  const found = await search('Remark', { action: 'type' }, `<table>${rows}</table>`)
  expect(found).toMatchObject({ kind: 'text', questions: [] })
})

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
    <div role="listbox"><div role="option">Wheels Ltd</div><div role="option">Bikes Ltd</div></div></section>
    <section><header><h2>Orders</h2><button aria-haspopup="listbox">Jane Example</button></header><button>Address one</button></section>
    <fieldset><legend>Bills <span role="combobox">Jane Example</span></legend><button>Address two</button></fieldset>
    <section aria-labelledby="t"><p id="t">Goods <span role="combobox">Jane Example</span></p><button>Address three</button></section>
    <table><tr><th>Owner <button aria-haspopup="listbox">Jane Example</button></th></tr>
      <tr><td><input><button title="Address search" class="icon-lookup"></button></td></tr></table>
    <table><tr><th>Customer</th><th><button aria-haspopup="listbox">Status</button></th><th></th></tr>
      <tr><td>Jane Example</td><td><input></td><td><input></td></tr></table>
    <table><tr><th>Customer</th></tr><tr><td><b>Jane Example</b> <input></td></tr></table>
    <table><tr><th>No</th><th>Customer</th></tr>
      <tr><td>1</td><td><b>Jane Example</b><input><button class="icon-lookup"></button></td></tr></table>
    <table><tr><td>Customer</td><td>Remark</td></tr><tr><td>Jane Example</td><td><input></td></tr></table>
    <table><tr><td><input type="checkbox"></td><td>Customer</td><td>Remark</td></tr>
      <tr><td><input type="checkbox"></td><td>Jane Example</td><td><input></td></tr></table>
    <table><tr><td>Customer <input></td><td>Kind <select><option>All</option></select></td></tr>
      <tr><td>Jane Example</td><td><input></td></tr></table>
    <table><tr><td> <b>  Customer</b></td><td><button aria-haspopup="listbox">Status</button></td></tr>
      <tr><td>Jane Example</td><td><input></td></tr></table>
    ${['grid', 'table'].map(role => `<div role="${role}"><div role="row"><div role="cell">Jane Example</div><div role="cell"><input></div></div></div>`).join('')}
    <table><tr><td>Number</td><td>10</td></tr><tr><td>Address five:</td><td><input></td></tr></table>
    <table><tr><td>Address six</td><td><input></td><td>Address seven</td><td><select></select></td></tr>
      <tr><td>Address eight</td><td><input></td></tr></table>
    <div onclick="1">Address four <span role="combobox">Jane Example</span></div>`
  await search('Address', { action: 'type' }, body, 1_000, assistant)
  await search('Address', {}, body, 1_000, assistant)
  expect(told.map(({ label }) => label)).toEqual(
    expect.arrayContaining(['card', 'list', 'five', 'six', 'seven', 'eight'].map(name => `Address ${name}`)),
  )
  const words = told.map(({ label, sectionForAi, beside }) => [label, sectionForAi, beside]).join()
  expect(words).not.toMatch(/Example|Ltd/)
  for (const kept of ['Orders', 'Bills', 'Goods']) expect(words).toContain(kept)
})
