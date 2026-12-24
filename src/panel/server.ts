import { randomBytes, timingSafeEqual } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { RunControl } from '../core/control.js'
import type { StepRecord } from '../core/ledger.js'
import { SPEEDS, type Box, type LiveEvent, type RunMode, type Speed } from '../core/live.js'
import { PlanSchema, reviewPlan, type Plan, type PlanProblem } from '../core/plan.js'
import { cleanProcedure, cleanWish, procedureIn } from '../core/procedure.js'
import { DOCUMENTS } from '../documents/index.js'
import { explainRules, withOwn, type ReadLine } from '../core/rules.js'
import { AuthoringError, StoppedError } from '../core/types.js'
import type { Reply } from '../orchestrator/corrections.js'
import type { RulesDesk } from '../orchestrator/house-rules.js'
import type { Human, HumanAnswer, HumanQuestion } from '../orchestrator/human.js'
import type { RunListener } from '../orchestrator/state.js'

/** One line of what was done, said or decided, as it is read from top to bottom. */
export interface Line {
  number: number
  from: 'tool' | 'person'
  text: string
  why?: string
  tone?: 'good' | 'warn'
}

/** What a workflow is made from. */
export interface Request {
  basis: 'procedure' | 'wish'
  text: string
}

export interface PanelState {
  stage: 'procedure' | 'planning' | 'plan' | 'running' | 'done'
  basis: Request['basis']
  phase: string
  /** The endings of files that can be opened. */
  documents: readonly string[]
  procedure: string
  /** The person's rules for every step, and how each line was understood. Null while nobody has read them. */
  rules: { text: string; read: ReadLine[] | null }
  plan: Plan | null
  problems: PlanProblem[]
  records: StepRecord[]
  lines: Line[]
  /** The step being worked on. */
  currentId: string | null
  mode: RunMode
  reason: string
  speed: Speed
  /** Whether there is a live picture, and what is pointed at on it. */
  hasPicture: boolean
  /** Whether the pointer has to be drawn on the picture, because it is not on the page. */
  drawsPointer: boolean
  target: Box | null
  /** Whether typed corrections are understood, not only the four commands. */
  understands: boolean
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
  readonly control: RunControl
  speed(): Speed
  /** Who answers what a person types while the run goes on. */
  converse(say: (text: string) => Promise<Reply>, understands: boolean): void
  /** Who keeps and reads the person's rules. */
  offerRules(desk: RulesDesk): void
  /** The application's window as it is now. Only the last one is kept, and only in memory. */
  picture(jpeg: Buffer): void
  request(): Promise<Request>
  planning(request: Request): void
  approve(plan: Plan, procedure: string): Promise<Plan>
  /** Shows a run that goes on. Its plan was approved when it began. */
  resume(plan: Plan, procedure: string): void
  finish(headline: string, reportHtml: string): void
  fail(message: string): void
  close(): Promise<void>
}

const MAX_BODY = 20_000_000
const MAX_LINES = 200
/** How long a request for the next picture waits before it comes back empty. */
const PICTURE_WAIT = 10_000
const ASSETS: Record<string, [string, string]> = {
  '/': ['index.html', 'text/html'],
  '/panel.js': ['panel.js', 'text/javascript'],
  '/elements.js': ['elements.js', 'text/javascript'],
  '/settings.js': ['settings.js', 'text/javascript'],
  '/start.js': ['start.js', 'text/javascript'],
  '/panel.css': ['panel.css', 'text/css'],
}
const same = (given: string | null, wanted: string | null): boolean => {
  if (given === null || wanted === null) return false
  const [a, b] = [Buffer.from(given), Buffer.from(wanted)]
  return a.length === b.length && timingSafeEqual(a, b)
}
/** What a person has to fill in, said in the words of the panel. */
function whatIsMissing(issue: { path: PropertyKey[]; message: string } | undefined): string {
  const { path = [], message = '' } = issue ?? {}
  const [part, index] = path
  if (part !== 'steps' || typeof index !== 'number') return `${path.join(' ')} ${message}`.trim()
  const what = path.includes('buttons')
    ? 'A button in the balloon needs a label and the name of what it opens.'
    : path.includes('branch')
      ? 'The branch needs the name of a rule.'
      : `${path.slice(2).join(' ')}: ${message}`
  return `Step ${index + 1}. ${what}`
}

const asset = (name: string): Buffer => readFileSync(new URL(`assets/${name}`, import.meta.url))

async function readBody(request: IncomingMessage): Promise<unknown> {
  let text = ''
  // Decoded as one stream: a letter can be cut in two between chunks.
  request.setEncoding('utf8')
  for await (const chunk of request) {
    text += chunk as string
    if (text.length > MAX_BODY) throw new AuthoringError('That is too long.')
  }
  try {
    return JSON.parse(text || '{}')
  } catch {
    throw new AuthoringError('That could not be read.')
  }
}

const MODES: Partial<Record<RunMode, Pick<Line, 'tone'>>> = { 'person-in-control': { tone: 'warn' } }

/** What an event says in the list, if anything. The rest is shown at the step it belongs to. */
function lineFor(event: LiveEvent): Omit<Line, 'number'> | null {
  switch (event.type) {
    case 'doing':
      return { from: 'tool', text: event.text, ...(event.why ? { why: event.why } : {}) }
    case 'repair':
      return { from: 'tool', text: event.text, tone: 'good' }
    case 'plan-changed':
      return { from: 'tool', text: event.text }
    case 'mode':
      return { from: 'tool', text: event.reason, ...MODES[event.mode] }
    default:
      return null
  }
}

export interface PanelOptions {
  speed?: Speed
  drawsPointer?: boolean
}

/** The run panel. It listens on this computer only, and every request needs the key in its address. */
export async function startPanel({
  speed = 'normal',
  drawsPointer = false,
}: PanelOptions = {}): Promise<Panel> {
  const key = randomBytes(24).toString('hex')
  let ticket: string | null = randomBytes(24).toString('hex')
  const opening = ticket
  const expiry = setTimeout(() => (ticket = null), 60_000)
  expiry.unref()
  /** Who watches, and what has changed since they were told last. */
  const watchers = new Map<ServerResponse, Set<keyof PanelState>>()
  const state: PanelState = {
    stage: 'procedure',
    basis: 'procedure',
    phase: '',
    documents: DOCUMENTS,
    procedure: '',
    rules: { text: '', read: [] },
    plan: null,
    problems: [],
    records: [],
    lines: [],
    currentId: null,
    mode: 'running',
    reason: '',
    speed,
    hasPicture: false,
    drawsPointer,
    target: null,
    understands: false,
    question: null,
    headline: null,
  }
  let report = ''
  let questions = 0
  let answerQuestion: ((answer: string | HumanAnswer) => void) | null = null
  let giveRequest: ((request: Request) => void) | null = null
  let givePlan: ((plan: Plan) => void) | null = null

  /** A page that does not read keeps its place, and is told the latest once it reads again. */
  const update = (watcher: ServerResponse): void => {
    const changed = watchers.get(watcher)
    if (!changed || changed.size === 0 || watcher.writableNeedDrain) return
    const parts = Object.fromEntries([...changed].map(part => [part, state[part]]))
    changed.clear()
    watcher.write(`data: ${JSON.stringify(parts)}\n\n`)
  }
  const updateAll = (): void => {
    for (const watcher of watchers.keys()) update(watcher)
  }

  let isDue = false
  const change = (changes: Partial<PanelState>): void => {
    Object.assign(state, changes)
    for (const changed of watchers.values())
      for (const part of Object.keys(changes)) changed.add(part as keyof PanelState)
    if (isDue) return
    isDue = true
    // One step of the run often changes several things at once.
    setImmediate(() => {
      isDue = false
      updateAll()
    })
  }

  let lineNumber = 0
  const addLine = (line: Omit<Line, 'number'>, changes: Partial<PanelState> = {}): void =>
    change({ ...changes, lines: [...state.lines, { ...line, number: ++lineNumber }].slice(-MAX_LINES) })

  const control = new RunControl(new AbortController(), (mode, reason) =>
    addLine(lineFor({ type: 'mode', mode, reason })!, { mode, reason }),
  )

  let desk: RulesDesk | null = null
  const showRules = (): void => {
    const rules = desk?.known()
    change({ rules: { text: desk?.text() ?? '', read: rules ? explainRules(rules) : null } })
  }

  let say: ((text: string) => Promise<Reply>) | null = null
  let shot: { number: number; jpeg: Buffer } | null = null
  const waitingForPicture = new Set<() => void>()
  /** Answers with the first picture after `after`, so that the page is never behind and never asks in vain. */
  const sendPicture = async (after: number, response: ServerResponse): Promise<void> => {
    if (!shot || shot.number <= after) {
      await new Promise<void>(resolve => {
        const done = () => {
          clearTimeout(timer)
          waitingForPicture.delete(done)
          resolve()
        }
        const timer = setTimeout(done, PICTURE_WAIT)
        waitingForPicture.add(done)
        response.once('close', done)
      })
    }
    if (!shot || shot.number <= after) return void response.writeHead(204).end()
    response.writeHead(200, { 'content-type': 'image/jpeg', 'x-picture': String(shot.number) }).end(shot.jpeg)
  }

  /** What an action returns is sent back to the page. */
  const actions: Record<string, (body: Record<string, unknown>) => unknown> = {
    '/api/procedure': ({ text }) => {
      if (state.stage !== 'procedure') return
      giveRequest?.({ basis: 'procedure', text: cleanProcedure(typeof text === 'string' ? text : '') })
    },
    '/api/wish': ({ text }) => {
      if (state.stage !== 'procedure') return
      giveRequest?.({ basis: 'wish', text: cleanWish(typeof text === 'string' ? text : '') })
    },
    '/api/rules': async ({ text }) => {
      if (state.stage !== 'procedure' || typeof text !== 'string') return
      try {
        await desk?.save(text)
      } finally {
        showRules()
      }
    },
    /** Only reads the file. A person sees its text before anything is made of it. */
    '/api/file': async ({ name, data }) => {
      if (typeof name !== 'string' || typeof data !== 'string') return
      return { text: await procedureIn(name, Buffer.from(data, 'base64')) }
    },
    '/api/say': async ({ text }) => {
      if (state.stage !== 'running' || typeof text !== 'string' || !text.trim()) return
      addLine({ from: 'person', text: text.trim().slice(0, 600) })
      const reply = say
        ? await say(text)
        : { understood: false, text: 'The run has not started yet. Say it again in a moment.' }
      addLine({ from: 'tool', text: reply.text, ...(reply.understood ? {} : { tone: 'warn' }) })
      return reply
    },
    '/api/pause': () => control.pause(),
    '/api/resume': () => control.resume(),
    '/api/speed': ({ speed: wanted }) => {
      const found = SPEEDS.find(name => name === wanted)
      if (found) change({ speed: found })
    },
    '/api/plan': ({ plan, approve }) => {
      if (state.stage !== 'plan') return
      const parsed = PlanSchema.safeParse(plan)
      if (!parsed.success) {
        const [issue] = parsed.error.issues
        throw new AuthoringError(`The plan is not complete. ${whatIsMissing(issue)}`)
      }
      const checked = state.plan ? withOwn(state.plan, parsed.data) : parsed.data
      const problems = reviewPlan(checked, state.procedure)
      change({ plan: checked, problems })
      if (approve === true && !problems.some(({ blocking }) => blocking)) givePlan?.(checked)
    },
    '/api/answer': ({ number, option, text }) => {
      const { question } = state
      const chosen = question?.options.find(({ id }) => id === option)
      if (!question || question.number !== number || !chosen) return
      addLine({ from: 'person', text: chosen.label })
      answerQuestion?.(
        question.input ? { option: chosen.id, text: typeof text === 'string' ? text : '' } : chosen.id,
      )
    },
    '/api/stop': () => control.stop(),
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
      "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; connect-src 'self'; img-src blob:; frame-ancestors 'none'",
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
      watchers.set(response, new Set(Object.keys(state) as Array<keyof PanelState>))
      response.on('drain', () => update(response))
      update(response)
      request.on('close', () => watchers.delete(response))
      return
    }
    if (request.method === 'GET' && url.pathname === '/picture')
      return sendPicture(Number(url.searchParams.get('after')) || 0, response)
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
      const answer = await action((await readBody(request)) as Record<string, unknown>)
      if (answer === undefined) response.writeHead(204).end()
      else response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(answer))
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
    signal = control.signal,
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
    signal: control.signal,
    control,
    speed: () => state.speed,
    converse(answer, understands) {
      say = answer
      change({ understands })
    },
    offerRules(given) {
      desk = given
      showRules()
    },
    picture(jpeg) {
      // The browser stays open for a while after the end, and goes on sending.
      if (state.stage === 'done') return
      shot = { number: (shot?.number ?? 0) + 1, jpeg }
      for (const done of [...waitingForPicture]) done()
      if (!state.hasPicture) change({ hasPicture: true })
    },
    listener: {
      phase: phase => change({ phase }),
      plan: plan => change({ plan }),
      live(event) {
        if (event.type === 'pointer') {
          const message = `event: pointer\ndata: ${JSON.stringify(event)}\n\n`
          if (drawsPointer)
            for (const watcher of watchers.keys()) if (!watcher.writableNeedDrain) watcher.write(message)
          return
        }
        const line = lineFor(event)
        const changes: Partial<PanelState> = {}
        if (event.type === 'doing') Object.assign(changes, { currentId: event.stepId, target: null })
        if (event.type === 'target') changes.target = event.box ?? null
        if (line) addLine(line, changes)
        else if (event.type === 'target') change(changes)
      },
      step: record => {
        const others = state.records.filter(({ stepId }) => stepId !== record.stepId)
        change({ records: [...others, structuredClone(record)] })
      },
    },
    tell: text => addLine({ from: 'tool', text }),
    async ask(question, signal) {
      change({ question: { ...question, number: ++questions } })
      try {
        return await waitFor<string | HumanAnswer>(give => (answerQuestion = give), signal)
      } finally {
        change({ question: null })
      }
    },
    async request() {
      change({ stage: 'procedure' })
      return waitFor<Request>(give => (giveRequest = give))
    },
    planning: ({ basis, text }) => change({ stage: 'planning', basis, procedure: text }),
    async approve(plan, procedure) {
      change({
        stage: 'plan',
        basis: plan.basis ?? 'procedure',
        plan,
        procedure,
        problems: reviewPlan(plan, procedure),
      })
      const approved = await waitFor<Plan>(give => (givePlan = give))
      change({ stage: 'running' })
      return approved
    },
    resume: (plan, procedure) =>
      change({ stage: 'running', basis: plan.basis ?? 'procedure', plan, procedure }),
    finish(headline, reportHtml) {
      report = reportHtml
      shot = null
      change({ stage: 'done', headline, phase: '', hasPicture: false, target: null })
    },
    fail(message) {
      shot = null
      change({ stage: 'done', headline: message, phase: '', hasPicture: false, target: null })
    },
    close: () =>
      new Promise(resolve => {
        updateAll()
        for (const watcher of watchers.keys()) watcher.end()
        server.closeAllConnections()
        server.close(() => resolve())
      }),
  }
}
