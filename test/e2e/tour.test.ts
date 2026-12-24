import { afterAll, beforeAll, expect, it } from 'vitest'
import { parseConfig } from '../../src/core/config.js'
import { nobody } from '../../src/orchestrator/human.js'
import { survey } from '../../src/orchestrator/survey.js'
import { MARKERS } from '../../src/studio/markers.js'
import { NOT_TOURED } from '../../src/studio/tour.js'
import { startFixtureApps, type FixtureApps } from '../fixtures/apps/server.js'
import { openBench } from './harness.js'

let apps: FixtureApps
beforeAll(async () => {
  apps = await startFixtureApps()
})
afterAll(() => apps.close())

const markersIn = (group: object): string[] =>
  Object.values(group).flatMap((value: unknown) =>
    typeof value === 'string' ? [value] : typeof value === 'object' && value ? markersIn(value) : [],
  )

const tour = async (extension: Record<string, unknown> = {}) => {
  const bench = await openBench(apps, '/office', () => 'stop', extension)
  try {
    const { host } = new URL(apps.outer)
    const config = parseConfig(
      {
        ai: { provider: 'ollama', model: 'any' },
        studio: { application: 'Test application' },
        application: { startUrl: `${apps.outer}/office`, allowedHosts: [host], testSystem: true },
      },
      '.',
    )
    return await survey(config, bench.session, nobody, new AbortController().signal)
  } finally {
    await bench.close()
  }
}

it.concurrent(
  'walks through all of Studio and leaves nothing behind',
  async () => {
    const drafts = apps.drafts.size
    const { sightings, problem, stoppedWrites, studioVersion } = await tour()
    expect({ problem, stoppedWrites }).toEqual({ problem: null, stoppedWrites: 0 })
    expect(sightings.filter(({ seen }) => !seen)).toEqual([])
    expect(studioVersion).toMatch(/^\d/)
    expect(apps.drafts.size).toBe(drafts)
    // A marker the tour does not look for would go missing unnoticed.
    const looked = sightings.map(({ what }) => what).join(' ')
    expect(
      markersIn({ ...MARKERS, common: {} }).filter(
        marker => !looked.includes(marker) && !NOT_TOURED.includes(marker),
      ),
    ).toEqual([])
  },
  90_000,
)

it.concurrent(
  'names what a changed Studio no longer has',
  async () => {
    const { sightings } = await tour({ without: 'step-settings-continue-button' })
    expect(sightings.filter(({ seen }) => !seen).map(({ what }) => what)).toContain(MARKERS.workflow.stepDone)
  },
  90_000,
)
