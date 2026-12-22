import { afterEach, describe, expect, it } from 'vitest'
import { startPanel, type Panel } from '../../src/panel/server.js'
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
