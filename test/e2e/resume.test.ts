import type { Page } from 'playwright'
import { afterAll, beforeAll, expect, it } from 'vitest'
import type { Session } from '../../src/browser/session.js'
import type { LiveEvent } from '../../src/core/live.js'
import type { Plan, PlanStep } from '../../src/core/plan.js'
import { readStoredWorkflow } from '../../src/studio/stored.js'
import { startFixtureApps, type FixtureApps } from '../fixtures/apps/server.js'
import { openBench, step, type Bench } from './harness.js'

const TIMEOUT = 120_000
let apps: FixtureApps
beforeAll(async () => {
  apps = await startFixtureApps()
})
afterAll(() => apps.close())

const NEW = step({ id: 's1', label: 'New', name: 'Start an office' })
const NAME = step({
  id: 's2',
  label: 'Office name',
  action: 'type',
  sampleData: 'Example Office',
  name: 'Enter the name',
})
const CLOSE = step({ id: 's3', label: 'Close', name: 'Close the form' })
const planOf = (workflowName: string, steps: PlanStep[]): Plan => ({ workflowName, steps, questions: [] })
const rawDraft = (name: string) => [...apps.drafts.values()].find(({ locales }) => locales[0]?.name === name)!
const namesIn = (name: string) => readStoredWorkflow(rawDraft(name))!.steps.map(step => step.name)
const said = (event: LiveEvent, start: string) => event.type === 'doing' && event.text.startsWith(start)
const startsAt =
  (words: string, act: () => void) =>
  (event: LiveEvent): void => {
    if (said(event, words)) act()
  }

/** Runs the plan and stops it as soon as it says that it does this. */
async function stoppedAt(bench: Bench, plan: Plan, words: string) {
  const stopper = new AbortController()
  const result = await bench.run(plan, {
    signal: stopper.signal,
    onLive: startsAt(words, () => stopper.abort()),
  })
  expect(result.status).toBe('stopped')
  return result
}

it.concurrent(
  'asks before it takes out a step that somebody added to the draft meanwhile',
  async () => {
    const answers = ['stop', 'remove']
    const bench = await openBench(apps, '/office', () => answers.shift() ?? 'stop')
    const plan = planOf('Added to', [NEW, NAME, CLOSE])
    try {
      const first = await stoppedAt(bench, plan, 'Capturing "Office name"')
      const draft = rawDraft('Added to')
      draft.steps.push({
        ...(draft.steps[0] as object),
        id: 'by-hand',
        sourceId: 'source by-hand',
        order: 2,
        locales: [{ name: 'Added by hand' }],
      })

      const second = await bench.run(plan, { resume: first.ledger.runId })
      expect(second.status).toBe('stopped')
      expect(bench.questions.at(-1)?.detail).toContain('Step 2: Added by hand')
      expect(namesIn('Added to')).toEqual(['Start an office', 'Added by hand'])

      const third = await bench.run(plan, { resume: first.ledger.runId })
      expect(third.problem).toBeNull()
      expect(third.records.map(({ outcome }) => outcome)).toEqual(['PASSED', 'PASSED', 'PASSED'])
      expect(namesIn('Added to')).toEqual(['Start an office', 'Enter the name', 'Close the form'])
      expect(bench.questions).toHaveLength(2)
    } finally {
      await bench.close()
    }
  },
  TIMEOUT,
)

it.concurrent(
  'carries out a step it was stopped at, and does not touch a workflow that took the name',
  async () => {
    const bench = await openBench(apps, '/office')
    const plan = planOf('Stopped at a click', [NEW, NAME, CLOSE])
    try {
      const first = await stoppedAt(bench, plan, 'Clicking "New"')
      expect(first.records[0]).toMatchObject({ state: 'saved', performed: false, outcome: 'NEEDS YOU' })

      const second = await bench.run(plan, { resume: first.ledger.runId })
      expect({ problem: second.problem, questions: bench.questions }).toEqual({
        problem: null,
        questions: [],
      })
      expect(second.records[0]!.performed).toBe(true)
      expect(second.records.map(({ outcome }) => outcome)).toEqual(['PASSED', 'PASSED', 'PASSED'])

      rawDraft('Stopped at a click').sourceId = 'somebody else made this'
      const third = await bench.run(plan, { resume: first.ledger.runId })
      expect(third.problem).toContain('another workflow now')
    } finally {
      await bench.close()
    }
  },
  TIMEOUT,
)

const GONE = step({ id: 's0', label: 'No such thing' })
const inStudio = async ({ context }: Session, act: (popup: Page) => Promise<void>): Promise<string> => {
  await act(context.pages().find(page => page.url().includes('studio-popup'))!)
  return 'skip'
}
const openAnother = (name: string, isUnsaved: boolean) => async (popup: Page) => {
  await popup.locator('[data-qa="studio-popup-tool-form-back-button"]').click()
  if (isUnsaved) await popup.getByRole('button', { name: 'Yes' }).click()
  await popup.locator('[data-qa="studio-popup-content-list-row"]').filter({ hasText: name }).click()
}

it.concurrent.each([
  ['before its first save', 'Ours at once', [GONE, NEW, CLOSE]],
  ['later', 'Ours later', [NEW, GONE, CLOSE]],
])(
  'never saves a workflow of somebody else that is open in Studio %s',
  async (_, ours, steps) => {
    const theirs = `Theirs, not ${ours}`
    const bench = await openBench(apps, '/office', ({ title }, session) =>
      title.startsWith('Where is') ? inStudio(session, openAnother(theirs, steps[0] === GONE)) : 'own',
    )
    try {
      expect((await bench.run(planOf(theirs, [NEW, CLOSE]))).problem).toBeNull()
      const before = structuredClone(rawDraft(theirs))
      const result = await bench.run(planOf(ours, steps))
      expect(bench.questions).toHaveLength(1)
      expect(result.problem).toContain('Another workflow is open in Studio')
      expect(rawDraft(theirs)).toEqual(before)
    } finally {
      await bench.close()
    }
  },
  TIMEOUT,
)

it.concurrent(
  'does not save a workflow of somebody else by playing it',
  async () => {
    const theirs = 'Theirs, half done'
    const bench = await openBench(apps, '/office')
    try {
      expect((await bench.run(planOf(theirs, [NEW, CLOSE]))).problem).toBeNull()
      const before = structuredClone(rawDraft(theirs))
      let isDone = false
      const result = await bench.run(planOf('Ours to play', [NEW, CLOSE]), {
        onPhase: (text, { control }) => {
          if (isDone || !text.startsWith('Preview')) return
          isDone = true
          void inStudio(bench.session, async popup => {
            // The tool opens its own draft again before it plays it.
            await popup.waitForResponse(
              response => response.request().method() === 'GET' && /workflow\/[^/]+$/.test(response.url()),
            )
            control.pause()
            await popup.waitForTimeout(1_000)
            await openAnother(theirs, false)(popup)
            await popup.locator('[data-qa="studio-popup-workflow-name-input"]').fill('Theirs, half typed')
          }).then(() => control.resume())
        },
      })
      expect(result.problem).toContain('Another workflow is open in Studio')
      expect(rawDraft(theirs)).toEqual(before)
    } finally {
      await bench.close()
    }
  },
  TIMEOUT,
)

it.concurrent(
  'asks whether the draft is its own when somebody pressed Save in Studio before it did',
  async () => {
    const bench = await openBench(apps, '/two-cities', ({ title }, session) =>
      title.startsWith('Where is')
        ? inStudio(session, async popup => {
            const saved = popup.waitForResponse(response => response.url().endsWith('/workflow'))
            await popup.getByRole('button', { name: 'Save', exact: true }).click()
            await saved
          })
        : 'own',
    )
    try {
      const country = step({ id: 's1', label: 'Country', action: 'type', sampleData: 'XX', name: 'Enter it' })
      const result = await bench.run(planOf('Saved by hand', [country, GONE, CLOSE]))
      expect(bench.questions.map(({ title }) => title)).toEqual([
        'Where is "No such thing"?',
        'Did somebody press Save in Studio for the workflow of this run?',
      ])
      expect(bench.questions[1]!.detail).toContain('with the steps "')
      expect(result).toMatchObject({ status: 'finished', problem: null })
      expect(namesIn('Saved by hand')).toEqual(['Enter it', 'Close the form'])
    } finally {
      await bench.close()
    }
  },
  TIMEOUT,
)

it.concurrent(
  'does not call a step passed that cannot be carried out in the preview',
  async () => {
    const bench = await openBench(apps, '/office', () => 'leave')
    try {
      const result = await bench.run(planOf('Stuck in the preview', [NEW, NAME, CLOSE]), {
        onLive: (event, person) => {
          // By now it worked once. From here, the field gives the cursor away.
          if (said(event, 'Playing step 2'))
            void person.page().evaluate(() => {
              addEventListener('focusin', ({ target }) => (target as HTMLElement).blur())
            })
        },
      })
      expect(bench.questions).toHaveLength(1)
      expect(bench.questions[0]).toMatchObject({ title: 'The preview did not get through' })
      expect(result.records.map(({ outcome }) => outcome)).toEqual(['PASSED', 'NEEDS YOU', 'NEEDS YOU'])
      expect(result.records[1]!.checks.find(({ name }) => name === 'preview')?.detail).toContain(
        'did not keep the cursor',
      )
    } finally {
      await bench.close()
    }
  },
  TIMEOUT,
)

it.concurrent(
  'does nothing on an address that nobody allowed, and does not go on without it',
  async () => {
    const allowedHosts = [new URL(apps.outer).host]
    const bench = await openBench(apps, '/portal', () => 'stop', {}, { allowedHosts })
    try {
      const result = await bench.run(planOf('Not allowed', [step({ id: 's1', label: 'Common' })]))
      expect(bench.questions.map(({ title }) => title)).toEqual([
        `May the tool work on ${new URL(apps.inner).host}, too?`,
      ])
      expect(result).toMatchObject({ status: 'stopped', workflowId: null })
      expect(result.records.map(({ performed }) => performed)).toEqual([false])
    } finally {
      await bench.close()
    }
  },
  TIMEOUT,
)
