import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import type { Browser } from 'playwright'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { AppDriver } from '../../src/app/driver.js'
import type { ElementInfo } from '../../src/core/types.js'
import { frameUrl } from '../../src/app/frames.js'
import { hostOf } from '../../src/policy/gate.js'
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
