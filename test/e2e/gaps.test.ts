import { afterAll, beforeAll, expect, it, vi } from 'vitest'
import type { Assistant } from '../../src/ai/assistant.js'
import type { Plan } from '../../src/core/plan.js'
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
const statusOf = (record: { checks: Array<{ name: string; status: string }> }, check: string) =>
  record.checks.find(({ name }) => name === check)?.status

const withBench = async (bench: Promise<Bench>, work: (bench: Bench) => Promise<void>) => {
  const open = await bench
  try {
    await work(open)
  } finally {
    await open.close()
  }
}

it.concurrent(
  'turns a wish into steps: opens what is in the way, uses the real labels, and shows the list first',
  () =>
    withBench(
      openBench(apps, '/office', ({ title }) => (title === 'Are these the right steps?' ? 'go' : 'stop')),
      async bench => {
        const offered: string[][] = []
        const assistant: Assistant = {
          plan: () => Promise.reject(new Error('not used')),
          choose: async () => ({ choice: null, reason: '' }),
          wayTo: async (_step, candidates) => {
            offered.push(candidates.map(({ label }) => label))
            return {
              choice: candidates.findIndex(({ label }) => label === 'Settings') + 1,
              reason: 'Regions are a setting.',
            }
          },
        }
        const plan: Plan = {
          workflowName: 'By wish',
          basis: 'wish',
          questions: [],
          steps: [
            step({
              id: 's1',
              label: 'regions',
              origin: 'wish',
              source: 'show the regions',
              name: 'Open regions',
              text: 'Open the regions.',
            }),
          ],
        }
        const result = await bench.run(plan, {
          assistant,
          procedure: 'show the regions',
          checksSteps: true,
        })
        expect(result.problem).toBeNull()
        // The gate has the last word on what may be opened: only menus and tabs that are closed.
        expect(offered).toEqual([['Settings']])
        expect(result.ledger.plan.steps).toMatchObject([
          {
            origin: 'screen',
            label: 'Settings',
            reason: '"regions" is not on the screen and is most likely inside.',
          },
          { origin: 'wish', label: 'Regions', name: 'Open Regions' },
        ])
        expect(draftOf('By wish').steps.map(({ name }) => name)).toEqual(['Open Settings', 'Open Regions'])
        const [approval] = bench.questions
        expect(approval!.detail).toContain('1. Open Settings (added on the way)')
        expect(outcomes(result.records)).not.toContain('NEEDS YOU')
      },
    ),
  TIMEOUT,
)

it.concurrent(
  'asks for a mandatory field nobody mentioned, and only a person gives its value',
  () =>
    withBench(
      openBench(apps, '/office', ({ title }) =>
        title === '"Country code" is mandatory and empty' ? { option: 'add', text: 'XX' } : 'stop',
      ),
      async bench => {
        const result = await bench.run({
          workflowName: 'Mandatory',
          questions: [],
          steps: [
            step({ id: 's1', label: 'New' }),
            step({ id: 's2', label: 'Office name', action: 'type', sampleData: 'Example Office' }),
            step({ id: 's3', label: 'Save', final: true }),
          ],
        })
        expect(result.problem).toBeNull()
        expect(bench.questions).toHaveLength(1)
        expect(result.ledger.plan.steps[2]).toMatchObject({
          label: 'Country code',
          origin: 'screen',
          sampleData: 'XX',
        })
        expect(result.records.map(({ performed }) => performed)).toEqual([true, true, true, false])
        expect(outcomes(result.records)).not.toContain('NEEDS YOU')
      },
    ),
  TIMEOUT,
)

it.concurrent(
  'keeps what can be the name of a record out of the plan',
  () =>
    withBench(
      openBench(apps, '/remarks', ({ title }) =>
        title === '"John Example" is mandatory and empty'
          ? { option: 'add', text: 'Fine' }
          : title === 'Where is "Jane"?'
            ? 'pick:0'
            : 'stop',
      ),
      async bench => {
        const remark = step({ id: 's1', label: 'Jane', origin: 'wish', action: 'type', sampleData: 'Good' })
        const result = await bench.run({
          workflowName: 'Remarks',
          basis: 'wish',
          questions: [],
          steps: [remark, step({ id: 's2', label: 'Save', final: true })],
        })
        expect(result.problem).toBeNull()
        expect(result.records[0]!.target!.label).toBe('Jane Example')
        const { steps } = result.ledger.plan
        expect(steps.map(({ label }) => label)).toEqual(['Jane', 'the mandatory field', 'Save'])
        expect(JSON.stringify(steps)).not.toContain('Example')
        expect(result.records.map(({ performed }) => performed)).toEqual([true, true, false])
      },
    ),
  TIMEOUT,
)

it.concurrent(
  'asks once about a list with a mandatory field in every row',
  () =>
    withBench(
      openBench(apps, '/remarks', () => 'leave'),
      async bench => {
        const steps = [step({ id: 's1', label: 'Save', final: true })]
        await bench.run({ workflowName: 'Remarks left', questions: [], steps })
        expect(bench.questions.filter(({ title }) => title.endsWith('is mandatory and empty'))).toHaveLength(
          1,
        )
      },
    ),
  TIMEOUT,
)

it.concurrent(
  'asks about each mandatory field of a record that has a name of its own',
  () =>
    withBench(
      openBench(apps, '/order-lines', () => 'leave'),
      async bench => {
        const steps = [step({ id: 's1', label: 'Save', final: true })]
        await bench.run({ workflowName: 'Lines', questions: [], steps })
        expect(bench.questions.map(({ title }) => title).slice(0, 2)).toEqual([
          '"Order date" is mandatory and empty',
          '"Order type" is mandatory and empty',
        ])
      },
    ),
  TIMEOUT,
)

it.concurrent(
  'asks about a mandatory field that was another one before',
  () =>
    withBench(
      openBench(apps, '/wizard', () => ({ option: 'add', text: 'Riverton' })),
      async bench => {
        const result = await bench.run({
          workflowName: 'Partner',
          questions: [],
          steps: [
            step({ id: 's1', label: 'Name', action: 'type', sampleData: 'Example Bikes' }),
            step({ id: 's2', label: 'Next' }),
            step({ id: 's3', label: 'Save', final: true }),
          ],
        })
        expect(result.problem).toBeNull()
        expect(bench.questions.map(({ title }) => title)).toEqual(['"City" is mandatory and empty'])
      },
    ),
  TIMEOUT,
)

it.concurrent(
  'does not ask again about a mandatory dropdown that got its step',
  () =>
    withBench(
      openBench(apps, '/priority', () => ({ option: 'add', text: 'High' })),
      async bench => {
        const result = await bench.run({
          workflowName: 'Priority',
          questions: [],
          steps: [step({ id: 's1', label: 'Save', final: true })],
        })
        expect(result.problem).toBeNull()
        expect(bench.questions.map(({ title }) => title)).toEqual(['"Priority" is mandatory and empty'])
        expect(result.records.map(({ performed }) => performed)).toEqual([true, false])
      },
    ),
  TIMEOUT,
)

it.concurrent(
  'makes a selector from a button as it is without the pointer on it',
  () =>
    withBench(
      openBench(apps, '/glasses', () => 'go'),
      async bench => {
        const result = await bench.run({
          workflowName: 'Glasses',
          questions: [],
          steps: [step({ id: 's1', label: 'Site', kind: 'button' }), step({ id: 's2', label: 'Close' })],
        })
        expect(result.problem).toBeNull()
        expect(bench.questions).toHaveLength(1)
        expect(outcomes(result.records)).not.toContain('NEEDS YOU')
        const { selector } = draftOf('Glasses').steps[0]!.selection!
        expect(selector).toContain('Site-field')
        expect(selector).not.toContain('zoomOver')
      },
    ),
  TIMEOUT,
)

const throughSave = (workflowName: string): Plan => ({
  workflowName,
  questions: [],
  steps: [
    step({ id: 's1', label: 'New' }),
    step({ id: 's2', label: 'Office name', action: 'type', sampleData: 'Example Office' }),
    step({ id: 's3', label: 'Country code', action: 'type', sampleData: 'XX' }),
    step({ id: 's4', label: 'Save', final: true }),
    step({ id: 's5', label: 'Labels' }),
  ],
})

it.concurrent(
  'presses a plain Save once when a person allows it at that moment, and never again',
  () =>
    withBench(
      openBench(
        apps,
        '/office',
        ({ title }) => (title.startsWith('Press "Save" once') ? 'press' : 'leave'),
        {},
        { allowSave: 'once' },
      ),
      async bench => {
        const plan = throughSave('Through Save')
        let after = -1
        const result = await bench.run(plan, {
          onLive: (event, { page }) => {
            if (event.type === 'doing' && event.text === 'Clicking "Labels"')
              void page()
                .evaluate(() => (window as unknown as { saves: number }).saves)
                .then(count => (after = count))
          },
        })
        expect(result.problem).toBeNull()
        expect(bench.questions.map(({ title }) => title)).toEqual([
          'Press "Save" once on the test system?',
          // For the preview. A second press is never the tool's.
          'Your turn: press "Save"',
        ])
        expect(after).toBe(1)
        expect(result.records.map(({ performed }) => performed)).toEqual([true, true, true, true, true])
        expect(statusOf(result.records[3]!, 'trigger')).toBe('pass')
        // The person did not press it again, so the preview ends there and says so.
        expect(result.records[4]!.checks).toContainEqual({
          name: 'preview',
          status: 'not-tested',
          detail: 'The step before was pressed once and is not pressed again, so the preview stops there.',
        })
        expect(result.ledger.entries().filter(({ type }) => type === 'save-spent')).toHaveLength(1)
      },
    ),
  TIMEOUT,
)

const pressesSave: Parameters<typeof openBench>[2] = async ({ title }, { context }) => {
  if (title !== 'Your turn: press "Save"') return 'stop'
  const page = context.pages().find(open => open.url().endsWith('#form'))!
  await page.locator('[name="save"]').click()
  // Nobody answers the question. The press is the answer.
  return new Promise<string>(() => undefined)
}

it.concurrent(
  'waits for the person to press Save, in the first pass and in the preview, and goes on by itself',
  () =>
    withBench(openBench(apps, '/office', pressesSave), async bench => {
      let saves = ''
      const result = await bench.run(throughSave('Saved by hand'), {
        onLive: (event, { page }) => {
          if (event.type === 'check' && event.stepId === 's5')
            void page()
              .evaluate(() => localStorage.getItem('saves'))
              .then(count => (saves = count!))
        },
      })
      expect(result.problem).toBeNull()
      expect(bench.questions).toHaveLength(2)
      expect(saves).toBe('2')
      expect(result.records.map(({ performed }) => performed)).toEqual([true, true, true, true, true])
      expect(statusOf(result.records[3]!, 'trigger')).toBe('pass')
      expect(outcomes(result.records)).not.toContain('NEEDS YOU')
    }),
  TIMEOUT,
)

it.concurrent(
  'does not ask for Save again after a repair that comes before it',
  () =>
    withBench(openBench(apps, '/office?twin', pressesSave), async bench => {
      const played: string[] = []
      const result = await bench.run(throughSave('Repaired before Save'), {
        onLive: event => {
          if (event.type === 'doing' && event.text.startsWith('Playing')) played.push(event.stepId!)
        },
      })
      expect(result.problem).toBeNull()
      expect(result.records[1]!.repairs).toContain('Its selector was replaced after the preview.')
      // Once in the first pass and once in the preview. The replay ends when the step after the repair shows up.
      expect(bench.questions).toHaveLength(2)
      expect(played).toEqual(['s1', 's2', 's3', 's4', 's5', 's1', 's2', 's3'])
      expect(
        result.records.map(({ checks }) => checks.find(({ name }) => name === 'preview')?.status),
      ).toEqual(result.records.map(() => 'pass'))
      expect(outcomes(result.records)).not.toContain('NEEDS YOU')
    }),
  TIMEOUT,
)

it.concurrent(
  'goes on without Save when the person does not want to press it, and asks only once',
  () =>
    withBench(
      openBench(
        apps,
        '/office',
        ({ options }) => options.find(({ id }) => /leave|skip/.test(id))?.id ?? 'stop',
      ),
      async bench => {
        const result = await bench.run(throughSave('Without Save'))
        const titles = bench.questions.map(({ title }) => title)
        expect(titles.filter(title => title.includes('press "Save"'))).toHaveLength(1)
        expect(titles.join()).not.toContain('once on the test system')
        expect(result.records[3]).toMatchObject({ performed: false })
        expect(result.records[4]).toMatchObject({ outcome: 'NEEDS YOU', state: 'blocked' })
      },
    ),
  TIMEOUT,
)

it.concurrent(
  'moves a balloon that lies behind something, and only then',
  () =>
    withBench(openBench(apps, '/covered'), async bench => {
      const result = await bench.run({
        workflowName: 'Covered',
        questions: [],
        steps: [step({ id: 's1', label: 'Choose' })],
      })
      expect({ problem: result.problem, questions: bench.questions }).toEqual({
        problem: null,
        questions: [],
      })
      expect(statusOf(result.records[0]!, 'balloon')).toBe('pass')
      expect(draftOf('Covered').steps[0]!.look.side).toBe('TOP')
      expect(result.records[0]!.repairs.join()).toContain('top side')
    }),
  TIMEOUT,
)

it.concurrent(
  'notices that a selector also finds a control on the screen before, and takes a better one',
  () =>
    withBench(openBench(apps, '/office'), async bench => {
      const result = await bench.run({
        workflowName: 'Look-alike',
        questions: [],
        steps: [step({ id: 's1', label: 'New' }), step({ id: 's2', label: 'Close' })],
      })
      expect({ problem: result.problem, questions: bench.questions }).toEqual({
        problem: null,
        questions: [],
      })
      expect(statusOf(result.records[1]!, 'next-screen')).toBe('pass')
      expect(draftOf('Look-alike').steps[1]!.selection!.selector).toContain('close-form')
    }),
  TIMEOUT,
)

it.concurrent(
  'goes back to an early step of a long workflow, which Studio shows outside of its window by then',
  () =>
    withBench(openBench(apps, '/office'), async bench => {
      const controls = ['New', 'Close', 'Settings', 'Regions', 'Add region'].map((label, index) =>
        step({ id: `s${index + 1}`, label }),
      )
      const messages = ['One', 'Two', 'Three', 'Four', 'Five'].map(label =>
        step({ id: label, label, action: 'message' }),
      )
      const result = await bench.run({
        workflowName: 'Long way back',
        questions: [],
        steps: [...controls, ...messages],
      })
      expect({ problem: result.problem, questions: bench.questions }).toEqual({
        problem: null,
        questions: [],
      })
      expect(statusOf(result.records[1]!, 'next-screen')).toBe('pass')
      expect(draftOf('Long way back').steps[1]!.selection!.selector).toContain('close-form')
    }),
  TIMEOUT,
)

it.concurrent(
  'does not take the tab in which a person signs in to Studio for the application',
  () =>
    withBench(
      openBench(apps, '/office', () => 'stop', { signedOut: true, accounts: [['Test application']] }),
      async bench => {
        const run = bench.run({
          workflowName: 'After signing in',
          questions: [],
          steps: [step({ id: 's1', label: 'New' })],
        })
        const asked = () => bench.told.filter(said => said.startsWith('Sign in'))
        await vi.waitFor(() => expect(asked()).toHaveLength(1), { timeout: 20_000 })
        const studio = bench.session.context.pages().find(page => page.url().startsWith('chrome-extension:'))
        await studio!.getByRole('button', { name: 'Log in' }).click()
        const result = await run
        expect({ problem: result.problem, questions: bench.questions }).toEqual({
          problem: null,
          questions: [],
        })
        expect(asked()).toHaveLength(1)
      },
    ),
  TIMEOUT,
)

it.concurrent.each(['after', 'before'])(
  'asks before it closes a second tab of the application, opened %s its own',
  opensTwice =>
    withBench(
      openBench(apps, '/office', () => 'keep', { opensTwice }),
      async bench => {
        const result = await bench.run({
          workflowName: `Two tabs, ${opensTwice}`,
          questions: [],
          steps: [step({ id: 's1', label: 'New' })],
        })
        expect(result.problem).toBeNull()
        expect(bench.questions.map(({ title }) => title)).toEqual(['Two tabs show the application'])
      },
    ),
  TIMEOUT,
)
