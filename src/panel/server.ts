import { RunControl } from '../core/control.js'
import { SPEEDS, type LiveEvent, type RunMode, type Speed } from '../core/live.js'
import { PlanSchema, reviewPlan, type Plan, type PlanProblem } from '../core/plan.js'
import { cleanProcedure, cleanWish, procedureIn } from '../core/procedure.js'
import { explainRules, withOwn } from '../core/rules.js'
import { STUDIO_DEFAULTS } from '../core/settings.js'
import { AuthoringError, StoppedError } from '../core/types.js'
import { DOCUMENTS } from '../documents/index.js'
import type { Reply } from '../orchestrator/corrections.js'
import type { RulesDesk } from '../orchestrator/house-rules.js'
import type { Human, HumanAnswer } from '../orchestrator/human.js'
import type { RunListener } from '../orchestrator/records.js'
import { openFeed } from './feed.js'
import { MOST_BYTES, openSite, type Site } from './http.js'
import { openPictures } from './pictures.js'
import type { Line, PanelState, Request, Result } from './state.js'

export interface Panel extends Human {
  readonly url: string
  /** Works once and briefly, so that it can stand on a command line. */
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
  /** The application's window as it is now. */
  picture(jpeg: Buffer): void
  request(check?: boolean): Promise<Request>
  /** Shows that the work on a request has begun: the run itself, or the plan that is looked through first. */
  begin(request: Request): void
  approve(plan: Plan, procedure: string): Promise<Plan>
  /** Shows a run that goes on, with the steps it has so far. */
  resume(plan: Plan, procedure: string): void
  finish(result: Result, reportHtml: string): void
  /** For a run that ended before there was anything to report. */
  fail(problem: string, advice?: string | null): void
  close(): Promise<void>
}

export interface PanelOptions {
  speed?: Speed
  drawsPointer?: boolean
  /** Told of everything nobody expected. */
  onError?: (error: unknown) => void
}

const MAX_LINES = 200
const MODES: Partial<Record<RunMode, Pick<Line, 'tone'>>> = { 'person-in-control': { tone: 'warn' } }

/** What an event says in the list, if anything. The rest is shown at the step it belongs to. */
function lineFor(event: LiveEvent): Omit<Line, 'number'> | null {
  switch (event.type) {
    case 'doing':
      return { from: 'tool', text: event.text, ...(event.why ? { why: event.why } : {}) }
    case 'waiting':
      return { from: 'tool', text: 'Waiting for the application', why: event.why }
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

/** What a person has to fill in, said in the words of the panel. */
function whatIsMissing(issue: { path: PropertyKey[]; message: string } | undefined): string {
  const { path = [], message = '' } = issue ?? {}
  const [part, index] = path
  if (part === 'workflowName') return 'The workflow needs a name.'
  if (part !== 'steps' || typeof index !== 'number') return `${path.join(' ')} ${message}`.trim()
  const field = path.at(-1)
  const what = path.includes('buttons')
    ? 'A button in the balloon needs a label and the name of what it opens.'
    : path.includes('branch')
      ? 'The branch needs the name of a rule.'
      : field === 'name'
        ? 'It needs a name.'
        : field === 'text'
          ? 'It needs a text for the user.'
          : field === 'label'
            ? 'It needs the text on its control.'
            : `${path.slice(2).join(' ')}: ${message}`
  return `Step ${index + 1}. ${what}`
}

const firstState = (speed: Speed, drawsPointer: boolean): PanelState => ({
  stage: 'procedure',
  basis: 'procedure',
  check: false,
  phase: '',
  documents: DOCUMENTS,
  mostBytes: MOST_BYTES,
  defaults: STUDIO_DEFAULTS,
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
  result: null,
})

/** Something the run waits for until a person gives it, or until `signal` says that nobody needs it any more. */
interface Wanted<T> {
  give(value: T): void
  wait(signal: AbortSignal): Promise<T>
}
function wanted<T>(): Wanted<T> {
  let take: ((value: T) => void) | null = null
  return {
    give: value => take?.(value),
    wait: signal =>
      new Promise((resolve, reject) => {
        const end = () => {
          signal.removeEventListener('abort', stop)
          take = null
        }
        const stop = () => {
          end()
          reject(new StoppedError())
        }
        if (signal.aborted) return stop()
        signal.addEventListener('abort', stop, { once: true })
        take = value => {
          end()
          resolve(value)
        }
      }),
  }
}

/** The page a person works with. Everything it shows is in one state, and everything it asks for is an action. */
export async function startPanel({
  speed = 'normal',
  drawsPointer = false,
  onError = () => undefined,
}: PanelOptions = {}): Promise<Panel> {
  const state = firstState(speed, drawsPointer)
  const feed = openFeed(state)
  const { change } = feed
  const pictures = openPictures()
  const [request, approval, answer] = [wanted<Request>(), wanted<Plan>(), wanted<string | HumanAnswer>()]
  let report = ''
  let questions = 0
  let desk: RulesDesk | null = null
  let say: ((text: string) => Promise<Reply>) | null = null

  let lineNumber = 0
  const addLine = (line: Omit<Line, 'number'>, changes: Partial<PanelState> = {}): void =>
    change({ ...changes, lines: [...state.lines, { ...line, number: ++lineNumber }].slice(-MAX_LINES) })

  const control = new RunControl(new AbortController(), (mode, reason) =>
    addLine(lineFor({ type: 'mode', mode, reason })!, { mode, reason }),
  )

  const showRules = (): void => {
    const rules = desk?.known()
    change({ rules: { text: desk?.text() ?? '', read: rules ? explainRules(rules) : null } })
  }

  /** Looks at a plan as the page has it now, without taking it over. */
  const review = (given: unknown): { plan: Plan; problems: PlanProblem[] } => {
    const parsed = PlanSchema.safeParse(given)
    if (!parsed.success)
      throw new AuthoringError(`The plan is not complete. ${whatIsMissing(parsed.error.issues[0])}`)
    const plan = state.plan ? withOwn(state.plan, parsed.data) : parsed.data
    return { plan, problems: reviewPlan(plan, state.procedure) }
  }

  const actions: Site['actions'] = {
    '/api/procedure': ({ text, check }) => {
      if (state.stage !== 'procedure') return
      const procedure = cleanProcedure(typeof text === 'string' ? text : '')
      request.give({ basis: 'procedure', text: procedure, check: check === true })
    },
    '/api/wish': ({ text, check }) => {
      if (state.stage !== 'procedure') return
      const wish = cleanWish(typeof text === 'string' ? text : '')
      request.give({ basis: 'wish', text: wish, check: check === true })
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
    '/api/speed': ({ speed: chosen }) => {
      const found = SPEEDS.find(name => name === chosen)
      if (found) change({ speed: found })
    },
    '/api/check': ({ plan }) => (state.stage === 'plan' ? { problems: review(plan).problems } : undefined),
    '/api/approve': ({ plan: given }) => {
      if (state.stage !== 'plan') return
      const { plan, problems } = review(given)
      if (!problems.some(({ blocking }) => blocking)) {
        change({ plan, problems })
        approval.give(plan)
      }
      return { problems }
    },
    '/api/answer': ({ number, option, text }) => {
      const { question } = state
      const chosen = question?.options.find(({ id }) => id === option)
      if (!question || question.number !== number || !chosen) return
      addLine({ from: 'person', text: chosen.label })
      answer.give(
        question.input ? { option: chosen.id, text: typeof text === 'string' ? text : '' } : chosen.id,
      )
    },
    '/api/stop': () => control.stop(),
  }

  const site = await openSite({
    actions,
    pages: {
      '/api/events': (_, response) => feed.watch(response),
      '/picture': (query, response) => pictures.send(Number(query.get('after')) || 0, response),
      '/report': (_, response) =>
        response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end(report),
    },
    onError,
  })

  const end = (result: Result): void => {
    pictures.clear()
    change({ stage: 'done', result, phase: '', hasPicture: false, target: null })
  }

  return {
    url: site.url,
    openingUrl: site.openingUrl,
    signal: control.signal,
    control,
    speed: () => state.speed,
    converse(given, understands) {
      say = given
      change({ understands })
    },
    offerRules(given) {
      desk = given
      showRules()
    },
    picture(jpeg) {
      // The browser stays open for a while after the end, and goes on sending.
      if (state.stage === 'done') return
      pictures.put(jpeg)
      if (!state.hasPicture) change({ hasPicture: true })
    },
    listener: {
      phase: phase => change({ phase }),
      plan: plan => change({ plan }),
      live(event) {
        if (event.type === 'pointer') {
          if (drawsPointer) feed.send('pointer', event)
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
        return await answer.wait(signal)
      } finally {
        change({ question: null })
      }
    },
    async request(check = false) {
      change({ stage: 'procedure', check })
      return request.wait(control.signal)
    },
    begin({ basis, text, check }) {
      const phase = basis === 'wish' ? 'Looking for the steps' : 'Reading the document'
      change({ stage: check ? 'planning' : 'running', basis, check, procedure: text, phase })
    },
    async approve(plan, procedure) {
      change({
        stage: 'plan',
        basis: plan.basis ?? 'procedure',
        plan,
        procedure,
        problems: reviewPlan(plan, procedure),
      })
      const approved = await approval.wait(control.signal)
      change({ stage: 'running' })
      return approved
    },
    resume: (plan, procedure) =>
      change({ stage: 'running', basis: plan.basis ?? 'procedure', plan, procedure }),
    finish(result, reportHtml) {
      report = reportHtml
      end(result)
    },
    fail: (problem, advice) =>
      end({ headline: 'This run ended early', problem, advice: advice ?? null, hasDraft: false }),
    close() {
      feed.end()
      return site.close()
    },
  }
}
