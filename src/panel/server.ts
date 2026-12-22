import { randomBytes, timingSafeEqual } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import type { StepRecord } from '../core/ledger.js'
import { PlanSchema, reviewPlan, type Plan, type PlanProblem } from '../core/plan.js'
import { cleanProcedure } from '../core/procedure.js'
import { AuthoringError, StoppedError } from '../core/types.js'
import type { Human, HumanQuestion } from '../orchestrator/human.js'
import type { RunListener } from '../orchestrator/state.js'

export interface PanelState {
  stage: 'procedure' | 'planning' | 'plan' | 'running' | 'done'
  phase: string
  procedure: string
  plan: Plan | null
  problems: PlanProblem[]
  records: StepRecord[]
  messages: string[]
  question: (HumanQuestion & { number: number }) | null
  headline: string | null
}

export interface Panel extends Human {
  readonly url: string
  /** Works once and briefly. A command line can be read by others on this computer, so the key stays off it. */
  readonly openingUrl: string
  readonly listener: RunListener
  /** Aborted by the Stop button. */
  readonly signal: AbortSignal
  procedure(): Promise<string>
  planning(procedure: string): void
  approve(plan: Plan, procedure: string): Promise<Plan>
  /** Shows a run that goes on. Its plan was approved when it began. */
  resume(plan: Plan, procedure: string): void
  finish(headline: string, reportHtml: string): void
  fail(message: string): void
  close(): Promise<void>
}

const MAX_BODY = 1_000_000
const ASSETS: Record<string, [string, string]> = {
  '/': ['index.html', 'text/html'],
  '/panel.js': ['panel.js', 'text/javascript'],
  '/panel.css': ['panel.css', 'text/css'],
}
const same = (given: string | null, wanted: string | null): boolean => {
  if (given === null || wanted === null) return false
  const [a, b] = [Buffer.from(given), Buffer.from(wanted)]
  return a.length === b.length && timingSafeEqual(a, b)
}
const asset = (name: string): Buffer => readFileSync(new URL(`assets/${name}`, import.meta.url))

async function readBody(request: IncomingMessage): Promise<unknown> {
  let text = ''
  for await (const chunk of request) {
    text += String(chunk)
    if (text.length > MAX_BODY) throw new AuthoringError('That is too long.')
  }
  try {
    return JSON.parse(text || '{}')
  } catch {
    throw new AuthoringError('That could not be read.')
  }
}

/** The run panel. It listens on this computer only, and every request needs the key in its address. */
export async function startPanel(): Promise<Panel> {
  const key = randomBytes(24).toString('hex')
  let ticket: string | null = randomBytes(24).toString('hex')
  const opening = ticket
  const expiry = setTimeout(() => (ticket = null), 60_000)
  expiry.unref()
  const stopper = new AbortController()
  const watchers = new Set<ServerResponse>()
  const state: PanelState = {
    stage: 'procedure',
    phase: '',
    procedure: '',
    plan: null,
    problems: [],
    records: [],
    messages: [],
    question: null,
    headline: null,
  }
  let report = ''
  let questions = 0
  let answerQuestion: ((id: string) => void) | null = null
  let giveProcedure: ((text: string) => void) | null = null
  let givePlan: ((plan: Plan) => void) | null = null

  const change = (changes: Partial<PanelState> = {}): void => {
    Object.assign(state, changes)
    const message = `data: ${JSON.stringify(state)}\n\n`
    for (const watcher of watchers) watcher.write(message)
  }

  const actions: Record<string, (body: Record<string, unknown>) => void> = {
    '/api/procedure': ({ text }) => {
      if (state.stage !== 'procedure') return
      giveProcedure?.(cleanProcedure(typeof text === 'string' ? text : ''))
    },
    '/api/plan': ({ plan, approve }) => {
      if (state.stage !== 'plan') return
      const parsed = PlanSchema.safeParse(plan)
      if (!parsed.success) {
        const [issue] = parsed.error.issues
        throw new AuthoringError(
          `The plan is not complete: ${issue?.path.join(' ') ?? ''} ${issue?.message ?? ''}`,
        )
      }
      const problems = reviewPlan(parsed.data, state.procedure)
      change({ plan: parsed.data, problems })
      if (approve === true && !problems.some(({ blocking }) => blocking)) givePlan?.(parsed.data)
    },
    '/api/answer': ({ number, option }) => {
      const { question } = state
      if (question?.number !== number || !question?.options.some(({ id }) => id === option)) return
      answerQuestion?.(option as string)
    },
    '/api/stop': () => stopper.abort(),
  }

  const allowed = (request: IncomingMessage, url: URL): boolean => {
    const { port } = server.address() as AddressInfo
    // A page of another site can reach this port, but not with this host name and this key.
    if (request.headers.host !== `127.0.0.1:${port}`) return false
    return url.pathname === '/open'
      ? same(url.searchParams.get('ticket'), ticket)
      : same(url.searchParams.get('key'), key)
  }

  const serve = async (request: IncomingMessage, response: ServerResponse): Promise<void> => {
    const url = new URL(request.url ?? '/', 'http://127.0.0.1')
    response.setHeader(
      'content-security-policy',
      "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; connect-src 'self'; frame-ancestors 'none'",
    )
    response.setHeader('referrer-policy', 'no-referrer')
    response.setHeader('cache-control', 'no-store')
    if (!allowed(request, url))
      return void response.writeHead(403).end('Open the panel with the full address shown in the terminal.')
    if (url.pathname === '/open') {
      ticket = null
      return void response.writeHead(302, { location: `/?key=${key}` }).end()
    }
    if (request.method === 'GET' && url.pathname === '/api/events') {
      response.writeHead(200, { 'content-type': 'text/event-stream' })
      response.write(`data: ${JSON.stringify(state)}\n\n`)
      watchers.add(response)
      request.on('close', () => watchers.delete(response))
      return
    }
    if (request.method === 'GET' && url.pathname === '/report') {
      return void response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end(report)
    }
    const file = request.method === 'GET' ? ASSETS[url.pathname] : undefined
    if (file) {
      let content = asset(file[0]).toString('utf8')
      if (file[0] === 'index.html') content = content.replaceAll('{{key}}', key)
      return void response.writeHead(200, { 'content-type': `${file[1]}; charset=utf-8` }).end(content)
    }
    const action = request.method === 'POST' ? actions[url.pathname] : undefined
    if (!action) return void response.writeHead(404).end()
    try {
      action((await readBody(request)) as Record<string, unknown>)
      response.writeHead(204).end()
    } catch (error) {
      const message =
        error instanceof AuthoringError
          ? [error.message, error.advice].filter(Boolean).join(' ')
          : 'Something went wrong.'
      response.writeHead(400, { 'content-type': 'text/plain; charset=utf-8' }).end(message)
    }
  }

  const server = createServer((request, response) => {
    serve(request, response).catch(() => response.headersSent || response.writeHead(500).end())
  })
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', resolve)
  })

  const waitFor = <T>(
    set: (give: ((value: T) => void) | null) => void,
    signal = stopper.signal,
  ): Promise<T> =>
    new Promise((resolve, reject) => {
      const end = () => {
        signal.removeEventListener('abort', stop)
        set(null)
      }
      const stop = () => {
        end()
        reject(new StoppedError())
      }
      if (signal.aborted) return stop()
      signal.addEventListener('abort', stop, { once: true })
      set(value => {
        end()
        resolve(value)
      })
    })

  return {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/?key=${key}`,
    openingUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}/open?ticket=${opening}`,
    signal: stopper.signal,
    listener: {
      phase: phase => change({ phase }),
      step: record => {
        const others = state.records.filter(({ stepId }) => stepId !== record.stepId)
        change({ records: [...others, structuredClone(record)] })
      },
    },
    tell: text => change({ messages: [...state.messages.slice(-19), text] }),
    async ask(question, signal) {
      change({ question: { ...question, number: ++questions } })
      try {
        return await waitFor<string>(give => (answerQuestion = give), signal)
      } finally {
        change({ question: null })
      }
    },
    async procedure() {
      change({ stage: 'procedure' })
      return waitFor<string>(give => (giveProcedure = give))
    },
    planning: procedure => change({ stage: 'planning', procedure }),
    async approve(plan, procedure) {
      change({ stage: 'plan', plan, procedure, problems: reviewPlan(plan, procedure) })
      const approved = await waitFor<Plan>(give => (givePlan = give))
      change({ stage: 'running' })
      return approved
    },
    resume: (plan, procedure) => change({ stage: 'running', plan, procedure }),
    finish(headline, reportHtml) {
      report = reportHtml
      change({ stage: 'done', headline, phase: '' })
    },
    fail: message => change({ stage: 'done', headline: message, phase: '' }),
    close: () =>
      new Promise(resolve => {
        for (const watcher of watchers) watcher.end()
        server.closeAllConnections()
        server.close(() => resolve())
      }),
  }
}
