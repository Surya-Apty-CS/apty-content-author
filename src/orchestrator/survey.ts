import type { Page } from 'playwright'
import { AppDriver } from '../app/driver.js'
import { DEFAULT_TIMING, type Target } from '../app/screen.js'
import type { Session } from '../browser/session.js'
import type { Config } from '../core/config.js'
import { RunControl } from '../core/control.js'
import { AuthoringError, type ElementInfo } from '../core/types.js'
import { poll } from '../core/wait.js'
import { isWorkflowWrite } from '../studio/driver.js'
import { StudioTour, type Sighting } from '../studio/tour.js'
import { connect } from './connect.js'
import { askAboutHosts } from './hosts.js'
import type { Human, HumanQuestion } from './human.js'
import { getProfile } from '../profiles/index.js'
import { productOf, StartScreen } from './start.js'

export interface Survey {
  studioVersion: string
  sightings: Sighting[]
  problem: string | null
  /** Writes to workflows that were stopped. The tour makes none, so any at all is news. */
  stoppedWrites: number
}

async function openApp(
  page: Page,
  config: Config,
  profileId: string | null,
  control: RunControl,
): Promise<AppDriver> {
  const app = new AppDriver(
    page,
    { profileId, overrides: config.profiles, samples: [] },
    { ...DEFAULT_TIMING, settle: config.timing.settleSeconds * 1000 },
    control.signal,
    { control },
  )
  await app.start()
  await app.settle()
  return app
}

/** Pressing one of these would do nothing, should a pick ever go wrong. */
const isHarmless = ({ kind, consequence, expanded, selected }: ElementInfo): boolean =>
  consequence === 'none' &&
  (kind === 'text' || kind === 'date' || (kind === 'tab' && selected !== false) || expanded === false)

/** The first control in sight that can be picked without a worry, if possible in the application and not around it. */
async function harmlessControl(app: AppDriver, product: string | null, signal: AbortSignal): Promise<Target> {
  const first = async (): Promise<Target | null> => {
    const { frames } = await app.screen()
    const own = frames.filter(({ summary }) => summary.profileId === product).map(({ frame }) => frame)
    const all = await app.inventory()
    const isOwn = ({ frame }: Target) => own.includes(frame)
    for (const target of [...all.filter(isOwn), ...all.filter(target => !isOwn(target))]) {
      const { rendered, enabled, behindClosedShadow, isRecordData } = target.info
      if (!rendered || !enabled || behindClosedShadow || isRecordData || !isHarmless(target.info)) continue
      if (await app.aim(target).catch(() => null)) return target
    }
    return null
  }
  // An application that has just been opened can still be filling its screen.
  const found = await poll(first, { timeout: 15_000, interval: 1_000, signal })
  if (found) return found
  throw new AuthoringError(
    'The first screen has no field, tab or closed menu to pick.',
    'Open a screen that has one, or set "application.startUrl" to it.',
  )
}

/** Nothing is built here, so any screen of the application will do, and nobody has to say that it is open. */
async function askUntilSeen(
  question: HumanQuestion,
  start: StartScreen,
  human: Human,
  signal: AbortSignal,
): Promise<string> {
  const over = new AbortController()
  const either = AbortSignal.any([signal, over.signal])
  const detail = `${question.detail} The check goes on by itself as soon as it can be seen.`
  const said = human
    .ask({ ...question, detail }, either)
    .then(answer => (typeof answer === 'string' ? answer : answer.option))
  const seen = poll(() => start.isThere(), { timeout: Infinity, interval: 500, signal: either })
  try {
    const answer = await Promise.race([said, seen.then(() => null)])
    if (answer !== null) return answer
  } finally {
    over.abort()
  }
  await said.catch(() => undefined)
  human.tell('It is open. The check goes on.')
  return 'open'
}

const typeProblemOf = (type: string | null, product: string | null, shown: string[]): string | null => {
  const [seen] = shown
  if (!type || !seen || (product && shown.includes(product))) return null
  return `Apty has this application as ${type}, but the screen looks like ${getProfile(seen).name}. Set its type in Apty Admin, or balloons can show up on the wrong screen.`
}

/** Looks at the installed Studio on the real application, without saving anything. */
export async function survey(
  config: Config,
  session: Session,
  human: Human,
  signal: AbortSignal,
): Promise<Survey> {
  let stoppedWrites = 0
  await session.context.route(
    () => true,
    route => {
      const request = route.request()
      if (!isWorkflowWrite(request.method(), request.url())) return route.fallback()
      stoppedWrites++
      return route.abort('blockedbyclient')
    },
  )
  const { studio, page, type } = await connect({ config, session, human, signal }, StudioTour)
  const product = productOf(config, type)
  const control = RunControl.from(signal)
  // There is no "Continue" here, so a press of the person must not hold the walk up for good.
  return control.invite(async () => {
    const app = await openApp(page, config, product, control)
    const start = new StartScreen(app, config, product, signal)
    await start.expectProduct(question => askUntilSeen(question, start, human, signal))
    if (type) human.tell(`The type of this application in Apty is ${type}.`)
    const shown = await start.shown()
    const typeProblem = typeProblemOf(type, product, shown)
    if (typeProblem) human.tell(typeProblem)
    else if (start.expected && shown.length === 0)
      human.tell(
        `${getProfile(start.expected).name} is not recognised on this screen. "npm run author -- inspect" lists what is on it.`,
      )
    await askAboutHosts(app, {
      config,
      ask: async question => {
        const answer = await human.ask(question, signal)
        return typeof answer === 'string' ? answer : answer.option
      },
      tell: text => human.tell(text),
    })
    const target = await harmlessControl(app, product, signal)
    const { sightings, problem } = await studio.walk({
      aim: () => app.aim(target),
      isThere: async () => {
        const { connected, rendered } = await app.state(target)
        return connected && rendered
      },
      isFramed: target.frame.parentFrame() !== null,
      shielded: press => app.shielded(press),
    })
    return { studioVersion: session.studioVersion, sightings, problem, stoppedWrites }
  })
}
