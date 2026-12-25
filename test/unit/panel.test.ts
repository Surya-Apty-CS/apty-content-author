import { get, request } from 'node:http'
import { connect } from 'node:net'
import { afterEach, describe, expect, it } from 'vitest'
import { startPanel, type Panel } from '../../src/panel/server.js'
import type { PanelState } from '../../src/panel/state.js'
import { planStep } from './make.js'

let panel: Panel | null = null
afterEach(async () => {
  await panel?.close()
  panel = null
})

const post = (open: Panel, path: string, body: unknown = {}) => {
  const url = new URL(open.url)
  url.pathname = path
  return fetch(url, { method: 'POST', body: JSON.stringify(body) })
}

describe('panel', () => {
  it('needs its key', async () => {
    panel = await startPanel()
    expect((await fetch(new URL('/', panel.url))).status).toBe(403)
    expect((await fetch(panel.url)).status).toBe(200)
    // Another site can point its own name at this computer. The browser then sends that name along.
    const { port, pathname, search } = new URL(panel.url)
    const status = await new Promise(resolve =>
      get(
        { host: '127.0.0.1', port, path: pathname + search, headers: { host: `evil.test:${port}` } },
        answer => {
          answer.resume()
          resolve(answer.statusCode)
        },
      ),
    )
    expect(status).toBe(403)
  })

  it('can be opened once without its key', async () => {
    const errors: unknown[] = []
    panel = await startPanel({ onError: error => errors.push(error) })
    expect(panel.openingUrl).not.toContain(new URL(panel.url).searchParams.get('key'))
    expect((await fetch(panel.openingUrl)).status).toBe(200)
    expect(errors).toEqual([])
    expect((await fetch(panel.openingUrl)).status).toBe(403)
    expect(String(errors)).toContain('used twice')
  })

  it('does not start a plan that is not ready', async () => {
    panel = await startPanel()
    const plan = { workflowName: 'W', questions: ['Which site?'], steps: [planStep()] }
    let approved = false
    const waiting = panel.approve(plan, 'Click New').then(result => ((approved = true), result))
    expect(await (await post(panel, '/api/approve', { plan })).json()).toMatchObject({
      problems: [{ problem: 'Which site?', blocking: true }],
    })
    expect(approved).toBe(false)
    await post(panel, '/api/approve', { plan: { ...plan, questions: [] } })
    expect((await waiting).questions).toEqual([])
  })

  it('checks a plan that is still being changed without taking it over', async () => {
    panel = await startPanel()
    const plan = { workflowName: 'W', questions: [], steps: [planStep()] }
    void panel.approve(plan, 'Click New').catch(() => undefined)
    const steps = [planStep({ action: 'type', label: 'Name' })]
    const answer = await post(panel, '/api/check', { plan: { ...plan, steps } })
    const { problems } = (await answer.json()) as { problems: Array<{ stepId: string }> }
    expect(problems.map(({ stepId }) => stepId)).toContain('s1')
    expect(await stateOf(panel)).toMatchObject({ stage: 'plan', plan, problems: [] })
    const incomplete = await post(panel, '/api/check', { plan: { ...plan, workflowName: '' } })
    expect([incomplete.status, await incomplete.text()]).toEqual([
      400,
      'The plan is not complete. The workflow needs a name.',
    ])
  })

  it('says that a document is too long, also when it is far too long', async () => {
    panel = await startPanel()
    const answer = await post(panel, '/api/file', { name: 'a.txt', data: 'A'.repeat(24_000_000) })
    expect([answer.status, await answer.text()]).toEqual([413, 'That is too long.'])
  })

  it('hides from the page what nobody expected, and tells the terminal', async () => {
    const seen: unknown[] = []
    panel = await startPanel({ onError: error => seen.push(error) })
    panel.resume({ workflowName: 'W', questions: [], steps: [planStep()] }, 'Click New')
    const broken = new TypeError('secret detail')
    panel.converse(() => Promise.reject(broken), true)
    const answer = await post(panel, '/api/say', { text: 'x' })
    expect(answer.status).toBe(500)
    expect(await answer.text()).not.toContain('secret detail')
    expect(seen).toEqual([broken])
  })

  it('takes only an offered answer to the current question, and stops at once', async () => {
    panel = await startPanel()
    const question = { stepId: null, title: 'T', detail: '', options: [{ id: 'a', label: 'A' }] }
    const answer = panel.ask(question, panel.signal)
    await post(panel, '/api/answer', { number: 1, option: 'other' })
    await post(panel, '/api/answer', { number: 9, option: 'a' })
    await post(panel, '/api/answer', { number: 1, option: 'a' })
    expect(await answer).toBe('a')
    const second = panel.ask(question, panel.signal)
    const stopped = expect(second).rejects.toThrow('stopped')
    await post(panel, '/api/stop')
    await stopped
    expect(panel.signal.aborted).toBe(true)
  })
})

const stateOf = async (open: Panel): Promise<PanelState> => {
  const url = new URL(open.url)
  url.pathname = '/api/events'
  const response = await fetch(url)
  const reader = response.body!.getReader()
  const { value } = await reader.read()
  await reader.cancel()
  return JSON.parse(new TextDecoder().decode(value).replace(/^data: /, '')) as PanelState
}

describe('live panel', () => {
  const running = async (): Promise<Panel> => {
    panel = await startPanel()
    panel.resume({ workflowName: 'W', questions: [], steps: [planStep()] }, 'Click New')
    return panel
  }

  it('protects every new address with the key as well', async () => {
    const open = await running()
    for (const path of ['/picture', '/api/say', '/api/pause', '/api/resume', '/api/speed', '/api/wish']) {
      const url = new URL(path, open.url)
      expect((await fetch(url, path === '/picture' ? {} : { method: 'POST', body: '{}' })).status).toBe(403)
    }
    expect(open.control.mode).toBe('running')
  })

  it('pauses, goes on and changes speed', async () => {
    const open = await running()
    await post(open, '/api/pause')
    expect(open.control.mode).toBe('paused')
    await post(open, '/api/resume')
    expect(open.control.mode).toBe('running')
    await post(open, '/api/speed', { speed: 'watch' })
    await post(open, '/api/speed', { speed: 'warp' })
    expect(open.speed()).toBe('watch')
  })

  it('passes on what is typed, and shows both sides', async () => {
    const open = await running()
    expect(await (await post(open, '/api/say', { text: 'pause' })).json()).toMatchObject({
      understood: false,
    })
    open.converse(async text => ({ understood: true, text: `Heard: ${text}` }), true)
    await post(open, '/api/say', { text: 'use Partner name' })
    await post(open, '/api/say', { text: '   ' })
    expect((await stateOf(open)).lines.slice(-2)).toMatchObject([
      { from: 'person', text: 'use Partner name' },
      { from: 'tool', text: 'Heard: use Partner name' },
    ])
  })

  it('takes a text along with an answer only when one was asked for', async () => {
    const open = await running()
    const question = { stepId: null, title: 'T', detail: '', options: [{ id: 'add', label: 'Add' }] }
    const withText = open.ask({ ...question, input: { label: 'Value', value: '' } }, open.signal)
    await post(open, '/api/answer', { number: 1, option: 'add', text: 'XX' })
    expect(await withText).toEqual({ option: 'add', text: 'XX' })
    const without = open.ask(question, open.signal)
    await post(open, '/api/answer', { number: 2, option: 'add', text: 'XX' })
    expect(await without).toBe('add')
  })

  it('takes a question back when something typed makes it pointless', async () => {
    const open = await running()
    const heard = new AbortController()
    const answer = open.ask(
      { stepId: null, title: 'T', detail: '', options: [{ id: 'a', label: 'A' }] },
      AbortSignal.any([open.signal, heard.signal]),
    )
    heard.abort()
    await expect(answer).rejects.toThrow('stopped')
    expect((await stateOf(open)).question).toBeNull()
    expect(open.signal.aborted).toBe(false)
  })

  it('serves only the last picture, waits for the next one, and forgets it at the end', async () => {
    const open = await running()
    const url = new URL(open.url)
    url.pathname = '/picture'
    open.picture(Buffer.from('one'))
    open.picture(Buffer.from('two'))
    const first = await fetch(url)
    expect([first.headers.get('x-picture'), await first.text()]).toEqual(['2', 'two'])
    url.searchParams.set('after', '2')
    const next = fetch(url)
    setTimeout(() => open.picture(Buffer.from('three')), 50)
    expect(await (await next).text()).toBe('three')
    open.finish({ headline: 'Done', problem: null, advice: null, hasDraft: true }, '')
    expect((await stateOf(open)).hasPicture).toBe(false)
    // The browser stays open for a while, and goes on sending.
    open.picture(Buffer.from('after the end'))
    expect((await stateOf(open)).hasPicture).toBe(false)
  })

  it('tells only what has changed, once for everything that changed together', async () => {
    const open = await running()
    const url = new URL('/api/events', open.url)
    url.search = new URL(open.url).search
    const reader = (await fetch(url)).body!.getReader()
    const next = async () =>
      JSON.parse(new TextDecoder().decode((await reader.read()).value).replace(/^data: /, '')) as object
    expect(Object.keys(await next())).toContain('procedure')
    open.listener.phase('Saving')
    open.tell('One')
    open.tell('Two')
    const told = await next()
    expect(Object.keys(told).toSorted()).toEqual(['lines', 'phase'])
    expect(told).toMatchObject({ phase: 'Saving', lines: [{ text: 'One' }, { text: 'Two' }] })
    await reader.cancel()
  })

  it('does not pile up messages for a page that has stopped reading', async () => {
    const open = await running()
    const { hostname, port, search } = new URL(open.url)
    const page = connect(Number(port), hostname)
    try {
      await new Promise<void>(resolve => page.once('connect', resolve))
      page.write(`GET /api/events${search} HTTP/1.1\r\nhost: 127.0.0.1:${port}\r\n\r\n`)
      await new Promise(resolve => page.once('data', resolve))
      page.pause()
      const before = process.memoryUsage().rss
      const long = 'x'.repeat(4_000)
      for (let i = 0; i < 1_000; i++) {
        open.tell(`${i} ${long}`)
        await new Promise(resolve => setImmediate(resolve))
      }
      // Every message holds 200 lines, which would come to 800 MB in all.
      expect(process.memoryUsage().rss - before).toBeLessThan(300_000_000)
    } finally {
      page.destroy()
    }
  })

  it('reads a letter that arrives in two parts', async () => {
    panel = await startPanel()
    const waiting = panel.request()
    const url = new URL(panel.url)
    url.pathname = '/api/procedure'
    const body = Buffer.from(JSON.stringify({ text: '1. Klicken Sie auf Übernehmen' }))
    const cut = body.indexOf(Buffer.from('Ü')) + 1
    const sending = request(url, { method: 'POST' }, answer => answer.resume())
    sending.write(body.subarray(0, cut))
    setTimeout(() => sending.end(body.subarray(cut)), 100)
    expect((await waiting).text).toBe('1. Klicken Sie auf Übernehmen')
  })

  it('reads a dropped file, and says so when it cannot', async () => {
    panel = await startPanel()
    const data = Buffer.from('1. Click New\n2. Enter the name').toString('base64')
    expect(await (await post(panel, '/api/file', { name: 'steps.md', data })).json()).toEqual({
      text: '1. Click New\n2. Enter the name',
    })
    const program = Buffer.from([0x4d, 0x5a, 0x90, 0]).toString('base64')
    const refused = await post(panel, '/api/file', { name: 'steps.exe', data: program })
    expect([refused.status, await refused.text()]).toEqual([400, expect.stringContaining('cannot be read')])
  })

  it('takes a wish in place of a procedure', async () => {
    panel = await startPanel()
    const request = panel.request()
    expect((await post(panel, '/api/wish', { text: 'partner' })).status).toBe(400)
    await post(panel, '/api/wish', { text: 'show how to create a partner', check: 'yes' })
    expect(await request).toEqual({ basis: 'wish', text: 'show how to create a partner', check: false })
  })
})
