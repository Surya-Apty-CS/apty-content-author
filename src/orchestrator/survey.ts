import type { Page } from 'playwright'
import { AppDriver, DEFAULT_TIMING, type Target } from '../app/driver.js'
import type { Session } from '../browser/session.js'
import type { Config } from '../core/config.js'
import { RunControl } from '../core/control.js'
import { AuthoringError, type ElementInfo } from '../core/types.js'
import { isWorkflowWrite } from '../studio/driver.js'
import { StudioTour, type Sighting } from '../studio/tour.js'
import { connect } from './connect.js'
import type { Human } from './human.js'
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

/** The first control in sight that can be picked without a worry. */
async function harmlessControl(app: AppDriver): Promise<Target> {
  for (const target of await app.inventory()) {
    const { rendered, enabled, behindClosedShadow, isRecordData } = target.info
    if (!rendered || !enabled || behindClosedShadow || isRecordData || !isHarmless(target.info)) continue
    if (await app.aim(target).catch(() => null)) return target
  }
  throw new AuthoringError(
    'The first screen has no field, tab or closed menu to pick.',
    'Set "application.startUrl" to a screen that has one.',
  )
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
    await start.expectProduct(async question => {
      const answer = await human.ask(question, signal)
      return typeof answer === 'string' ? answer : answer.option
    })
    if (type) human.tell(`The type of this application in Apty is ${type}.`)
    const typeProblem = typeProblemOf(type, product, await start.shown())
    if (typeProblem) human.tell(typeProblem)
    const target = await harmlessControl(app)
    const { sightings, problem } = await studio.walk({
      aim: () => app.aim(target),
      isThere: async () => {
        const { connected, rendered } = await app.state(target)
        return connected && rendered
      },
      shielded: press => app.shielded(press),
    })
    return { studioVersion: session.studioVersion, sightings, problem, stoppedWrites }
  })
}
