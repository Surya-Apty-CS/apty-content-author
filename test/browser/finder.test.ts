import type { Browser } from 'playwright'
import { afterAll, beforeAll, expect, it } from 'vitest'
import type { Assistant } from '../../src/ai/assistant.js'
import type { PlanStep } from '../../src/core/plan.js'
import type { ElementInfo } from '../../src/core/types.js'
import type { HumanQuestion } from '../../src/orchestrator/human.js'
import { find, findCorrected, hasOwnName } from '../../src/orchestrator/finder.js'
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

const FORM = `<tr><th>Order</th><td>100001</td></tr><tr><th>Active</th><td>${TICK}</td></tr>`
const TITLE = '<tr><th colspan="2">Address</th></tr>'
it.each([
  ['', `<table>${FORM}</table>`],
  [' with a title', `<table>${TITLE}${FORM}</table>`],
  [' with a title above it', `<table><thead>${TITLE}</thead><tbody>${FORM}</tbody></table>`],
])('offers the tick box of a form%s, and does not take its row for a record', async (_, form) => {
  const { text, questions } = await search('Active', {}, form)
  expect(text).toBeNull()
  expect(questions[0]!.options[0]!.label).toContain('checkbox "Active"')
})

/** As older applications are built: one table for the whole page, with a list in one of its cells. */
const layoutTable = (title: string) => `<table>${title}
  <tr><td colspan="2"><button>New</button> <button>Refresh</button></td></tr>
  <tr><td>Name:</td><td><input></td></tr>
  <tr><td colspan="2"><table><thead><tr><th>City</th><th>State</th></tr></thead>
    ${rowsWith('Open')}</table></td></tr></table>`
it.each([
  ['', layoutTable('')],
  [' with a title', layoutTable(TITLE)],
])('finds a record in a table for the layout%s, and offers a button in it', async (_, page) => {
  const record = { text: 'RivertonOpen', questions: [] }
  expect(await search('Riverton', {}, page)).toMatchObject(record)
  expect(await search('Cities', { kind: 'cell', sampleData: 'Riverton' }, page)).toMatchObject(record)
  const { text, questions } = await search('New', {}, page)
  expect(text).toBeNull()
  expect(questions[0]!.options[0]!.label).toContain('button "New"')
})

const POINTER = 'style="cursor: pointer"'
const CITIES = '<tr><th>City</th><th>Orders</th></tr>'
it.each([
  [
    'its name over all columns',
    `<table>${CITIES}<tr ${POINTER}><td colspan="2">Riverton</td></tr><tr><td>Hillview</td><td>1</td></tr></table>`,
    'Riverton',
  ],
  [
    'a list in one of its cells',
    `<table>${CITIES}<tr ${POINTER}><td>Riverton</td><td><table><tr><th>No.</th><th>State</th></tr>
      <tr><td>200</td><td>Open</td></tr></table></td></tr></table>`,
    'RivertonNo.State200Open',
  ],
  [
    'a field, and headings that are plain cells',
    `<table><thead><tr><td>City</td><td>Pick</td></tr></thead>
      <tr><th scope="row">Riverton</th><td>${TICK}</td></tr></table>`,
    'Riverton',
  ],
])('still takes a record with %s', async (_, page, text) => {
  expect(await search('Riverton', {}, page)).toMatchObject({ questions: [] })
  expect((await search('Riverton', {}, page)).text?.replace(/\s+/g, '')).toBe(text)
})

it('asks when a record and a list inside another one say the same', async () => {
  const orders = (to: string) =>
    `<table><tr><th>No.</th><th>Ship to</th></tr><tr><td>100</td><td>${to}</td></tr></table>`
  const page = `<table>${CITIES}<tr><td>Springfield</td><td>${orders('Riverton')}</td></tr>
    <tr><td>Riverton</td><td>${orders('Hillview')}</td></tr></table>`
  expect(await search('Riverton', {}, page)).toMatchObject({ text: null, questions: [{}] })
})

it('lets a person choose between a row and a cell that say the same', async () => {
  const page = `<table>${CITIES}<tr><td>Riverton</td><td>1</td></tr><tr tabindex="0"><td>Springfield</td><td ${POINTER}>
    <table><tr tabindex="0"><th>Site</th><td role="gridcell">Riverton</td></tr></table></td></tr></table>`
  const found = await search('City', { kind: 'cell', sampleData: 'Riverton' }, page)
  expect(found).toMatchObject({ text: null, questions: [{ detail: '2 controls fit equally well.' }] })
})

const opened = (form: string) => `<table><thead>${CITIES}</thead><tr><td>Riverton</td><td>1</td></tr>
  <tr><td colspan="2">${form}</td></tr><tr><td>Lakeside</td><td>2</td></tr></table>`
const NEXT_TO_FIELD = `<span>Active</span> ${TICK}`
const OPENED = opened(
  `<table><tr><td>Name</td><td><input></td></tr><tr><td>Active</td><td>${TICK}</td></tr></table>`,
)
it.each([
  ['a form below an opened record', OPENED],
  ['such a form without a table', opened(`<div>Name <input></div><div>${NEXT_TO_FIELD}</div>`)],
  ['such a form with a single field', opened(NEXT_TO_FIELD)],
  [
    'such a form in a part of its own',
    `<div role="grid"><div><div role="row"><div role="columnheader">City</div><div role="columnheader">Rank</div></div></div>
      <div><div role="row"><div role="gridcell">Riverton</div><div role="gridcell">1</div></div></div>
      <div><div role="row"><div role="gridcell">${NEXT_TO_FIELD}</div></div></div></div>`,
  ],
  [
    'such a form beside an empty cell',
    `<table>${CITIES}<tr><td></td><td>Name <input> ${NEXT_TO_FIELD}</td></tr><tr><td>1</td><td>2</td></tr></table>`,
  ],
  [
    'such a form in a window that is hidden from screen readers',
    `<div aria-hidden="true">${opened(`<div>Name <input></div><i>Active</i> ${TICK}`)}</div>`,
  ],
  [
    'such a form in a list with one column',
    `<table><tr><th>City</th></tr><tr><td>Riverton</td></tr><tr><td>Name <input> ${NEXT_TO_FIELD}</td></tr></table>`,
  ],
  [
    'such a form below an empty column',
    opened(`<div>Name <input></div><div>${NEXT_TO_FIELD}</div>`).replace(
      '<td colspan',
      '<td></td><td colspan',
    ),
  ],
  [
    'a form in a cell of a record',
    `<table>${CITIES}<tr><td>Riverton</td><td><table><tr><td>Active</td><td>${TICK}</td></tr></table></td></tr></table>`,
  ],
])('asks whether a name in %s means its field', async (_, page) => {
  const { text, questions } = await search('Active', {}, page)
  expect(text).toBeNull()
  expect(questions).toHaveLength(1)
})

const CARD = (name: string) =>
  `<tr><td><span>${name}</span> <div>Quantity <input></div> <div>Price <input></div></td></tr>`
it.each([
  [
    'a list with all cells of a row in one box',
    `<div role="grid"><div role="row"><div><span role="columnheader">City</span></div></div>
      <div role="row"><div><span role="gridcell">${TICK}</span><span role="gridcell">Riverton</span>
      <span role="gridcell"><input></span></div></div></div>`,
  ],
  [
    'a list with one column',
    `<table><tr><th>City</th></tr><tr><td>${TICK} Riverton <input></td></tr><tr><td>${TICK} Lakeside <input></td></tr></table>`,
  ],
  [
    'a list with one column where each record has two fields',
    `<table><tr><th>City</th></tr>${['Riverton', 'Lakeside'].map(CARD).join('')}</table>`,
  ],
  [
    'a list with one column and more below it',
    `<table><tr><th>City</th></tr><tr><td>Riverton <input></td></tr><tr><td>Lakeside <input></td></tr>
      <tfoot><tr><td>2 rows</td><td><button>Next</button></td></tr></tfoot></table>`,
  ],
  [
    'a row above a group, with a box to tick all of it',
    `<table>${CITIES}<tr><td colspan="2">${TICK} Riverton</td></tr><tr><td>1</td><td>2</td></tr></table>`,
  ],
  [
    'such a row with a picture made of letters',
    `<table>${CITIES}<tr><td colspan="2"><i class="material-icons">chevron_right</i> ${TICK} <span>Riverton</span></td></tr>
      <tr><td>1</td><td>2</td></tr></table>`,
  ],
  [
    'such a row with a box that is drawn by another one',
    `<table>${CITIES}<tr><td colspan="2">${TICK}<div role="checkbox" tabindex="0"></div> <span>Riverton</span></td></tr>
      <tr><td>1</td><td>2</td></tr></table>`,
  ],
  [
    'a row with an empty cell',
    `<table>${CITIES}<tr><td>Riverton <select><option>1</option></select></td><td></td></tr><tr><td>1</td><td>2</td></tr></table>`,
  ],
])('takes the record in %s without a question', async (_, page) => {
  const { text, questions } = await search('Riverton', {}, page)
  expect(questions).toEqual([])
  expect(text).toContain('Riverton')
})

it('takes the tab the step names, and not a lookup button beside a field of that name', async () => {
  const row = (name: string) =>
    `<tr><td>${name}</td><td><input><button title="Search"><i class="icon-search"></i></button></td></tr>`
  const page = `<div role="tablist"><button role="tab">General</button><button role="tab">Customer</button></div>
    <table><tr><th colspan="2">Order</th></tr>${row('Customer')}${row('Site')}</table>`
  expect(await search('Customer', { kind: 'tab' }, page)).toEqual({
    text: 'Customer',
    kind: 'tab',
    questions: [],
  })
})

it('sees that a control in a list has the same name as the one above it', async () => {
  const found = await search('Active', {}, `<table><tr><td>Active</td><td>${TICK}</td></tr></table>${OPENED}`)
  expect(found).toMatchObject({ text: null, questions: [{ detail: '2 controls fit equally well.' }] })
})

const JANE = '<a href="#">Jane Example</a>'
const EDIT = '<button title="Edit Jane Example"><i class="icon-edit"></i></button>'
const CUSTOMERS = (name: string) =>
  `<table><tr><th>Customer</th><th>State</th></tr><tr><td>${name}</td><td>Open</td></tr></table>`
const ORDERS =
  '<table><thead><tr><th>Order</th><th>State</th></tr></thead><tr><td>1</td><td>Open</td></tr></table>'
it.each([
  ['a list with a title only', `<table>${TITLE}<tr><td>${JANE}</td><td>1</td></tr></table>`],
  [
    'a list with a title and a list in each row',
    `<table>${TITLE}<tr><td>${JANE}</td><td>${ORDERS}</td></tr></table>`,
  ],
  [
    'rows that each have a list of their own',
    `<table>${`<tr><td>${JANE}</td><td>${ORDERS}</td></tr>`.repeat(2)}</table>`,
  ],
  [
    'a list with names in heading cells',
    `<table><tr><th>${JANE}</th><td><input></td><td><button>Jane Example</button></td></tr></table>`,
  ],
  [
    'a grid with its headings in a table of their own',
    `<div role="grid"><table><thead><tr><th role="columnheader">Customer</th></tr></thead></table>
      <table><tr role="row"><td role="gridcell">${JANE}</td></tr></table></div>`,
  ],
  ['a list in a box that is there for the look', `<div role="presentation">${CUSTOMERS(JANE)}</div>`],
  [
    'a list in a layout table that says so',
    `<table role="presentation"><tr><td>${CUSTOMERS(JANE)}</td></tr></table>`,
  ],
  [
    'a grid with a box around its rows',
    `<div role="grid"><div role="row"><div role="columnheader">Customer</div></div>
      <div role="presentation"><div role="row"><div role="gridcell">${JANE}</div></div></div></div>`,
  ],
  ['a table inside a record', CUSTOMERS(`<table><tr><td>${JANE}</td></tr></table>`)],
  [
    'controls that repeat the record',
    CUSTOMERS(
      `Jane Example</td><td><input type="checkbox" aria-label="Select Jane Example">
        <button title="Edit Jane Example"><i class="icon-edit"></i></button>`,
    ),
  ],
  ['a button in the cell of the name', CUSTOMERS(`Jane Example ${EDIT}`)],
  ['a button that says a part of the name', CUSTOMERS(`Example (Jane), Riverton</td><td>${EDIT}`)],
  ['a button beside a name in a field', CUSTOMERS(`<input value="Jane Example"></td><td>${EDIT}`)],
  [
    'a button beside a name in a dropdown',
    CUSTOMERS(`<select><option value="1">Jane Example</select></td><td>${EDIT}`),
  ],
  ['a button in a table inside a record', CUSTOMERS(`Jane Example<table><tr><td>${EDIT}</td></tr></table>`)],
  [
    'a button in a list with a title only',
    `<table>${TITLE}<tr><td>Jane Example</td><td>${EDIT}</td></tr></table>`,
  ],
  ['a button in a list without columns', `<table><tr><th>Jane Example</th><td>${EDIT}</td></tr></table>`],
  [
    'a tick box in a grid with its headings in a table of their own',
    `<div role="grid"><table><thead><tr><th role="columnheader">Customer</th></tr></thead></table><table><tr role="row">
      <td role="gridcell">Jane Example</td><td role="gridcell"><input type="checkbox" title="Select Jane Example"></td>
      </tr></table></div>`,
  ],
  [
    'a field in such a grid, with the name in a box of its own',
    `<div role="grid"><table><thead><tr><th role="columnheader">Customer</th></tr></thead></table><table><tr role="row">
      <td><table><tr><td>Jane Example</td></tr></table></td><td><a href="#">1</a><input title="Orders of Jane Example"></td>
      </tr></table></div>`,
  ],
  [
    'a button in a box of its own, in a list with a title only',
    `<table>${TITLE}<tr><td><table><tr><td>${EDIT}</td></tr></table></td><td>${JANE}</td></tr></table>`,
  ],
  [
    'a button that shows the name and says more',
    CUSTOMERS('<button aria-label="Open Jane Example">Jane Example</button>'),
  ],
  [
    'a button in a list with plain cells for headings',
    `<table><thead><tr><td>Customer</td><td>Act</td></tr></thead><tr><td>Jane Example</td><td>${EDIT}</td></tr></table>`,
  ],
  [
    'a button beside a name in a field of a component',
    CUSTOMERS(
      `<div><template shadowrootmode="open"><input value="Jane Example"></template></div></td><td>${EDIT}`,
    ),
  ],
  [
    'a button beside a name that can be changed',
    CUSTOMERS(`<div contenteditable="true">Jane Example</div></td><td>${EDIT}`),
  ],
  [
    'several fields in one cell',
    CUSTOMERS(
      'Jane Example</td><td><input title="Orders of Jane Example"><input title="Limit of Jane Example">',
    ),
  ],
  [
    'a tick box that repeats the name of a field in its cell',
    CUSTOMERS('<input value="Jane Example"><input type="checkbox" title="Jane Example">'),
  ],
  [
    'a tick box with a label, in a list with a title only',
    `<table>${TITLE}<tr><td><label><input type="checkbox"> Select Jane Example</label></td><td>Jane Example</td></tr></table>`,
  ],
  [
    'a tick box with a label, in the cell of the name',
    `<table>${TITLE}<tr><td><b>Jane Example</b> <label><input type="checkbox"> Select Jane Example</label></td><td>1</td></tr></table>`,
  ],
  [
    'words before a field in a table inside a record',
    CUSTOMERS('<table><tr><td>Jane Example</td><td><input></td></tr></table>'),
  ],
  [
    'words after a tick box in a list without a table',
    '<ul><li><input type="checkbox"><span>Jane Example</span></li><li><input type="checkbox">John Example</li></ul>',
  ],
  [
    'words before a field in a layout table inside a list with plain cells for headings',
    `<table><tr><td>Customer</td><td>Limit</td></tr>
      <tr><td>Jane Example</td><td><table><tr><td><input></td></tr></table></td></tr></table>`,
  ],
  [
    'words before a field in a layout table inside the first row of a list without headings',
    '<table><tr><td>Jane Example</td><td><table><tr><td><input></td></tr></table></td></tr></table>',
  ],
  [
    'a button in a list inside the record',
    CUSTOMERS(
      `Jane Example<table><tr><th>Order</th><th>Act</th></tr><tr><td>1</td><td>${EDIT}</td></tr></table>`,
    ),
  ],
  [
    'a button in a list with fields inside the record',
    CUSTOMERS(
      `Jane Example<table><tr><th>No.</th><th>Date</th><th></th></tr><tr><td><input></td><td><input></td>
        <td><button title="Copy for Jane"></button></td></tr></table>`,
    ),
  ],
  [
    'a list with a title and one cell in each row',
    `<table>${TITLE}<tr><td>Jane Example ${EDIT}</td></tr></table>`,
  ],
  [
    'a tick box beside the name in a field, in a list with one cell in each row',
    `<table>${TITLE}<tr><td><input value="Jane Example"> <input type="checkbox" title="Pick Jane Example"></td></tr></table>`,
  ],
  [
    'a button with a part of the name, in a cell with several fields',
    CUSTOMERS('Jane Example <input><input> <button title="Edit Jane"></button>'),
  ],
  [
    'a button beside the label of a tick box that is the name',
    CUSTOMERS('<label><input type="checkbox"> Jane Example</label> <button title="Edit Jane"></button>'),
  ],
  [
    'a tick box beside the same name in a cell with several fields',
    CUSTOMERS('Jane Example <input><input type="checkbox" title="Jane Example">'),
  ],
  ['a field with the name for a label', CUSTOMERS('<label>Jane Example <input></label>')],
  [
    'a button beside a field with the name for a label',
    CUSTOMERS('<label>Jane Example <input></label> <button title="Edit Jane"></button>'),
  ],
  [
    'a list of one column with its heading in a table above it',
    `<table><tr><th>Customer</th></tr></table><table><tr><td>${JANE} ${EDIT}</td></tr></table>`,
  ],
  [
    'a row with more of the record above it',
    `<table><tr><th></th><th>Customer</th><th>State</th></tr><tr><td>1</td><td>Jane Example</td><td>Open</td></tr>
      <tr><td></td><td colspan="2">${EDIT}</td></tr></table>`,
  ],
  ['a field with its value in the tooltip', '<input value="Jane Example" title="Jane Example">'],
  [
    'a dropdown that says its value',
    '<span role="combobox" title="Customer: Jane Example">Jane Example</span><button>New</button>',
  ],
  [
    'a list with its headings in a table above it',
    `<div><table><tr><th>Customer</th><th>Act</th></tr></table></div>
      <div><table><tr><td>Jane Example</td><td>${EDIT}</td></tr></table></div>`,
  ],
  [
    'a grid with its headings in another grid',
    `<table role="grid"><tr><th>Customer</th><th>Act</th></tr></table><p>1 line</p>
      <table role="grid"><tr><td>Jane Example</td><td>${EDIT}</td></tr></table>`,
  ],
  [
    'a list with its first column in a table beside it',
    `<div><table><tr><th>Customer</th></tr><tr><td>Jane Example</td></tr></table></div>
      <div><table><tr><th>State</th><th>Act</th></tr><tr><td>Open</td><td>${EDIT}</td></tr></table></div>`,
  ],
  [
    'a grid with its first column in a box beside it',
    `<div role="treegrid"><div role="row"><div role="columnheader">Customer</div><div role="columnheader">Act</div></div>
      <div><div role="row" row-index="0"><div role="gridcell">Jane Example</div></div></div>
      <div><div role="row" row-index="0"><div role="gridcell">${EDIT}</div></div></div></div>`,
  ],
  ['a picture', CUSTOMERS(`<img alt="Jane Example"></td><td>${EDIT}`)],
  ['a column that is hidden', CUSTOMERS(`1</td><td style="display: none">Jane Example</td><td>${EDIT}`)],
  [
    'a cell over several rows',
    `<table><tr><th>Customer</th><th>Act</th></tr><tr><td rowspan="2">Jane Example</td><td>1</td></tr>
      <tr><td>${EDIT}</td></tr></table>`,
  ],
  [
    'a tooltip behind a character that nobody sees',
    '<button title="Edit Jane Example">&#8203;<i class="icon-edit"></i></button>',
  ],
  [
    'a group of buttons in a row',
    CUSTOMERS(
      'Jane Example</td><td><div role="group" aria-label="Actions for Jane Example"><button title="Edit"></button></div>',
    ),
  ],
  [
    'a title in a row',
    CUSTOMERS('<section><h3>Jane Example</h3><button title="Edit"></button> <a href="#">1</a></section>'),
  ],
  [
    'a row where a box is not drawn itself',
    CUSTOMERS(`<div style="display: contents">Jane Example</div></td><td>${EDIT}`),
  ],
  [
    'a list with a sign for loading below its headings',
    `<table><tr><th>Customer</th><th></th></tr></table><div class="spinner"></div>
      <table><tr><td>Jane Example</td><td>${EDIT}</td></tr></table>`,
  ],
  [
    'a dropdown that shows more than what is chosen',
    '<div role="combobox" tabindex="0" title="Jane Example"><span>Jane Example</span><span>Clear</span></div>',
  ],
  [
    'a button around a chosen value that is not drawn as a box',
    '<button><span role="combobox" style="display: contents">Jane Example</span></button>',
  ],
])('keeps the names in %s from the AI', async (_, body) => {
  const app = await open(browser, `data:text/html,<!doctype html>${encodeURIComponent(body)}`)
  const infos = (await app.inventory()).map(({ info }) => info)
  expect(infos.some(info => !hasOwnName(info) || info.section.includes('Example'))).toBe(true)
  expect(
    infos
      .filter(hasOwnName)
      .flatMap(({ label, sectionForAi }) => [label, sectionForAi])
      .join(),
  ).not.toMatch(/Jane|Example/)
})

it.each(['search', 'text'])('does not take the title of the page for the name of a %s field', async type => {
  const body = `<h1>Jane Example</h1><div><input type="${type}"></div>`
  const app = await open(browser, `data:text/html,<!doctype html>${encodeURIComponent(body)}`)
  expect((await app.inventory()).map(({ info }) => info.label)).toEqual([''])
})

it.each([
  ['infor-m3', '<div id="panel-header">Jane Example</div><div><input></div>'],
  ['infor-ln', '<div class="WindowTitle">Jane Example</div><div><input></div>'],
  ['infor-ln', '<table><tr><td><h1>Jane Example</h1></td><td><input></td></tr></table>'],
  ['infor-ln', '<table><tr><td class="WindowTitle">Jane Example</td><td><input></td></tr></table>'],
])('knows the titles of "%s" and takes none for the name of a field', async (id, body) => {
  const app = await open(browser, `data:text/html,<!doctype html>${encodeURIComponent(body)}`, [], id)
  expect((await app.inventory()).map(({ info }) => info.label)).toEqual([''])
})

it.each([
  ['a form', 'City <input>'],
  ['a tick box', '<input type="checkbox"> Active'],
  ['words only', 'Open'],
])('does not tell the AI what stands above the filter of an empty list, below %s', async (_, form) => {
  const body = `<div class="WindowBase"></div><div>${form}</div><div>Jane Example</div><div><div><input id="a-filter-value"></div></div>`
  const app = await open(browser, `data:text/html,<!doctype html>${encodeURIComponent(body)}`, [], 'infor-ln')
  const [filter] = (await app.inventory()).filter(({ info }) => info.kind === 'filter')
  expect(hasOwnName(filter!.info)).toBe(false)
})

it.each([
  ['two filters', '<input id="a-filter-value"><input id="b-filter-value">'],
  ['a filter and rows', '<input id="a-filter-value"><div class="Row"><div>1</div></div>'],
])('does not tell the AI what stands above %s', async (_, list) => {
  const body = `<div class="WindowBase"></div><div><div><b>Jane Example</b></div>${list}</div>`
  const app = await open(browser, `data:text/html,<!doctype html>${encodeURIComponent(body)}`, [], 'infor-ln')
  const filters = (await app.inventory()).filter(({ info }) => info.kind === 'filter')
  // The document and a person still find it by these words.
  expect(filters.map(({ info }) => info.label)).toContain('Jane Example')
  expect(filters.filter(({ info }) => hasOwnName(info)).map(({ info }) => info.label)).not.toContain(
    'Jane Example',
  )
})

it('does not read what stands in a closed part of the page', async () => {
  const hidden = '<div style="display: contents">Jane Example</div>'
  const body = `<fieldset><legend>Order <details><summary>More</summary>${hidden}</details></legend><button>Go</button></fieldset>`
  const app = await open(browser, `data:text/html,<!doctype html>${encodeURIComponent(body)}`)
  const [button] = (await app.inventory()).filter(({ info }) => info.label === 'Go')
  expect(button!.info.section).toBe('Order More')
})

it('keeps a family name from the AI in a language without spaces', async () => {
  const body = `<table><tr><th>顧客</th><th></th></tr>
    <tr><td>見本花子</td><td><button title="見本さんを編集"></button><button title="編集"></button></td></tr></table>`
  const app = await open(browser, `data:text/html;charset=utf-8,<!doctype html>${encodeURIComponent(body)}`)
  const infos = (await app.inventory()).map(({ info }) => info)
  expect(infos.filter(hasOwnName).map(({ label }) => label)).toEqual(['編集'])
})

const NAMED = '<label for="city">City</label></td><td><input id="city">'
it.each([
  [
    'a field beside its name in a form',
    '<table><tr><th>City</th><td><input title="City"></td></tr></table>',
    'City',
  ],
  [
    'a field with a label in a table with a title',
    `<table>${TITLE}<tr><td>${NAMED}</td></tr></table>`,
    'City',
  ],
  [
    'a button in a list',
    CUSTOMERS('Jane Example <button title="Edit"><i class="icon-edit"></i></button>'),
    'Edit',
  ],
  [
    'a field beside others in one cell of a table with a title',
    `<table>${TITLE}<tr><td><label>City name <input></label> <label>City code <input></label></td><td>City hall</td></tr></table>`,
    'City name',
  ],
  [
    'a field in a row with a field of a similar name',
    `<table>${TITLE}<tr><td>Order</td><td><input title="Order"></td><td>Order type</td><td><input title="Order type"></td></tr></table>`,
    'Order type',
  ],
  [
    'a field in a form inside a record',
    CUSTOMERS('1</td><td><label>City name <input></label> <label>City code <input></label>'),
    'City name',
  ],
  [
    'a button above a list that has the same word in it',
    `<table><tr><td><button title="New customer"><i class="icon-new"></i></button></td></tr>
      <tr><td>${CUSTOMERS('Customer 1')}</td></tr></table>`,
    'New customer',
  ],
  [
    'a field in the second of two blocks side by side',
    `<table><tr><th colspan="2">Bill to</th><th colspan="2">Ship to</th></tr><tr><td><label for="a">Street</label></td>
      <td><input id="a"></td><td><label for="b">Delivery street</label></td><td><input id="b"></td></tr></table>`,
    'Delivery street',
  ],
  [
    'a choice beside another one',
    `<table><tr><th>Status</th><td><label><input type="radio" name="s"> Active</label>
      <label><input type="radio" name="s"> Blocked</label></td></tr></table>`,
    'Blocked',
  ],
  [
    'a field with a hint below its name',
    `<table><tr><th><label for="a">Order date</label><br><small>dd/mm/yyyy</small></th><td><input id="a"></td></tr></table>`,
    'Order date',
  ],
  [
    'a field beside another one in a form',
    `<table><tr><th>Name</th><td><label for="a">First name</label><input id="a"> <label for="b">Last name</label>
      <input id="b"></td></tr></table>`,
    'Last name',
  ],
  [
    'a field in a form below a title in a table of its own',
    `<table><tr><th>Address</th></tr></table><table><tr><td>${NAMED}</td></tr></table>`,
    'City',
  ],
  [
    'a dropdown that shows its own name as long as nothing is chosen',
    '<select title="Country"><option value="">Country</option></select>',
    'Country',
  ],
])('tells the AI the name of %s', async (_, body, name) => {
  const app = await open(browser, `data:text/html,<!doctype html>${encodeURIComponent(body)}`)
  const infos = (await app.inventory()).map(({ info }) => info)
  expect(infos.filter(hasOwnName).map(({ label }) => label)).toContain(name)
})

it('never compares a password', async () => {
  const list = (type: string) =>
    `<table>${CITIES}<tr onclick="1"><td>1</td><td><input type="${type}" value="Riverton"></td></tr></table>`
  for (const [type, found] of [
    ['text', 1],
    ['password', 0],
  ] as const) {
    const app = await open(browser, `data:text/html,<!doctype html>${encodeURIComponent(list(type))}`)
    const rows = (await app.inventory()).filter(({ info }) => info.tag === 'tr')
    expect(await app.recordsWith(rows, 'Riverton')).toHaveLength(found)
  }
})

it.each([
  ['a tick box in a form', `<table>${FORM}</table>`, 'Active', 'checkbox'],
  [
    'no tick box in a list',
    `<table><tr><th>City</th><th>Active</th></tr>${rowsWith(TICK)}</table>`,
    'Riverton',
    null,
  ],
  [
    'no tick box in a list with rows that act themselves',
    `<table><tr><th>City</th><th>Active</th></tr><tr onclick="1"><td>Riverton</td><td>${TICK}</td></tr></table>`,
    'Riverton',
    null,
  ],
  [
    'no tick box in a list with plain cells for headings',
    `<table><tr><td>City</td><td>Pick</td></tr><tr><td>Riverton</td><td>${TICK}</td></tr></table>`,
    'Riverton',
    null,
  ],
  [
    'the link and not the tick box beside it',
    `<table><tr><td>City</td><td>Pick</td></tr><tr><td><a href="#">Riverton</a></td><td>${TICK}</td></tr></table>`,
    'Riverton',
    'link',
  ],
  [
    'no tick box beside a link in a heading cell',
    `<table>${['Riverton', 'Hillview'].map(city => `<tr><th><a href="#">${city}</a></th><td>${TICK}</td></tr>`).join('')}</table>`,
    'Riverton',
    null,
  ],
  [
    'no tick box beside a heading cell that can be clicked',
    `<table>${['Riverton', 'Hillview'].map(city => `<tr><th ${POINTER}>${city}</th><td>${TICK}</td></tr>`).join('')}</table>`,
    'Riverton',
    null,
  ],
])('finds %s when a person says that a step is about it', async (_, body, label, kind) => {
  const app = await open(browser, `data:text/html,<!doctype html>${encodeURIComponent(body)}`)
  expect((await findCorrected(planStep({ label }), app))?.info.kind ?? null).toBe(kind)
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
  [
    'do so in a table that is there for the layout only',
    `<table style="width: 100%"><tr><td>${lateList(200).replace('<script>', '</td></tr></table><script>')}`,
    'City 120',
  ],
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

it('sees the first rows again after it went through a list that draws them late', async () => {
  const list = longList(citiesBut({ 2: 'Springfield North' }), 150)
  const { questions } = await search('Name', { kind: 'cell', sampleData: 'Springfield' }, list)
  expect(questions[0]!.detail).toBe('No record was found that says exactly this. One says this and more.')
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

it('says that only the part of the screen differs when the label is right', async () => {
  const form = '<fieldset><legend>Address</legend><button>Close</button></fieldset>'
  const { questions } = await search('Close', { section: 'Tax numbers' }, form)
  expect(questions.map(({ detail }) => detail)).toEqual([
    'Nothing with this label is in a part of the screen named "Tax numbers".',
  ])
})
