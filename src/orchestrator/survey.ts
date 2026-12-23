import type { Page } from 'playwright'
import { AppDriver, DEFAULT_TIMING } from '../app/driver.js'
import type { Session } from '../browser/session.js'
import type { Config } from '../core/config.js'
import { AuthoringError } from '../core/types.js'
import { isWorkflowWrite } from '../studio/driver.js'
import { StudioTour, type Sighting } from '../studio/tour.js'
import { connect } from './connect.js'
import type { Human } from './human.js'

export interface Survey {
  studioVersion: string
  sightings: Sighting[]
  problem: string | null
  /** Writes to workflows that were stopped. The tour makes none, so any at all is news. */
  stoppedWrites: number
}

/** A place on the page that can be picked: the first control that is in sight. */
async function anyControl(
  page: Page,
  config: Config,
  signal: AbortSignal,
): Promise<{ x: number; y: number }> {
  const app = new AppDriver(
    page,
    { profileId: config.application.profile, overrides: config.profiles, samples: [] },
    { ...DEFAULT_TIMING, settle: config.timing.settleSeconds * 1000 },
    signal,
  )
  await app.start()
  await app.settle()
  for (const target of await app.inventory()) {
    const { rendered, enabled, behindClosedShadow, isRecordData } = target.info
    if (!rendered || !enabled || behindClosedShadow || isRecordData) continue
    const point = await app.aim(target).catch(() => null)
    if (point) return point
  }
  throw new AuthoringError('There is nothing on the first screen that could be picked.')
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
  const { studio, page } = await connect({ config, session, human, signal }, StudioTour)
  const { sightings, problem } = await studio.walk(() => anyControl(page, config, signal))
  return { studioVersion: session.studioVersion, sightings, problem, stoppedWrites }
}
