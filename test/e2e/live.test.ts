import { afterAll, beforeAll, expect, it } from 'vitest'
import type { Assistant, Correction } from '../../src/ai/assistant.js'
import type { Plan } from '../../src/core/plan.js'
import type { LiveEvent } from '../../src/core/live.js'
import { readStoredWorkflow } from '../../src/studio/stored.js'
import { startFixtureApps, type FixtureApps } from '../fixtures/apps/server.js'
import { openBench, step, type Bench } from './harness.js'

const TIMEOUT = 120_000
let apps: FixtureApps
beforeAll(async () => {
  apps = await startFixtureApps()
})
afterAll(() => apps.close())

const draftOf = (name: string) =>
  readStoredWorkflow([...apps.drafts.values()].find(({ locales }) => locales[0]?.name === name))!
const outcomes = (records: Array<{ outcome: unknown }>) => records.map(({ outcome }) => outcome)
const said = (event: LiveEvent, start: string) => event.type === 'doing' && event.text.startsWith(start)

/** An assistant that only understands corrections, each by a word in it. */
const understanding = (answers: Record<string, Correction>): Assistant => ({
  plan: () => Promise.reject(new Error('not used')),
  choose: async () => ({ choice: null, reason: '' }),
  understand: async words => Object.entries(answers).find(([word]) => words.includes(word))![1],
})

const office = (workflowName: string): Plan => ({
  workflowName,
  questions: [],
  steps: [
    step({ id: 's1', label: 'New', name: 'Start an office', text: 'Click New.' }),
    step({
      id: 's2',
      label: 'Office name',
      action: 'type',
      sampleData: 'Example Office',
      name: 'Enter the name',
    }),
    step({ id: 's3', label: 'Country code', action: 'type', sampleData: 'XX', name: 'Enter the country' }),
    step({ id: 's4', label: 'Close', name: 'Close the form' }),
  ],
})

const withBench = async (bench: Promise<Bench>, work: (bench: Bench) => Promise<void>) => {
  const open = await bench
  try {
    await work(open)
  } finally {
    await open.close()
  }
}

it.concurrent(
  'can be paused in every phase, does nothing meanwhile, and then goes on',
  () =>
    withBench(openBench(apps, '/office'), async bench => {
      const waiting = ['Looking', 'Capturing', 'Saving', 'Filling in', 'Playing step 2', 'Playing step 4']
      const late: number[] = []
      const result = await bench.run(office('Paused'), {
        onLive: (event, { control }) => {
          const phase = waiting.find(start => said(event, start))
          if (!phase) return
          waiting.splice(waiting.indexOf(phase), 1)
          const asked = Date.now()
          control.pause()
          const check = setInterval(() => {
            if (control.mode !== 'paused') return
            clearInterval(check)
            late.push(Date.now() - asked)
            setTimeout(() => control.resume(), 400)
          }, 5)
        },
      })
      expect({ problem: result.problem, questions: bench.questions, waiting }).toEqual({
        problem: null,
        questions: [],
        waiting: [],
      })
      expect(Math.max(...late)).toBeLessThan(300)
      expect(outcomes(result.records)).not.toContain('NEEDS YOU')
    }),
  TIMEOUT,
)

it.concurrent(
  'gives way to a person, reads the screen again, and never does a step twice unasked',
  () =>
    withBench(
      openBench(apps, '/office', ({ title }) => (title.startsWith('Did you do') ? 'done' : 'stop')),
      async bench => {
        let taken = 0
        const result = await bench.run(office('Taken over'), {
          onLive: (event, { control, page }) => {
            if (event.type === 'mode' && event.mode === 'person-in-control') {
              setTimeout(() => control.resume(), 500)
              return
            }
            if (taken === 0 && said(event, 'Filling in "Office name"')) {
              taken++
              // The person fills in the very field the tool was about to fill in.
              control.pause()
              void (async () => {
                await page().click('[name="office-name"]')
                await page().keyboard.type('Example Office')
                setTimeout(() => control.resume(), 300)
              })()
            } else if (taken === 1 && said(event, 'Playing step 3')) {
              taken++
              void page().mouse.click(900, 400)
            }
          },
        })
        expect(result.problem).toBeNull()
        expect(taken).toBe(2)
        expect(bench.questions.map(({ title }) => title)).toEqual(['Did you do "Enter the name" yourself?'])
        expect(bench.events).toContainEqual({
          type: 'mode',
          mode: 'person-in-control',
          reason: 'You have taken over. Press Continue when I should go on.',
        })
        expect(bench.told.join()).toContain('You had the application while the preview was playing.')
        expect(outcomes(result.records)).not.toContain('NEEDS YOU')
      },
    ),
  TIMEOUT,
)

it.concurrent(
  'changes what a person types, also in steps that are saved, and checks it again',
  () =>
    withBench(openBench(apps, '/office'), async bench => {
      const address = step({ id: 'n', label: 'Address', name: 'Open the address' })
      const assistant = understanding({
        wording: { kind: 'wording', stepId: 's1', name: 'Begin a new office', text: 'Click New to begin.' },
        address: { kind: 'add-step', afterStepId: 's3', step: address },
        close: { kind: 'other-control', stepId: 's4', description: 'Save', section: null },
        country: { kind: 'remove-step', stepId: 's3' },
        advance: { kind: 'trigger', stepId: 's1', trigger: 'CHANGE_ELEMENT' },
      })
      const answers: unknown[] = []
      const typed = new Set<string>()
      const result = await bench.run(office('Corrected'), {
        assistant,
        onLive: (event, { say }) => {
          const type = (text: string) => {
            if (typed.has(text)) return
            typed.add(text)
            void say(text).then(reply => answers.push(reply))
          }
          if (said(event, 'Looking for "Country code"')) {
            type("use 'Begin a new office' as the wording")
            type('publish it when you are done')
            type('also open the address tab')
            type('let step 1 advance when it changes')
          }
          if (said(event, 'Playing step 2')) type('leave the country out')
          // Said again, there is nothing left to take out, and nothing to play again for.
          if (said(event, 'Playing step 4')) type('really, leave the country out')
        },
      })
      expect({ problem: result.problem, questions: bench.questions }).toEqual({
        problem: null,
        questions: [],
      })
      const { steps } = draftOf('Corrected')
      expect(steps.map(({ name }) => name)).toEqual([
        'Begin a new office',
        'Enter the name',
        'Open the address',
        'Close the form',
      ])
      expect(steps[0]).toMatchObject({ text: 'Click New to begin.', triggers: ['CLICK_ELEMENT'] })
      expect(result.records.map(({ order }) => order)).toEqual([1, 2, 3, 4])
      expect(outcomes(result.records)).not.toContain('NEEDS YOU')
      expect(result.ledger.plan.steps.find(({ label }) => label === 'Address')).toMatchObject({
        origin: 'person',
        source: 'also open the address tab',
      })
      expect(bench.told.join()).toContain('The element never received the event Apty waits for.')
      expect(answers).toContainEqual({
        understood: true,
        text: expect.stringMatching(/^No\. This tool never pub/),
      })
      expect(apps.publishes()).toBe(0)
    }),
  TIMEOUT,
)

it.concurrent(
  'ties a saved step to another control once the preview is back on its screen',
  () =>
    withBench(openBench(apps, '/office'), async bench => {
      const assistant = understanding({
        settings: { kind: 'other-control', stepId: 's1', description: 'Settings', section: null },
      })
      const result = await bench.run(
        {
          workflowName: 'Another control',
          questions: [],
          steps: [
            step({ id: 's1', label: 'New' }),
            step({ id: 's2', label: 'Office name', action: 'type', sampleData: 'Example Office' }),
          ],
        },
        {
          assistant,
          onLive: (event, { say }) => {
            if (said(event, 'Looking for "Office name"')) void say('step 1 is about settings')
          },
        },
      )
      expect(result.problem).toBeNull()
      expect(draftOf('Another control').steps[0]!.selection!.selector).toContain('settings')
      expect(result.records[0]).toMatchObject({ target: { label: 'Settings' } })
      // Without "New", the second step's screen never opens. That is for the person to see.
      expect(result.records[1]!.outcome).toBe('NEEDS YOU')
    }),
  TIMEOUT,
)

it.concurrent(
  'plays again when another tab ended the preview, and does not blame the step',
  () =>
    withBench(openBench(apps, '/office'), async bench => {
      let ended = false
      const result = await bench.run(office('Interrupted'), {
        onLive: (event, { control }) => {
          if (ended || !said(event, 'Playing step 2')) return
          ended = true
          // Held, so that the other tab comes forward while the preview still plays.
          control.pause()
          void bench.session.context.newPage().then(async page => {
            await page.bringToFront()
            await new Promise(resolve => setTimeout(resolve, 500))
            await page.close()
            control.resume()
          })
        },
      })
      expect({ problem: result.problem, questions: bench.questions }).toEqual({
        problem: null,
        questions: [],
      })
      expect(bench.told.join()).toContain('The preview was ended by something else')
      expect(outcomes(result.records)).not.toContain('NEEDS YOU')
    }),
  TIMEOUT,
)
