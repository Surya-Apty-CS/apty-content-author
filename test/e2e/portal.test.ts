import type { Page } from 'playwright'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { parseConfig } from '../../src/core/config.js'
import { survey } from '../../src/orchestrator/survey.js'
import { startFixtureApps, type FixtureApps } from '../fixtures/apps/server.js'
import { openBench, step, type Bench } from './harness.js'

let apps: FixtureApps
beforeAll(async () => {
  apps = await startFixtureApps()
})
afterAll(() => apps.close())

const plan = (workflowName: string) => ({
  workflowName,
  questions: [],
  steps: [
    step({ id: 's1', label: 'Common' }),
    step({ id: 's2', label: 'Master Data', menuPath: ['Common'] }),
  ],
})

/** The person opens this in the portal whenever they are asked to. */
const portal = (opens: string, type: string, answer = 'open'): Promise<Bench> =>
  openBench(
    apps,
    '/portal-home',
    async (question, session) => {
      if (!question.title.startsWith('Open ')) return 'stop'
      const page: Page = session.context.pages().find(candidate => candidate.url().includes('/portal'))!
      if (opens) await page.getByRole('button', { name: opens, exact: true }).click()
      return answer
    },
    { type },
  )
const using = async (opened: Promise<Bench>, work: (bench: Bench) => Promise<void>) => {
  const bench = await opened
  try {
    await work(bench)
  } finally {
    await bench.close()
  }
}

describe.concurrent('a portal with the same address for every application', () => {
  it(
    'asks a person to open the application, and finds the way back by itself',
    () =>
      using(portal('Infor LN', 'INFOR_LN'), async bench => {
        const result = await bench.run(plan('Behind a portal'))
        expect(result).toMatchObject({ problem: null, status: 'finished' })
        expect(result.records.map(({ outcome }) => outcome)).not.toContain('NEEDS YOU')
        expect(bench.questions.map(({ title }) => title)).toEqual(['Open Infor LN in the browser'])
      }),
    90_000,
  )

  it(
    'asks again before the preview when the application has no address of its own',
    () =>
      using(portal('Infor LN without an address', 'INFOR_LN'), async bench => {
        expect(await bench.run(plan('Without an address'))).toMatchObject({
          problem: null,
          status: 'finished',
        })
        expect(bench.questions.map(({ title }) => title)).toEqual([
          'Open Infor LN in the browser',
          'Open Infor LN in the browser',
        ])
      }),
    90_000,
  )

  it(
    'leaves it to the steps when they open the application',
    () =>
      using(portal('', 'INFOR_LN', 'steps'), async bench => {
        const steps = [step({ id: 's1', label: 'Infor LN' }), step({ id: 's2', label: 'Common' })]
        const result = await bench.run({ workflowName: 'Opened by a step', questions: [], steps })
        expect(result).toMatchObject({ problem: null, status: 'finished' })
        expect(bench.questions).toHaveLength(1)
      }),
    90_000,
  )

  it(
    'names the application that is open instead, and the type that does not fit',
    () =>
      using(portal('Infor M3', 'INFOR_LN'), async bench => {
        const config = parseConfig(
          {
            ai: { provider: 'ollama', model: 'any' },
            studio: { application: 'Test application' },
            application: {
              startUrl: `${apps.outer}/portal-home`,
              allowedHosts: [new URL(apps.outer).host, new URL(apps.inner).host],
              testSystem: true,
            },
          },
          '.',
        )
        const asked: string[] = []
        const told: string[] = []
        const { sightings } = await survey(
          config,
          bench.session,
          {
            tell: text => told.push(text),
            ask: async ({ title }) => {
              asked.push(title)
              const pages = bench.session.context.pages()
              const page = pages.find(candidate => candidate.url().includes('/portal'))!
              await page.getByRole('button', { name: 'Infor M3', exact: true }).click()
              await page.frameLocator('iframe').getByText('MMS001').waitFor()
              return 'open'
            },
          },
          new AbortController().signal,
        )
        expect(asked).toEqual(['Open Infor LN in the browser'])
        expect(told).toContain('The type of this application in Apty is INFOR_LN.')
        expect(told.at(-1)).toContain('looks like Infor M3')
        expect(sightings.length).toBeGreaterThan(0)
      }),
    90_000,
  )
})
