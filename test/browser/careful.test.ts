import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import type { Browser } from 'playwright'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { AppDriver } from '../../src/app/driver.js'
import type { ElementInfo } from '../../src/core/types.js'
import { frameUrl } from '../../src/app/frames.js'
import { hostOf } from '../../src/policy/gate.js'
import type { RunContext } from '../../src/orchestrator/records.js'
import { RunState } from '../../src/orchestrator/state.js'
import { planStep } from '../unit/make.js'
import { launch, named, open } from './open.js'

let browser: Browser
let server: Server
const pages = new Map<string, string>()
const page = (body: string): string => {
  const path = `/${pages.size}`
  pages.set(path, `<!doctype html><title>Acme Ltd</title>${body}`)
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}${path}`
}
beforeAll(async () => {
  server = createServer((request, response) => {
    response.setHeader('content-type', 'text/html; charset=utf-8')
    response.end(pages.get(request.url ?? '') ?? '')
  })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  browser = await launch()
})
afterAll(async () => {
  await browser.close()
  server.close()
})

const typed = (app: AppDriver, id: string) => app.page.locator(id).inputValue()

describe('typing', () => {
  it('stops before the first key when something else took the cursor', async () => {
    const app = await open(
      browser,
      page(`<label>Partner <input id="a"></label><input id="b" value="keep me">
        <script>a.onfocus = () => b.focus()</script>`),
    )
    await expect(app.perform(await named(app, 'Partner'), 'type', 'Example')).rejects.toThrow(
      'did not keep the cursor',
    )
    expect(await typed(app, '#b')).toBe('keep me')
  })

  it('stops halfway when a message takes the cursor to a button', async () => {
    const app = await open(
      browser,
      page(`<div class="WindowBase"></div><label>Partner <input id="a"></label><button id="b" onclick="done.textContent = 'gone'">Go</button>
        <p id="done"></p><script>a.oninput = () => a.value.length === 3 && b.focus()</script>`),
    )
    await expect(app.perform(await named(app, 'Partner'), 'type', 'Exa mple')).rejects.toThrow(
      'did not keep the cursor',
    )
    expect(await typed(app, '#a')).toBe('Exa')
    expect(await app.page.locator('#done').textContent()).toBe('')
  })

  it.each([
    [
      'lets only digits through',
      'maxlength="10" onkeypress="return /\\d/.test(event.key)"',
      '555 123 4567',
      '5551234567',
    ],
    [
      'is drawn again after each key',
      'oninput="const next = this.cloneNode(); next.value = this.value; this.replaceWith(next); next.focus(); next.setSelectionRange(99, 99)"',
      'Exa mple',
      'Exa mple',
    ],
  ])('fills a field that %s', async (_, more, value, expected) => {
    const app = await open(
      browser,
      page(
        `<div class="WindowBase"></div><label>Partner <input id="a" ${more}></label><button>Next</button>`,
      ),
    )
    await app.perform(await named(app, 'Partner'), 'type', value).catch(() => undefined)
    expect(await typed(app, '#a')).toBe(expected)
  })

  it('never sends a line break as the Enter key', async () => {
    const app = await open(
      browser,
      page(`<div class="WindowBase"></div><form onsubmit="sent.textContent = 'sent'; return false">
        <label>Partner <input id="a"></label></form><p id="sent"></p>`),
    )
    await app.perform(await named(app, 'Partner'), 'type', 'Example\nBikes').catch(() => undefined)
    expect(await app.page.locator('#sent').textContent()).toBe('')
  })
})

it('does not make a choice whose code says more than its words', async () => {
  const app = await open(
    browser,
    page(`<now-root></now-root>
      <div role="combobox" tabindex="0" aria-label="Actions" onclick="list.hidden = false">Choose</div>
      <div id="list" role="listbox" hidden><div role="option" id="sysverb_delete"
        onclick="done.textContent = 'gone'">Tidy up</div></div><p id="done"></p>`),
  )
  await expect(app.perform(await named(app, 'Actions'), 'select', 'Tidy up')).rejects.toThrow('was not made')
  expect(await app.page.locator('#done').textContent()).toBe('')
})

it('keeps what was chosen out of the name of a list', async () => {
  const app = await open(
    browser,
    page(`<span id="l">Country</span>
      <div role="combobox" id="m" tabindex="0" aria-labelledby="l m">Germany</div>
      <div role="combobox" tabindex="0" title="Owner">Jane Example</div>`),
  )
  const labels = (await app.inventory()).map(({ info }) => info.label)
  expect(labels).toEqual(['Country', 'Owner'])
})

it('does not name anything by what is chosen beside it', async () => {
  const app = await open(
    browser,
    page(`<table><tr><td><button aria-haspopup="listbox" title="Owner">Jane Example</button></td>
        <td><input id="a"></td></tr></table>
      <div><div><span role="combobox" title="Country">Germany</span></div><input id="b"></div>
      <div><button aria-haspopup="listbox" title="Bank" id="k">Example Bank</button><input id="c" aria-labelledby="k"></div>`),
  )
  const fields = (await app.inventory()).filter(({ info }) => info.tag === 'input')
  expect(fields).toHaveLength(3)
  expect(fields.map(({ info }) => info.label).join()).not.toMatch(/Jane|Germany|Example/)
})

describe('a control without a name', () => {
  it('is a reason to ask, also when it is a bare picture, unless it looks something up', async () => {
    const app = await open(
      browser,
      page(`<div><i class="icon-7" style="width: 20px; height: 20px; display: block; cursor: pointer"></i></div>
        <div><i class="icon-search" style="width: 20px; height: 20px; display: block; cursor: pointer"></i></div>`),
    )
    const found = (await app.inventory()).map(({ info }) => [info.label, info.consequence])
    expect(found).toEqual([
      ['', 'unclear'],
      ['', 'none'],
    ])
  })

  it('is another one once it shows another picture', async () => {
    const app = await open(
      browser,
      page(`<button id="b"><i class="icon-pencil"></i></button><button id="n">Edit</button>`),
    )
    const buttons = await app.inventory()
    const prints = () =>
      Promise.all(
        buttons.map(
          async ({ frame, info }) => (await app.frames.call(frame, 'describe', info.id))!.fingerprint,
        ),
      )
    const before = await prints()
    await app.page.evaluate(() => {
      for (const part of document.querySelectorAll('#b, #n')) part.classList.add('is-focused', 'hover')
    })
    expect(await prints()).toEqual(before)
    await app.page.evaluate(() => {
      document.querySelector('#b i')!.className = 'icon-bin'
      document.querySelector('#n')!.className = 'other'
    })
    const after = await prints()
    expect(after[0]).not.toBe(before[0])
    expect(after[1]).toBe(before[1])
  })

  it.each([
    [
      'draws a ripple',
      'onmousedown="b.insertAdjacentHTML(`beforeend`, `<span class=MuiTouchRipple-child></span>`)"',
    ],
    [
      'shows a pressed picture',
      'onmousedown="i.className = `icon-down`" onmouseup="i.className = `icon-up`"',
    ],
    [
      'shows another one under the pointer',
      'onmouseover="i.className = `icon-over`" onmouseout="i.className = `icon-out`"',
    ],
  ])('can be pressed when it %s', async (_, more) => {
    const app = await open(
      browser,
      page(
        `<button id="b" onclick="done.textContent += 'x'" ${more}><i id="i" class="icon-out"></i></button><p id="done"></p>`,
      ),
    )
    const [button] = await app.inventory()
    for (let press = 0; press < 2; press++) {
      await app.perform(button!, 'click', null)
      await app.page.mouse.move(600, 600)
    }
    expect(await app.page.locator('#done').textContent()).toBe('xx')
  })

  it('is not pressed when it becomes another one under the pointer', async () => {
    const app = await open(
      browser,
      page(
        `<button id="b" onclick="done.textContent = 'x'" onmouseover="b.title = 'Delete all'"><i class="icon-pencil"></i></button><p id="done"></p>`,
      ),
    )
    const [button] = await app.inventory()
    await expect(app.perform(button!, 'click', null)).rejects.toThrow('nothing was done')
    expect(await app.page.locator('#done').textContent()).toBe('')
  })
})

describe('a button that is left to the person', () => {
  /** What came of it, and whether the tool noticed by itself. */
  const leave = async (body: string, act: (app: AppDriver) => Promise<unknown>) => {
    const app = await open(browser, page(body))
    const step = planStep({ label: 'Save' })
    const run = new RunState({
      app,
      config: {},
      ledger: { plan: { steps: [step] }, write: () => undefined },
      listener: { step: () => undefined, phase: () => undefined },
      human: {
        // Never answers, as a person who is busy in the application.
        ask: (_: unknown, signal: AbortSignal) =>
          new Promise((_resolve, reject) => {
            signal.addEventListener('abort', () => reject(signal.reason as Error))
          }),
        tell: () => undefined,
      },
      signal: new AbortController().signal,
    } as unknown as RunContext)
    let isOver = false
    const waiting = run.leaveToPerson(step, await named(app, 'Save'), 'It stores something.').then(events => {
      isOver = true
      return events
    })
    waiting.catch(() => undefined)
    await app.page.waitForTimeout(500)
    await act(app)
    return { app, waiting, isOver: () => isOver }
  }
  const BUTTON = '<main id="m"><button onclick="done.textContent = 1">Save</button></main><p id="done"></p>'

  it('is not taken for pressed because it is away for a while', async () => {
    const { app, waiting, isOver } = await leave(BUTTON, async ({ page: shown }) => {
      await shown.evaluate(() => {
        const main = document.querySelector('#m')!
        const { innerHTML } = main
        main.innerHTML = '<p>Choose a partner</p>'
        setTimeout(() => (main.innerHTML = innerHTML), 3_000)
      })
      await shown.waitForTimeout(2_500)
    })
    expect(isOver()).toBe(false)
    await app.page.getByText('Save').waitFor()
    await app.page.waitForTimeout(1_000)
    await app.page.getByText('Save').click()
    expect(await waiting).toMatchObject({ mousedown: 1 })
  })

  it('is taken for pressed when the press loads another page in its place', async () => {
    const next = page('<h1>Saved</h1>')
    const { waiting } = await leave(`<button onclick="location.href = '${next}'">Save</button>`, app =>
      app.page.getByText('Save').click(),
    )
    expect(await waiting).toBeNull()
  })
})

it('tells BP10 from BP100, and finds both when the name does not settle it', async () => {
  const app = await open(
    browser,
    page(`<table><thead><tr><th>Code</th><th>Name</th></tr></thead><tbody>
      <tr role="row"><td>BP100</td><td>North</td></tr><tr role="row"><td>BP10</td><td>South</td></tr>
      <tr role="row"><td>BP7</td><td>South</td></tr></tbody></table>`),
  )
  const rows = (await app.inventory()).filter(({ info }) => info.kind === 'row')
  const places = async (text: string) =>
    (await app.recordsWith(rows, text)).map(found => rows.findIndex(row => row.info.id === found.info.id))
  expect(await places('BP10')).toEqual([1])
  expect(await places('South')).toEqual([1, 2])
  expect(await places('BP1')).toEqual([])
})

it('still guards a frame that was written by script', async () => {
  const app = await open(browser, page('<iframe name="written" width="400" height="200"></iframe>'))
  await app.settle()
  await app.page.evaluate(() => {
    const { document } = window.frames[0 as never] as unknown as Window
    document.open()
    document.write('<button onclick="this.textContent = \'pressed\'">Go</button>')
    document.close()
  })
  const button = await named(app, 'Go')
  await button.frame.evaluate(() => {
    document.querySelector('button')!.addEventListener('pointerover', event => {
      ;(event.target as Element).textContent = 'Delete'
    })
  })
  await expect(app.perform(button, 'click', null)).rejects.toThrow('changed')
  expect(await button.frame.locator('button').textContent()).toBe('Delete')
})

describe('waiting for a control', () => {
  const search = async (app: AppDriver, label: string) => {
    const started = Date.now()
    const found = await app.inventoryWith(label, { timeout: 20_000 })
    return { labels: found.map(({ info }) => info.label), seconds: (Date.now() - started) / 1_000 }
  }

  it('gives up early on a screen that stands still', async () => {
    const app = await open(browser, page('<button>Common</button>'))
    const { labels, seconds } = await search(app, 'Master Data')
    expect(labels).toEqual(['Common'])
    expect(seconds).toBeLessThan(9)
  })

  it('goes on waiting while the screen still changes', async () => {
    const app = await open(
      browser,
      page(`<button>Common</button><p id="p"></p><script>
        let n = 0
        const more = () => { p.textContent = ++n
          if (n < 5) setTimeout(more, 1500)
          else document.body.insertAdjacentHTML('beforeend', '<button>Master Data</button>') }
        setTimeout(more, 1500)</script>`),
    )
    const { labels, seconds } = await search(app, 'Master Data')
    expect(labels).toContain('Master Data')
    expect(seconds).toBeGreaterThan(5)
  })
})

describe('large pages', () => {
  const time = async (app: AppDriver): Promise<number> => {
    const taken: number[] = []
    for (let round = 0; round < 3; round++) {
      taken.push(
        await app.page.evaluate(() => {
          const reader = Reflect.get(globalThis, Symbol.for('apty-content-author')) as {
            inventory(): ElementInfo[]
            summary(): unknown
          }
          const started = performance.now()
          reader.inventory()
          reader.summary()
          return performance.now() - started
        }),
      )
    }
    return Math.min(...taken)
  }

  // Four times the page takes four times as long. Work done for each control over the whole page takes sixteen.
  it.each([
    ['a form', (i: number) => `<div><label for="f${i}">Field ${i}</label><p><input id="f${i}"></p></div>`],
    [
      'a table with a field at its end',
      (i: number) =>
        `<tr><td>Name ${i}</td><td><button><i class="icon-9"></i></button></td>${i ? '' : '<td><input></td>'}</tr>`,
    ],
    ['a table without headings', (i: number) => `<tr><td>Name ${i}</td><td><button>Open</button></td></tr>`],
  ])('reads %s in time with its size', async (kind, part) => {
    const of = (count: number) => {
      const parts = Array.from({ length: count }, (_, i) => part(i)).join('')
      return page(kind === 'a form' ? `<form><h2>Large</h2>${parts}</form>` : `<table>${parts}</table>`)
    }
    const [small, large] = [await open(browser, of(700)), await open(browser, of(2_800))]
    expect((await time(large)) / (await time(small))).toBeLessThan(9)
  })
})

it('knows who controls a frame that has no address of its own', async () => {
  const elsewhere = (body: string) => page(body).replace('127.0.0.1', 'localhost')
  const moved = elsewhere(`<script>
    location.href = URL.createObjectURL(new Blob(['<button>B</button>'], { type: 'text/html' }))</script>`)
  const emptied = elsewhere(`<script>location.href = 'about:blank'</script>`)
  const app = await open(
    browser,
    page(`<iframe name="plain" src="${elsewhere('<button>A</button>')}"></iframe>
      <iframe name="moved" src="${moved}"></iframe><iframe name="emptied" src="${emptied}"></iframe>
      <iframe name="data" src="data:text/html,<button>C</button>"></iframe>
      <iframe name="written"></iframe>
      <iframe name="cut-off" sandbox="allow-scripts" srcdoc="<button>D</button>"></iframe>
      <script>frames.written.document.body.innerHTML =
        '<button>E</button><iframe name="nested" srcdoc="<button>F</button>"></iframe>'</script>`),
  )
  const from = async (name: string) => hostOf(await frameUrl(app.page.frame({ name })!)).replace(/:\d+$/, '')
  await expect.poll(() => app.page.frame({ name: 'moved' })!.url()).toMatch(/^blob:/)
  await expect.poll(() => app.page.frame({ name: 'emptied' })!.url()).toBe('about:blank')
  // What the other site can do in the frame it emptied: claim to be the application, and vouch for a frame inside.
  await app.page.frame({ name: 'emptied' })!.evaluate(claimed => {
    Object.assign(self, { origin: claimed })
    Object.defineProperty(HTMLIFrameElement.prototype, 'contentDocument', { get: () => document })
    document.body.innerHTML = '<iframe name="vouched" srcdoc="<button>G</button>"></iframe>'
  }, new URL(app.page.url()).origin)
  await expect.poll(() => app.page.frame({ name: 'vouched' })?.url()).toBe('about:srcdoc')

  for (const name of ['plain', 'moved']) expect([name, await from(name)]).toEqual([name, 'localhost'])
  for (const name of ['emptied', 'vouched', 'data', 'cut-off'])
    expect([name, await from(name)]).toEqual([name, ''])
  for (const name of ['written', 'nested']) expect([name, await from(name)]).toEqual([name, '127.0.0.1'])
})

it('takes the button below a ServiceNow form for the same as the one above it', async () => {
  const app = await open(
    browser,
    page(`<now-root></now-root><button id="sysverb_update">Keep</button>
      <button id="sysverb_update_bottom">Keep it</button>
      <button id="sysverb_insert_and_stay_bottom">Keep a copy</button>`),
  )
  const found = (await app.inventory()).map(({ info }) => [info.code, info.consequence])
  expect(found).toEqual([
    ['sysverb_update', 'final'],
    ['sysverb_update', 'final'],
    ['sysverb_insert_and_stay', 'final'],
  ])
})
