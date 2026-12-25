import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterEach, describe, expect, it } from 'vitest'
import { createAssistant, type AiCallRecord } from '../../src/ai/assistant.js'
import { createProvider } from '../../src/ai/index.js'
import { callJson } from '../../src/ai/provider.js'
import type { AiConfig } from '../../src/core/config.js'
import type { Plan } from '../../src/core/plan.js'
import type { HouseRules } from '../../src/core/rules.js'
import { eventsOf } from '../fixtures/anthropic.js'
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
      const type = isText ? (body.startsWith('<') ? 'text/html' : 'text/event-stream') : 'application/json'
      response.writeHead(status, { 'content-type': type }).end(isText ? body : JSON.stringify(body))
    })
  })
  await new Promise<void>(resolve => server!.listen(0, resolve))
  return { url: `http://localhost:${(server.address() as AddressInfo).port}`, seen }
}

const streamed = (text: string, stopReason?: string): string => eventsOf([text], stopReason).join('')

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

function assistantFor(
  provider: AiConfig['provider'],
  baseUrl: string,
  candidates = [info(), info({ id: 2, label: 'Create' })],
) {
  const calls: AiCallRecord[] = []
  const config = { provider, model: 'test-model', apiKeyEnv: 'TEST_KEY', baseUrl, timeoutSeconds: 10 }
  const assistant = createAssistant(
    createProvider(config, { TEST_KEY: 'secret' }),
    new AbortController().signal,
    call => calls.push(call),
  )
  const choose = () => assistant.choose(planStep(), candidates, 'Partners')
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

  it('asks again when Anthropic breaks off in the middle of its answer', async () => {
    const [start = '', ...rest] = eventsOf([TEXT.slice(0, 9), TEXT.slice(9)])
    const overload = { type: 'error', error: { type: 'overloaded_error', message: 'Overloaded' } }
    const overloaded = `${start}event: error\ndata: ${JSON.stringify(overload)}\n\n`
    const cut = [start, ...rest.slice(0, 2)].join('')
    const beforeTheFirstWord = 'event: ping\ndata: {"type": "ping"}\n\n'
    for (const first of [overloaded, cut, '', beforeTheFirstWord]) {
      const once = await serve([{ body: first }, { body: streamed(TEXT) }])
      expect((await assistantFor('anthropic', once.url).choose()).choice).toBe(2)
      server?.close()
    }
    const lasting = await serve([{ body: overloaded }])
    await expect(assistantFor('anthropic', lasting.url).choose()).rejects.toMatchObject({
      message: 'Anthropic broke off in the middle of its answer.',
      advice: 'Try again in a few minutes.',
    })
    expect(lasting.seen).toHaveLength(3)
  }, 15_000)

  it('asks again when the connection drops in the middle, and not when something else answers', async () => {
    let asked = 0
    const dropping = createServer((_, response) => {
      asked++
      response.writeHead(200, { 'content-type': 'text/event-stream' })
      const begun = asked === 1 ? ': \n\n' : eventsOf([TEXT]).slice(0, 3).join('')
      response.write(begun, () => response.destroy())
    })
    await new Promise<void>(resolve => dropping.listen(0, resolve))
    const url = `http://localhost:${(dropping.address() as AddressInfo).port}`
    await expect(assistantFor('anthropic', url).choose()).rejects.toThrow('broke off')
    expect(asked).toBe(3)
    dropping.close()
    const page = await serve([{ body: '<html>Sign in to the network</html>' }])
    await expect(assistantFor('anthropic', page.url).choose()).rejects.toThrow('not from Anthropic')
    expect(page.seen).toHaveLength(1)
  }, 15_000)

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
        proposedData: null,
        name: 'Start an office',
        text: 'Click New.',
        optional: false,
        final: false,
        extras,
      },
    ],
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
      { setting: 'highlight', value: 'blink' },
      { setting: 'button', value: 'Watch > video > How to approve' },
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
    const extras = [{ setting: 'highlight', value: 'blink' }]
    const plan = await planWith('Click New. It blinks.', extras, rules)
    expect(plan.steps[0]!.settings).toMatchObject({ highlight: 'blink', side: 'TOP', colour: 2 })
    expect(plan.rules).toEqual(rules)
    const { assistant, seen } = await assistantWith(draft([]))
    await assistant.plan('Click New.', 'Test application', rules)
    expect(JSON.stringify(seen)).toContain('- Say please')
    // Settings are carried out by code, so the AI does not need to hear of them.
    expect(JSON.stringify(seen[0]!.body['messages'][1])).not.toContain('focus')
  })

  it('says that a rule is not in the procedure instead of using it', async () => {
    const plan = await planWith('Click New.', [
      { setting: 'entry-rule', value: 'User is an admin' },
      { setting: 'place', value: 'center' },
    ])
    expect(plan.steps[0]!.settings.entryRule).toBeNull()
    expect(plan.questions).toEqual([expect.stringContaining('"User is an admin" is not in your text.')])
  })
})

describe('a plan that is still being written', () => {
  const stepOf = (id: string, extras: object[] = []) => ({
    ...planStep({ id, source: `Click ${id}`, name: `Press ${id}` }),
    extras,
  })
  const answer = JSON.stringify({
    workflowName: 'Offices',
    steps: [stepOf('a', [{ setting: 'highlight', value: 'blink' }]), stepOf('b'), stepOf('c')],
    questions: ['Which {office}?'],
  })
  const pieces = answer.match(/[^]{1,7}/g)!
  const planFrom = async (events: string[], onPart: (plan: Plan) => void) => {
    const { url, seen } = await serve([{ body: events.join('') }])
    const provider = createProvider(
      { provider: 'anthropic', model: 'm', apiKeyEnv: 'K', baseUrl: url, timeoutSeconds: 10 },
      { K: 'secret' },
    )
    const assistant = createAssistant(provider, new AbortController().signal, () => undefined)
    return { seen, plan: assistant.plan('Click a, click b, click c', 'Test', undefined, onPart) }
  }

  it('gives each step as soon as it is complete, with what the text says about it', async () => {
    const parts: Plan[] = []
    const { plan } = await planFrom(eventsOf(pieces), part => parts.push(part))
    const whole = await plan
    expect(parts.map(({ steps }) => steps.map(({ id }) => id).join(''))).toEqual(['a', 'ab', 'abc'])
    expect(parts[0]!.steps[0]!.settings.highlight).toBe('blink')
    expect(parts.at(-1)!.steps).toEqual(whole.steps)
    expect(whole.questions).toEqual(['Which {office}?'])
  })

  it('does not ask for another plan once steps of this one are in use', async () => {
    const half = pieces.slice(0, Math.ceil(pieces.length * 0.6))
    const parts: Plan[] = []
    const { seen, plan } = await planFrom(eventsOf(half, 'max_tokens'), part => parts.push(part))
    await expect(plan).rejects.toThrow('stopped early')
    expect(parts.length).toBeGreaterThan(0)
    expect(seen).toHaveLength(1)
    const cut = await planFrom(eventsOf(half).slice(0, -3), () => undefined)
    await expect(cut.plan).rejects.toThrow('broke off')
    expect(cut.seen).toHaveLength(1)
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

it('is not told the title of the page, which often is the name of a record', async () => {
  const { url, seen } = await serve([{ body: REPLIES.openai(TEXT) }])
  const { choose } = assistantFor('openai', url, [
    info({ section: 'Contacts in Example Bikes', sectionForAi: 'Contacts' }),
    info({ id: 2, section: 'Example Bikes' }),
  ])
  await choose()
  expect(JSON.stringify(seen[0]!.body)).toContain('in Contacts')
  expect(JSON.stringify(seen[0]!.body)).not.toContain('Example Bikes')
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
