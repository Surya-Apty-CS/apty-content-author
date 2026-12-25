import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import type { Browser } from 'playwright'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { AppDriver } from '../../src/app/driver.js'
import type { LiveOptions, Target } from '../../src/app/screen.js'
import type { ElementInfo } from '../../src/core/types.js'
import { frameUrl } from '../../src/app/frames.js'
import { hostOf } from '../../src/policy/gate.js'
import type { RunContext } from '../../src/orchestrator/records.js'
import { RunState } from '../../src/orchestrator/state.js'
import { hasOwnName } from '../../src/orchestrator/finder.js'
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
    [
      'is drawn again after each key and holds a value',
      'value="1" oninput="const next = this.cloneNode(); next.value = this.value; this.replaceWith(next); next.focus(); next.setSelectionRange(99, 99)"',
      '25',
      '25',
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

  it.each([
    ['puts the cursor at the beginning', 'a.oninput = () => { draw(a.value); a.focus() }'],
    [
      'cuts what was typed',
      'a.oninput = () => { draw(a.value.slice(0, 4)); a.focus(); a.setSelectionRange(9, 9) }',
    ],
    [
      'goes on to the next record',
      "a.oninput = () => { if (a.value.length === 5) { stored.textContent = a.value; draw(''); a.focus() } }",
    ],
  ])('stops in a field that %s when it is drawn again', async (_, listen) => {
    const app = await open(
      browser,
      page(`<div class="WindowBase"></div><div id="box"></div><button>Next</button><p id="stored"></p><script>
        const draw = value => { box.innerHTML = '<label>Partner <input id="a" value="' + value + '"></label>'; ${listen} }
        draw('')</script>`),
    )
    await expect(app.perform(await named(app, 'Partner'), 'type', 'Example Bikes')).rejects.toThrow(
      'did not keep the cursor',
    )
    expect((await typed(app, '#a')).length).toBeLessThan(6)
  })

  it.each([
    [
      'counts the letters',
      '<label>Reject reason <span id="n">0/50</span> <input id="a" oninput="n.textContent = this.value.length + `/50`"></label>',
    ],
    [
      'stands in a list',
      '<table><tr><th>Name</th><th>Reject reason</th></tr><tr><td>North</td><td><input id="a"></td></tr></table>',
    ],
  ])('writes several words into a field with a final word in its name that %s', async (_, body) => {
    const app = await open(browser, page(`<div class="WindowBase"></div>${body}`))
    const field = (await app.inventory()).find(({ info }) => info.tag === 'input')!
    await app.perform(field, 'type', 'Not as ordered')
    expect(await typed(app, '#a')).toBe('Not as ordered')
  })

  it.each(['<button id="b" HERE>Delete</button>', '<input type="button" id="b" value="Delete" HERE>'])(
    'does not press a button inside a field with the space key: %s',
    async button => {
      const pressed = 'onclick="done.textContent = this.id"'
      const app = await open(
        browser,
        page(
          `<div class="WindowBase"></div><div role="combobox" aria-label="Remark" style="width: 300px"><input id="a" style="width: 200px" oninput="if (this.value === 'Not') b.focus()">${button.replace('HERE', pressed)}</div><p id="done"></p>`,
        ),
      )
      await expect(app.perform(await named(app, 'Remark'), 'type', 'Not as ordered')).rejects.toThrow(
        'changed right before',
      )
      expect(await typed(app, '#a')).toBe('Not')
      expect(await app.page.locator('#done').textContent()).toBe('')
    },
  )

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
    // Some libraries give the box around the picture the name of the wave.
    await app.page.evaluate(() => {
      document.querySelector('#b')!.innerHTML = '<span class="ripple-box"><i class="icon-pencil"></i></span>'
    })
    const [pencil] = await prints()
    await app.page.evaluate(() => (document.querySelector('#b i')!.className = 'icon-bin'))
    expect((await prints())[0]).not.toBe(pencil)
  })

  /** Presses a control as a run does, for a person who allows it whenever they are asked. */
  const pressing = (app: AppDriver, onAsk: () => Promise<unknown> = async () => undefined) => {
    const step = planStep({ label: 'Edit' })
    let questions = 0
    const run = new RunState({
      app,
      config: { application: { allowedHosts: [new URL(app.page.url()).host] }, profiles: {} },
      ledger: { plan: { steps: [step] }, write: () => undefined },
      listener: { step: () => undefined, phase: () => undefined },
      human: {
        ask: async () => {
          await onAsk()
          return { option: (questions++, 'go') }
        },
        tell: () => undefined,
      },
      signal: new AbortController().signal,
    } as unknown as RunContext)
    const press = async (target: Target) => {
      await run.perform(step, target)
      await app.page.mouse.move(600, 600)
    }
    return { press, permit: (target: Target) => run.permit(step, target), questions: () => questions }
  }
  const done = (app: AppDriver) => app.page.locator('#done').textContent()

  it.each([
    [
      'draws a wave',
      '<button HERE onmousedown="this.insertAdjacentHTML(`beforeend`, `<span class=MuiTouchRipple-child></span>`)"><i class="icon-out"></i></button>',
    ],
    [
      'draws a wave as a picture',
      '<button HERE onmousedown="this.insertAdjacentHTML(`beforeend`, `<svg class=ripple-effect><circle class=ripple-effect /></svg>`)"><i class="icon-out"></i></button>',
    ],
    [
      'shows another picture under the pointer',
      '<button HERE onmouseover="i.className = `icon-over`" onmouseout="i.className = `icon-out`"><i id="i" class="icon-out"></i></button>',
    ],
    [
      'does so as a link in a list',
      '<table><tr><th>Name</th><th>Actions</th></tr><tr><td>North</td><td><a href="#" HERE onmouseover="i.className = `icon-over`" onmouseout="i.className = `icon-out`"><i id="i" class="icon-out" style="display: block; width: 20px; height: 20px"></i></a></td></tr></table>',
    ],
    [
      'stands in a list under the button of a filter',
      '<table><tr><th>Name</th><th><button aria-haspopup="listbox">Status</button></th></tr><tr><td>North</td><td><a href="#" HERE><i class="icon-out" style="display: block; width: 20px; height: 20px"></i></a></td></tr></table>',
    ],
  ])('is pressed after one question when it %s', async (_, body) => {
    const pressed = `onclick="done.textContent += 'x'; return false"`
    const app = await open(browser, page(`${body.replace('HERE', pressed)}<p id="done"></p>`))
    const target = (await app.inventory()).filter(({ info }) => ['button', 'a'].includes(info.tag)).at(-1)!
    const { press, questions } = pressing(app)
    await press(target)
    await press(target)
    expect(await done(app)).toBe('xx')
    expect(questions()).toBe(1)
  })

  it('is on the page as it will be pressed while the person is asked', async () => {
    const app = await open(
      browser,
      page(
        `<button onmouseenter="i.className = 'icon-remove'" onmouseleave="i.className = 'icon-check'"><i id="i" class="icon-check"></i></button>`,
      ),
    )
    const shown: Array<string | null> = []
    const [button] = await app.inventory()
    await pressing(app, async () => shown.push(await app.page.locator('#i').getAttribute('class'))).press(
      button!,
    )
    expect(shown).toEqual(['icon-remove'])
  })

  const row = (more: string) =>
    `<table><tr><th>Name</th><th>Time</th><th>Actions</th></tr><tr id="r"><td>North</td><td id="t">0</td><td id="c"><button onclick="done.textContent += 'x'"><i class="icon-9" style="display: block; width: 20px; height: 20px"></i></button></td></tr></table><p id="done"></p><script>${more}</script>`
  it.each([
    [
      'is there only while the pointer is',
      'const { innerHTML } = c; r.onmouseenter = () => (c.innerHTML = innerHTML); r.onmouseleave = () => (c.innerHTML = "")',
    ],
    ['stands beside a clock', 'setInterval(() => t.textContent++, 50)'],
  ])('is asked about when it %s', async (_, more) => {
    const app = await open(browser, page(row(more)))
    await app.page.mouse.move(600, 600)
    const { x, y, width, height } = (await app.page.locator('#r').boundingBox())!
    await app.page.mouse.move(x + width / 4, y + height / 2)
    const button = (await app.inventory()).find(({ info }) => info.tag === 'button')!
    const { permit, questions } = pressing(app)
    expect(await permit(button)).toBe(true)
    expect(questions()).toBe(1)
    expect(await app.page.locator('button').count()).toBe(1)
  })

  it('is left alone by the pointer while a person has the application', async () => {
    const app = await open(
      browser,
      page(
        `<button onmouseover="done.textContent = 'over'"><i class="icon-9" style="display: block; width: 20px; height: 20px"></i></button><p id="done"></p>`,
      ),
    )
    const [button] = await app.inventory()
    const { control } = Reflect.get(app, 'live') as LiveOptions
    control.takeOver()
    const asked = pressing(app).permit(button!)
    await app.page.waitForTimeout(800)
    expect(await done(app)).toBe('')
    control.resume()
    expect(await asked).toBe(true)
  })

  // The same buttons get other pictures and tasks, as in a list that React or Vue draws without keys.
  const toolbar = (
    event: string,
  ) => `<div role="toolbar" id="bar"></div><input id="f" aria-label="Name"><p id="done"></p><script>
    const draw = names => {
      names.forEach((name, i) => {
        const button = bar.children[i] ?? bar.appendChild(document.createElement('button'))
        if (!button.firstChild) button.innerHTML = '<i style="display: block; width: 20px; height: 20px"></i>'
        button.firstChild.className = 'icon-' + name
        button.onclick = () => (done.textContent = name)
      })
      while (bar.children.length > names.length) bar.lastElementChild.remove()
    }
    draw(['copy', 'pencil', 'trash'])
    ${event} = () => draw(['pencil', 'trash'])</script>`
  const icon = '<i class="icon-pencil" style="display: block; width: 20px; height: 20px"></i>'
  const link = (event: string) =>
    `<a id="l" href="#edit" ${event}="l.href = '#delete'" onclick="done.textContent = l.hash">${icon}</a><p id="done"></p>`
  it.each([
    ['its toolbar is drawn again when the pointer comes', toolbar('bar.onmouseenter')],
    ['its toolbar is drawn again when it is pressed', toolbar('bar.children[1].onmousedown')],
    ['its toolbar is drawn again when a field is left', toolbar('f.onblur')],
    ['its address changes under the pointer', link('onmouseover')],
    ['its address changes when it is pressed', link('onmousedown')],
  ])('is not pressed as another one when %s', async (_, body) => {
    const app = await open(browser, page(body))
    if (body.includes('f.onblur')) await app.page.locator('#f').focus()
    const buttons = (await app.inventory()).filter(({ info }) => ['button', 'a'].includes(info.tag))
    const { press } = pressing(app)
    await expect(press(buttons[1] ?? buttons[0]!)).rejects.toThrow(/changed (?:right )?(?:before|while)/)
    expect(await done(app)).toBe('')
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

it('reads a button without the characters that nobody sees', async () => {
  const labels = {
    '&#8203;': 'unclear',
    '&#xe123;': 'unclear',
    '&#xe123; Delete': 'final',
    'De&shy;lete': 'final',
    'Sub&zwnj;mit': 'final',
    'Delete&#8203;Order': 'final',
    'De&shy;lete&#8203;Order': 'final',
    'De&#8203;lete&#8203;Order': 'unclear',
    'Customer order De&#8203;lete&#8203;Now': 'unclear',
    'Che&#8203;ck&#8203;in': 'unclear',
    'Kun&shy;den&shy;ver&shy;wal&shy;tung': 'none',
    'Can&shy;cel': 'none',
  }
  const page = Object.keys(labels).map(label => `<button>${label}</button>`)
  const app = await open(browser, `data:text/html,<!doctype html>${encodeURIComponent(page.join(''))}`)
  const found = (await app.inventory()).map(({ info }) => info.consequence)
  expect(found).toEqual(Object.values(labels))
})

it('takes a sign that can be clicked for a button without a name', async () => {
  const page = `<label>Customer <input></label> <span style="cursor: pointer">&#xf1f8;</span>
    <table><tr><th>City</th><th>Pick</th></tr><tr><td>Riverton</td><td style="cursor: pointer">&#xf1f8;</td></tr></table>`
  const app = await open(browser, `data:text/html,<!doctype html>${encodeURIComponent(page)}`)
  const found = (await app.inventory()).filter(({ info }) => ['span', 'td'].includes(info.tag))
  expect(found.map(({ info }) => info.consequence)).toEqual(['unclear', 'unclear'])
})

const ACT = '<td style="cursor: pointer">Submit order</td><td>1</td>'
it.each([
  ['a table with a title only', `<tr><th colspan="2">Order</th></tr><tr>${ACT}</tr>`, 'unclear'],
  ['a form', `<tr><th>Next</th>${ACT}</tr>`, 'unclear'],
  ['a list, where it is the name of a record', `<tr><th>Task</th><th>No.</th></tr><tr>${ACT}</tr>`, 'none'],
  [
    'a list with a column without a name',
    `<tr><th>Task</th><th>No.</th><td></td></tr><tr>${ACT}<td></td></tr>`,
    'none',
  ],
])('judges words that can be clicked in %s', async (_, rows, consequence) => {
  const app = await open(
    browser,
    `data:text/html,<!doctype html>${encodeURIComponent(`<table>${rows}</table>`)}`,
  )
  const found = (await app.inventory()).filter(({ info }) => info.tag === 'td')
  expect(found.map(({ info }) => info.consequence)).toEqual([consequence])
})

it('presses a record beside the picture that deletes it, also in a table with a title only', async () => {
  for (const picture of ['<svg width="16" height="16"></svg>', '<img alt="Trash" width="16" height="16">']) {
    const page = `<style>table { width: 600px; table-layout: fixed } td { text-align: center }</style>
      <table><tr><th colspan="3">Attachments</th></tr>
        <tr><td>contract.pdf</td><td title="Trash">${picture}</td><td>2 KB</td></tr></table>
      <script>
        document.querySelector('[title]').addEventListener('click', () => (document.title = 'deleted'))
        document.querySelector('tr + tr').addEventListener('click', () => (document.title ||= 'opened'))
      </script>`
    const app = await open(browser, `data:text/html,<!doctype html>${encodeURIComponent(page)}`)
    const rows = (await app.inventory()).filter(({ info }) => info.tag === 'tr')
    await app.perform(rows.at(-1)!, 'click', null)
    expect(await app.page.title()).toBe('opened')
  }
})

it('asks about a button with a tooltip and a sign that nobody sees', async () => {
  const page = '<button title="Trash">&#8203;<i class="icon-trash"></i></button>'
  const app = await open(browser, `data:text/html,<!doctype html>${encodeURIComponent(page)}`)
  const [button] = await app.inventory()
  expect(button!.info).toMatchObject({ label: 'Trash', consequence: 'unclear' })
  expect(hasOwnName(button!.info)).toBe(false)
})
