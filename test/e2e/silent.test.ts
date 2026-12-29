import { afterAll, beforeAll, expect, it } from 'vitest'
import { startFixtureApps, type FixtureApps } from '../fixtures/apps/server.js'
import { openBench, step } from './harness.js'

let apps: FixtureApps
beforeAll(async () => {
  apps = await startFixtureApps()
})
afterAll(() => apps.close())

const widget = (src: string) => {
  const frame = document.createElement('iframe')
  frame.src = src
  frame.style.cssText = 'position: absolute; right: 0; bottom: 0; width: 90px; height: 40px'
  document.body.append(frame)
}

it.concurrent.each(['Capturing', 'Clicking'])(
  'goes on when a part of the portal never answers, from "%s" the first control on',
  async moment => {
    const bench = await openBench(apps, '/portal')
    try {
      let isAdded = false
      const result = await bench.run(
        {
          workflowName: `Silent while ${moment}`,
          questions: [],
          steps: [
            step({ id: 's1', label: 'Common' }),
            step({ id: 's2', label: 'Master Data', menuPath: ['Common'] }),
            step({ id: 's3', label: 'Business Partners', menuPath: ['Common', 'Master Data'] }),
          ],
        },
        {
          onLive: (event, person) => {
            if (isAdded || event.type !== 'doing' || !event.text.startsWith(moment)) return
            isAdded = true
            void person.page().evaluate(widget, '/never-answers')
          },
        },
      )
      expect(isAdded).toBe(true)
      expect({ problem: result.problem, questions: bench.questions }).toEqual({
        problem: null,
        questions: [],
      })
    } finally {
      await bench.close()
    }
  },
  100_000,
)
