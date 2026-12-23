import { afterEach, describe, expect, it } from 'vitest'
import { startPanel, type Panel, type PanelState } from '../../src/panel/server.js'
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
    expect(
      (await fetch(panel.url.replace('127.0.0.1', 'localhost')).catch(() => ({ status: 403 }))).status,
    ).toBe(403)
  })

  it('can be opened once without its key', async () => {
    panel = await startPanel()
    expect(panel.openingUrl).not.toContain(new URL(panel.url).searchParams.get('key'))
    expect((await fetch(panel.openingUrl)).status).toBe(200)
    expect((await fetch(panel.openingUrl)).status).toBe(403)
  })

  it('does not start a plan that is not ready', async () => {
    panel = await startPanel()
    const plan = { workflowName: 'W', questions: ['Which site?'], steps: [planStep()] }
    let approved = false
    const waiting = panel.approve(plan, 'Click New').then(result => ((approved = true), result))
    await post(panel, '/api/plan', { plan, approve: true })
    expect(approved).toBe(false)
    await post(panel, '/api/plan', { plan: { ...plan, questions: [] }, approve: true })
    expect((await waiting).questions).toEqual([])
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
    open.finish('Done', '')
    expect((await stateOf(open)).hasPicture).toBe(false)
  })

  it('reads a dropped file, and only the kinds it knows', async () => {
    panel = await startPanel()
    const data = Buffer.from('1. Click New\n2. Enter the name').toString('base64')
    expect(await (await post(panel, '/api/file', { name: 'steps.md', data })).json()).toEqual({
      text: '1. Click New\n2. Enter the name',
    })
    expect((await post(panel, '/api/file', { name: 'steps.exe', data })).status).toBe(400)
  })

  it('takes a wish in place of a procedure', async () => {
    panel = await startPanel()
    const request = panel.request()
    expect((await post(panel, '/api/wish', { text: 'partner' })).status).toBe(400)
    await post(panel, '/api/wish', { text: 'show how to create a partner' })
    expect(await request).toEqual({ basis: 'wish', text: 'show how to create a partner' })
  })
})
