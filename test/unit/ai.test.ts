import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterEach, describe, expect, it } from 'vitest'
import { createAssistant, type AiCallRecord } from '../../src/ai/assistant.js'
import { createProvider } from '../../src/ai/index.js'
import { callJson } from '../../src/ai/provider.js'
import type { AiConfig } from '../../src/core/config.js'
import type { HouseRules } from '../../src/core/rules.js'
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
      const isText = typeof body === 'string'
      response
        .writeHead(status, { 'content-type': isText ? 'text/event-stream' : 'application/json' })
        .end(isText ? body : JSON.stringify(body))
    })
  })
  await new Promise<void>(resolve => server!.listen(0, resolve))
  return { url: `http://localhost:${(server.address() as AddressInfo).port}`, seen }
}

/** An answer as Anthropic sends it, piece by piece. */
const streamed = (text: string, stopReason = 'end_turn'): string => {
  const message = {
    id: 'm',
    type: 'message',
    role: 'assistant',
    model: 'm',
    stop_reason: null,
    stop_sequence: null,
    content: [],
    usage: { input_tokens: 5, output_tokens: 0 },
  }
  return [
    { type: 'message_start', message },
    { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
    { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text } },
    { type: 'content_block_stop', index: 0 },
    {
      type: 'message_delta',
      delta: { stop_reason: stopReason, stop_sequence: null },
      usage: { output_tokens: 6 },
    },
    { type: 'message_stop' },
  ]
    .map(event => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`)
    .join('')
}

const TEXT = JSON.stringify({ choice: 2, reason: 'same meaning' })
const REPLIES: Record<AiConfig['provider'], (text: string) => unknown> = {
  anthropic: text => streamed(text),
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
    // The same question would get the same answer, so the second one says what was wrong.
    expect(JSON.stringify(seen[1]!.body)).toContain('could not be used')
  })

  it('explains a wrong key without repeating it', async () => {
    const { url } = await serve([{ status: 401, body: { error: { message: 'bad key secret' } } }])
    await expect(assistantFor(provider, url).choose()).rejects.toThrow(/did not accept the key\.$/)
  })

  it('says what helps after a refusal, without the text that came with it', async () => {
    const { url } = await serve([{ status: 400, body: { error: { message: 'no credit for: Click New' } } }])
    const failed = await assistantFor(provider, url)
      .choose()
      .catch((error: unknown) => error)
    expect(failed).toMatchObject({
      message: expect.stringContaining('refused the request (error 400)') as string,
      advice: expect.stringContaining('no credit left') as string,
    })
    expect(String(failed)).not.toContain('Click New')
  })
})

describe('the way to a provider', () => {
  it('uses the key that the settings name, or none at all', () => {
    const config = {
      provider: 'anthropic' as const,
      model: 'm',
      apiKeyEnv: 'MISPELT',
      baseUrl: null,
      timeoutSeconds: 10,
    }
    expect(() => createProvider(config, { ANTHROPIC_API_KEY: 'another one' })).toThrow('MISPELT')
  })

  it('says so when something else answers, and why nothing answers', async () => {
    const { url } = await serve([{ body: '<html>Sign in to the network</html>' }])
    await expect(assistantFor('openai', url).choose()).rejects.toThrow('not from')
    await new Promise(resolve => server!.close(resolve))
    const closed = { url, provider: 'Test', timeout: 1_000 }
    await expect(callJson({ ...closed, signal: new AbortController().signal })).rejects.toThrow(
      /cannot be reached \(\w+\)/,
    )
  })

  it.each(['gemini', 'anthropic'] as const)(
    'does not take a key along to another place: %s',
    async provider => {
      const elsewhere = await serve([{ body: {} }])
      const first = server!
      const redirecting = createServer((_, response) =>
        response.writeHead(307, { location: elsewhere.url }).end(),
      )
      await new Promise<void>(resolve => redirecting.listen(0, resolve))
      try {
        const url = `http://localhost:${(redirecting.address() as AddressInfo).port}`
        await expect(assistantFor(provider, url).choose()).rejects.toThrow('cannot be reached')
        expect(elsewhere.seen).toEqual([])
      } finally {
        redirecting.close()
        first.closeAllConnections()
      }
    },
  )

  it('does not make a person wait again for what took too long', async () => {
    let asked = 0
    const silent = createServer(() => void asked++)
    await new Promise<void>(resolve => silent.listen(0, resolve))
    try {
      const url = `http://localhost:${(silent.address() as AddressInfo).port}`
      const call = callJson({ url, provider: 'Test', timeout: 300, signal: new AbortController().signal })
      await expect(call).rejects.toThrow('Test took too long.')
      expect(asked).toBe(1)
    } finally {
      silent.closeAllConnections()
      silent.close()
    }
  })

  it('stops at once while it waits for another try', async () => {
    const { url } = await serve([{ status: 503, body: {} }])
    const stopper = new AbortController()
    const started = Date.now()
    const call = callJson({ url, provider: 'Test', timeout: 5_000, signal: stopper.signal })
    setTimeout(() => stopper.abort(), 200)
    await expect(call).rejects.toThrow()
    expect(Date.now() - started).toBeLessThan(900)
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
  const assistantWith = async (answer: object) => {
    const { url, seen } = await serve([{ body: REPLIES.openai(JSON.stringify(answer)) }])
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
    return { seen, assistant: createAssistant(provider, signal, () => undefined, style) }
  }
  const planWith = async (procedure: string, extras: object[], rules?: HouseRules) => {
    const { assistant } = await assistantWith(draft(extras))
    return assistant.plan(procedure, 'Test application', rules)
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

  it('follows the rules for every step, but not against what the procedure says about one', async () => {
    const every = { line: 'x', kinds: [], actions: [], label: null, position: 'any' as const }
    const rules: HouseRules = {
      settings: [
        { ...every, setting: 'highlight', value: 'focus' },
        { ...every, setting: 'side', value: 'top' },
      ],
      wording: ['Say please'],
      unused: [],
    }
    const extras = [{ stepId: 's1', setting: 'highlight', value: 'blink' }]
    const plan = await planWith('Click New. It blinks.', extras, rules)
    expect(plan.steps[0]!.settings).toMatchObject({ highlight: 'blink', side: 'TOP', colour: 2 })
    expect(plan.rules).toEqual(rules)
    const { assistant, seen } = await assistantWith(draft([]))
    await assistant.plan('Click New.', 'Test application', rules)
    expect(JSON.stringify(seen)).toContain('- Say please')
    // Settings are carried out by code, so the AI does not need to hear of them.
    expect(JSON.stringify(seen[0]!.body['messages'][1])).not.toContain('focus')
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

describe('rules for every step', () => {
  const entry = (line: number, kind: string, changes: object = {}) => ({
    line,
    kind,
    kinds: [],
    actions: [],
    label: null,
    position: 'any',
    setting: null,
    value: null,
    reason: null,
    ...changes,
  })
  const read = async (lines: string[], rules: object[]) => {
    const { url } = await serve([{ body: REPLIES.openai(JSON.stringify({ rules })) }])
    const config = {
      provider: 'openai',
      model: 'm',
      apiKeyEnv: 'K',
      baseUrl: url,
      timeoutSeconds: 10,
    } as const
    const provider = createProvider(config, { K: 'secret' })
    return createAssistant(provider, new AbortController().signal, () => undefined).readRules!(lines)
  }

  it('account for every line, and keep only what can really be set', async () => {
    const lines = [
      'Each step is highlighted and buttons go on with the click',
      'Say please',
      'Highlight in pink',
      'The help button opens our video',
      'Start with a welcome message',
      'Something else',
    ]
    const { settings, wording, unused } = await read(lines, [
      entry(1, 'setting', { setting: 'highlight', value: 'highlight' }),
      entry(1, 'setting', { setting: 'advance', value: 'click', kinds: ['button'] }),
      entry(2, 'wording'),
      entry(3, 'setting', { setting: 'colour', value: 'pink' }),
      entry(4, 'setting', { setting: 'button', value: 'Help > video > How to start' }),
      entry(5, 'not-possible', { reason: 'A rule cannot add steps.' }),
      entry(99, 'wording'),
    ])
    expect(settings.map(({ line, setting, kinds }) => [line, setting, kinds])).toEqual([
      [lines[0], 'highlight', []],
      [lines[0], 'advance', ['button']],
    ])
    expect(wording).toEqual(['Say please'])
    expect(unused.map(({ line, why }) => [line, why])).toEqual([
      [lines[2], expect.stringContaining('1 to 5')],
      [lines[3], expect.stringContaining('"How to start" is not in this line.')],
      [lines[4], 'A rule cannot add steps.'],
      [lines[5], expect.stringContaining('not understood')],
    ])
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
    const refused = await serve([{ body: streamed(TEXT, 'refusal') }])
    await expect(assistantFor('anthropic', refused.url).choose()).rejects.toThrow('declined')
    server?.close()
    const broken = await serve([{ body: streamed(TEXT, 'schema_enforcement_failed') }])
    await expect(assistantFor('anthropic', broken.url).choose()).rejects.toThrow('stopped early')
    expect(broken.seen).toHaveLength(2)
  })
})
