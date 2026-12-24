import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterEach, describe, expect, it } from 'vitest'
import { createAssistant, type AiCallRecord } from '../../src/ai/assistant.js'
import { createProvider } from '../../src/ai/index.js'
import type { AiConfig } from '../../src/core/config.js'
import { info, planStep } from './make.js'

interface Seen {
  url: string
  headers: NodeJS.Dict<string | string[]>
  body: Record<string, any> // eslint-disable-line @typescript-eslint/no-explicit-any
}

let server: Server | null = null
afterEach(() => {
  server?.close()
  server = null
})

async function serve(
  answers: Array<{ status?: number; body: unknown }>,
): Promise<{ url: string; seen: Seen[] }> {
  const seen: Seen[] = []
  server = createServer((request, response) => {
    let text = ''
    request.on('data', chunk => (text += String(chunk)))
    request.on('end', () => {
      seen.push({
        url: request.url ?? '',
        headers: request.headers,
        body: JSON.parse(text || '{}') as Seen['body'],
      })
      const { status = 200, body } = answers[Math.min(seen.length, answers.length) - 1]!
      response.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body))
    })
  })
  await new Promise<void>(resolve => server!.listen(0, resolve))
  return { url: `http://localhost:${(server.address() as AddressInfo).port}`, seen }
}

const TEXT = JSON.stringify({ choice: 2, reason: 'same meaning' })
const REPLIES: Record<AiConfig['provider'], (text: string) => unknown> = {
  anthropic: text => ({
    id: 'm',
    type: 'message',
    role: 'assistant',
    model: 'm',
    stop_reason: 'end_turn',
    content: [{ type: 'text', text }],
    usage: { input_tokens: 5, output_tokens: 6 },
  }),
  openai: text => ({
    choices: [{ finish_reason: 'stop', message: { content: text } }],
    usage: { prompt_tokens: 5, completion_tokens: 6 },
  }),
  groq: text => ({
    choices: [{ finish_reason: 'stop', message: { content: text } }],
    usage: { prompt_tokens: 5, completion_tokens: 6 },
  }),
  ollama: text => ({ message: { content: text }, done_reason: 'stop', prompt_eval_count: 5, eval_count: 6 }),
  gemini: text => ({
    candidates: [{ finishReason: 'STOP', content: { parts: [{ text }] } }],
    usageMetadata: { promptTokenCount: 5, candidatesTokenCount: 6 },
  }),
}

function assistantFor(provider: AiConfig['provider'], baseUrl: string) {
  const calls: AiCallRecord[] = []
  const config = { provider, model: 'test-model', apiKeyEnv: 'TEST_KEY', baseUrl, timeoutSeconds: 10 }
  const assistant = createAssistant(
    createProvider(config, { TEST_KEY: 'secret' }),
    new AbortController().signal,
    call => calls.push(call),
  )
  const choose = () => assistant.choose(planStep(), [info(), info({ id: 2, label: 'Create' })], 'Partners')
  return { choose, calls }
}

describe.each(Object.keys(REPLIES) as Array<AiConfig['provider']>)('%s', provider => {
  it('asks for a fixed form and reads the answer and the usage', async () => {
    const { url, seen } = await serve([{ body: REPLIES[provider](TEXT) }])
    const { choose, calls } = assistantFor(provider, url)
    expect(await choose()).toMatchObject({ choice: 2 })
    expect(calls[0]).toMatchObject({ provider, usage: { input: 5, output: 6 } })
    expect(JSON.stringify(seen[0]!.body)).toContain('additionalProperties')
    expect(JSON.stringify(seen[0]!.headers)).toContain('secret')
    expect(JSON.stringify(calls)).not.toContain('secret')
  })

  it('asks once more after an unusable answer, then gives up', async () => {
    const { url, seen } = await serve([{ body: REPLIES[provider]('not json') }])
    await expect(assistantFor(provider, url).choose()).rejects.toThrow('asked form')
    expect(seen).toHaveLength(2)
  })

  it('explains a wrong key without repeating it', async () => {
    const { url } = await serve([{ status: 401, body: { error: { message: 'bad key secret' } } }])
    await expect(assistantFor(provider, url).choose()).rejects.toThrow(/did not accept the key\.$/)
  })
})

describe('settings in a drafted plan', () => {
  const draft = (extras: object[]) => ({
    workflowName: 'Offices',
    questions: [],
    steps: [
      {
        id: 's1',
        source: 'Click New',
        action: 'click',
        label: 'New',
        kind: 'button',
        section: null,
        menuPath: [],
        sampleData: null,
        name: 'Start an office',
        text: 'Click New.',
        optional: false,
        final: false,
      },
    ],
    extras,
  })
  const planWith = async (procedure: string, extras: object[]) => {
    const { url } = await serve([{ body: REPLIES.openai(JSON.stringify(draft(extras))) }])
    const config = {
      provider: 'openai',
      model: 'm',
      apiKeyEnv: 'K',
      baseUrl: url,
      timeoutSeconds: 10,
    } as const
    const provider = createProvider(config, { K: 'secret' })
    const { signal } = new AbortController()
    const style = { highlight: 'highlight', colour: 2 } as const
    return createAssistant(provider, signal, () => undefined, style).plan(procedure, 'Test application')
  }

  it('uses the house style, and what the procedure says on top of it', async () => {
    const plan = await planWith('Click New. It blinks. Offer the video How to approve as "Watch".', [
      { stepId: 's1', setting: 'highlight', value: 'blink' },
      { stepId: 's1', setting: 'button', value: 'Watch > video > How to approve' },
    ])
    expect(plan.questions).toEqual([])
    expect(plan.steps[0]!.settings).toMatchObject({
      highlight: 'blink',
      colour: 2,
      buttons: [{ label: 'Watch', opens: 'video', target: 'How to approve' }],
    })
  })

  it('asks about a rule that is not in the procedure instead of using it', async () => {
    const plan = await planWith('Click New.', [
      { stepId: 's1', setting: 'entry-rule', value: 'User is an admin' },
      { stepId: 's1', setting: 'place', value: 'center' },
      { stepId: 'gone', setting: 'highlight', value: 'blink' },
    ])
    expect(plan.steps[0]!.settings.entryRule).toBeNull()
    expect(plan.questions).toEqual([expect.stringContaining('"User is an admin" is not in your text.')])
  })
})

describe('answers that cannot be used', () => {
  it('takes a number that is not on the list as "not sure"', async () => {
    const { url } = await serve([{ body: REPLIES.openai(JSON.stringify({ choice: 9, reason: '' })) }])
    expect((await assistantFor('openai', url).choose()).choice).toBeNull()
  })

  it('falls back when a model does not enforce schemas', async () => {
    const { url, seen } = await serve([{ status: 400, body: {} }, { body: REPLIES.groq(TEXT) }])
    const { choose } = assistantFor('groq', url)
    expect((await choose()).choice).toBe(2)
    await choose()
    expect(seen.map(({ body }) => body.response_format.type)).toEqual([
      'json_schema',
      'json_object',
      'json_object',
    ])
  })

  it('never uses a refusal or an answer cut short by the schema check', async () => {
    const reply = REPLIES.anthropic(TEXT) as Record<string, unknown>
    const refused = await serve([{ body: { ...reply, stop_reason: 'refusal' } }])
    await expect(assistantFor('anthropic', refused.url).choose()).rejects.toThrow('declined')
    server?.close()
    const broken = await serve([{ body: { ...reply, stop_reason: 'schema_enforcement_failed' } }])
    await expect(assistantFor('anthropic', broken.url).choose()).rejects.toThrow('stopped early')
    expect(broken.seen).toHaveLength(2)
  })
})
