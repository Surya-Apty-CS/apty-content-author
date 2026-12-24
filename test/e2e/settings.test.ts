import { afterAll, beforeAll, expect, it } from 'vitest'
import type { Assistant, Correction } from '../../src/ai/assistant.js'
import type { Branch, Plan, PlanStep } from '../../src/core/plan.js'
import type { Ledger } from '../../src/core/ledger.js'
import type { LiveEvent } from '../../src/core/live.js'
import { branchStep } from '../../src/orchestrator/corrections.js'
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
const withBench = async (bench: Promise<Bench>, work: (bench: Bench) => Promise<void>) => {
  const open = await bench
  try {
    await work(open)
  } finally {
    await open.close()
  }
}
/** A second try can hide that the first one went wrong, and it costs seconds each time. */
const triedAgain = (ledger: Ledger) =>
  ledger.entries().flatMap(entry => (entry.type === 'retry' ? [`${entry.stepId}: ${entry.detail}`] : []))
const said = (event: LiveEvent, start: string) => event.type === 'doing' && event.text.startsWith(start)

const NEW = { id: 's1', label: 'New', name: 'Start an office', text: 'Click New.' }
const NAME = {
  id: 's2',
  label: 'Office name',
  action: 'type' as const,
  sampleData: 'Example Office',
  name: 'Enter the name',
}
const COUNTRY = {
  id: 's3',
  label: 'Country code',
  action: 'type' as const,
  sampleData: 'XX',
  name: 'Enter the country',
}
const CLOSE = { id: 's4', label: 'Close', name: 'Close the form' }
const message = (changes: Omit<Parameters<typeof step>[0], 'label'>) =>
  step({ action: 'message', label: 'Message', ...changes })
const branch = (id: string, plan: Plan, changes: Partial<Branch>): PlanStep => ({
  ...branchStep(plan, {
    rule: 'User is new',
    to: 'end',
    stepId: null,
    workflow: null,
    step: null,
    ...changes,
  }),
  id,
  source: 'Asked for',
})
const planOf = (workflowName: string, steps: PlanStep[]): Plan => ({ workflowName, steps, questions: [] })
const understanding = (answers: Record<string, Correction>): Assistant => ({
  plan: () => Promise.reject(new Error('not used')),
  choose: async () => ({ choice: null, reason: '' }),
  understand: async words => Object.entries(answers).find(([word]) => words.includes(word))![1],
})

it.concurrent(
  'enters every setting of a step, reads it back from the server, and sees it in the preview',
  () =>
    withBench(openBench(apps, '/office'), async bench => {
      const plan = planOf('All settings', [
        step({
          ...NEW,
          settings: {
            highlight: 'blink',
            colour: 3,
            side: 'RIGHT',
            distance: 12,
            scroll: false,
            offScreen: true,
            startRule: 'User is new',
            buttons: [
              { label: 'Watch how', as: 'button', opens: 'video', target: 'How to approve', step: null },
              { label: 'Read more', as: 'link', opens: 'link', target: 'Intranet page', step: null },
              {
                label: 'Reject instead',
                as: 'link',
                opens: 'workflow',
                target: 'Reject an invoice',
                step: 'Open the list',
              },
            ],
          },
        }),
        step({ ...NAME, optional: true, settings: { highlight: 'highlight', wait: 7 } }),
        step({ ...COUNTRY, settings: { highlight: 'focus', entryRule: 'User is an approver' } }),
        step(CLOSE),
      ])
      const { records, problem, ledger } = await bench.run(plan)
      expect({ problem, questions: bench.questions, again: triedAgain(ledger) }).toEqual({
        problem: null,
        questions: [],
        again: [],
      })
      expect(records.map(({ outcome }) => outcome)).toEqual(['PASSED', 'PASSED', 'PASSED', 'PASSED'])
      const { steps } = draftOf('All settings')
      expect(steps[0]!.look).toEqual({
        highlight: 'blink',
        colour: 3,
        side: 'RIGHT',
        distance: 12,
        scroll: false,
        offScreen: true,
        wait: null,
        hasEntryRule: false,
        hasStartRule: true,
        buttons: [
          { label: 'Watch how', as: 'button', opens: 'video', hasTarget: true },
          { label: 'Read more', as: 'link', opens: 'link', hasTarget: true },
          { label: 'Reject instead', as: 'link', opens: 'workflow', hasTarget: true },
        ],
        at: { x: 50, y: 50 },
      })
      expect(steps[1]).toMatchObject({ optional: true, look: { highlight: 'highlight', wait: 7 } })
      expect(steps[2]!.look).toMatchObject({ highlight: 'focus', hasEntryRule: true })
      expect(steps[3]!.look).toMatchObject({ highlight: 'none', side: null, scroll: true })
      const looks = records.map(({ checks }) => checks.find(({ name }) => name === 'look')?.status)
      expect(looks).toEqual(['pass', 'pass', 'pass', undefined])
    }),
  TIMEOUT,
)

it.concurrent(
  "follows a person's rules in every step, by what each control really is",
  () =>
    withBench(openBench(apps, '/portal'), async bench => {
      const rule = { line: 'As said', kinds: [], actions: [], label: null, position: 'any' as const }
      const result = await bench.run({
        workflowName: 'By the rules',
        questions: [],
        rules: {
          settings: [
            { ...rule, setting: 'highlight', value: 'highlight' },
            { ...rule, kinds: ['menu-item'], setting: 'highlight', value: 'blink' },
            { ...rule, kinds: ['button'], setting: 'advance', value: 'next' },
            { ...rule, position: 'last', setting: 'side', value: 'bottom' },
          ],
          wording: [],
          unused: [],
        },
        steps: [
          step({ id: 's1', label: 'Common' }),
          step({ id: 's2', label: 'Master Data', menuPath: ['Common'] }),
          step({ id: 's3', label: 'Business Partners', menuPath: ['Common', 'Master Data'] }),
          step({ id: 's4', label: 'New', settings: { highlight: 'none' }, own: ['highlight'] }),
          step({ id: 's5', label: 'Name', action: 'type', sampleData: 'Example Bikes' }),
        ],
      })
      expect({ problem: result.problem, questions: bench.questions }).toEqual({
        problem: null,
        questions: [],
      })
      const { steps } = draftOf('By the rules')
      expect(steps.map(({ name, look, triggers }) => [name, look.highlight, look.side, triggers[0]])).toEqual(
        [
          ['Do s1 Common', 'blink', null, 'CLICK_ELEMENT'],
          ['Do s2 Master Data', 'blink', null, 'CLICK_ELEMENT'],
          ['Do s3 Business Partners', 'blink', null, 'CLICK_ELEMENT'],
          ['Do s4 New', 'none', null, 'CLICK_NEXT'],
          ['Do s5 Name', 'highlight', 'BOTTOM', 'CLICK_NEXT'],
        ],
      )
      expect(result.records.map(({ outcome }) => outcome)).not.toContain('NEEDS YOU')
    }),
  TIMEOUT,
)

it.concurrent(
  'puts messages and a branch in their places, and plays the way on which the rule does not hold',
  () =>
    withBench(openBench(apps, '/office', undefined, { losesCard: true }), async bench => {
      const steps = [
        message({
          id: 'm1',
          name: 'Welcome',
          text: 'This shows a new office.',
          settings: { place: 'top-right' },
        }),
        step(NEW),
        step(NAME),
        step(COUNTRY),
        message({ id: 'm2', name: 'Nearly done', text: 'Only one step left.' }),
        step(CLOSE),
      ]
      const base = planOf('With a branch', steps)
      const split = branch('b1', base, { to: 'step', stepId: 's4' })
      const plan = { ...base, steps: [...steps.slice(0, 3), split, ...steps.slice(3)] }
      const { records, problem, ledger } = await bench.run(plan)
      expect({ problem, questions: bench.questions, again: triedAgain(ledger) }).toEqual({
        problem: null,
        questions: [],
        again: [],
      })
      expect(records.map(({ outcome }) => outcome)).toEqual(Array(7).fill('PASSED'))
      const draft = draftOf('With a branch')
      expect(draft.steps.map(({ kind, name }) => (kind === 'branch' ? 'branch' : name))).toEqual([
        'Welcome',
        'Start an office',
        'Enter the name',
        'branch',
        'Enter the country',
        'Nearly done',
        'Close the form',
      ])
      expect(draft.steps[0]).toMatchObject({
        kind: 'message',
        text: 'This shows a new office.',
        look: { at: { x: 100, y: 0 } },
      })
      expect(draft.steps[5]!.text).toBe('Only one step left.')
      expect(draft.steps[3]!.branch).toEqual({ hasRule: true, to: 'step', order: 7 })
      expect(records[3]!.checks.find(({ name }) => name === 'preview')?.detail).toContain('did not hold')
      expect(records[3]!.note).toContain('Only one way of this branch was played')
    }),
  TIMEOUT,
)

it.concurrent(
  'follows a branch whose rule holds, and does not call the steps it passes over tested',
  () =>
    withBench(
      openBench(apps, '/office', () => 'stop', { holds: ['User is new'], losesMenu: true }),
      async bench => {
        const steps = [step(NEW), step(NAME), step(COUNTRY), step(CLOSE)]
        const base = planOf('Rule holds', steps)
        const split = branch('b1', base, { to: 'step', stepId: 's4' })
        const jump = { ...base, steps: [steps[0]!, split, ...steps.slice(1)] }
        const { records, problem, ledger } = await bench.run(jump)
        expect({ problem, again: triedAgain(ledger) }).toEqual({ problem: null, again: [] })
        const preview = records.map(({ checks }) => checks.find(({ name }) => name === 'preview')!)
        expect(preview.map(({ status }) => status)).toEqual([
          'pass',
          'pass',
          'not-tested',
          'not-tested',
          'pass',
        ])
        expect(preview[2]!.detail).toBe('A branch led past this step, so it was not played.')
        expect(records[2]!.outcome).toBe('NEEDS YOU')

        const end = {
          ...jump,
          workflowName: 'Ends early',
          steps: [steps[0]!, branch('b1', base, {}), ...steps.slice(1)],
        }
        const early = await bench.run(end)
        expect(early.problem).toBeNull()
        expect(early.records[1]!.checks.find(({ name }) => name === 'preview')?.detail).toContain(
          'went on to the end',
        )
        expect(early.records.at(-1)!.outcome).toBe('NEEDS YOU')
      },
    ),
  TIMEOUT,
)

it.concurrent(
  'previews from the first step in spite of an entry point, and leads into another workflow',
  () =>
    withBench(
      openBench(apps, '/office', () => 'stop', { holds: ['User is an approver'] }),
      async bench => {
        const second = { ...NEW, id: 's2', name: 'Really start' }
        const plan = planOf('Second door', [
          step({ id: 's1', label: 'Settings', name: 'Open the settings' }),
          step({ ...second, settings: { entryRule: 'User is an approver' } }),
          step(COUNTRY),
          step(CLOSE),
        ])
        const { records, problem, ledger } = await bench.run(plan)
        expect({ problem, again: triedAgain(ledger) }).toEqual({ problem: null, again: [] })
        const isDone = (done: typeof records) => {
          expect(done.map(({ outcome }) => outcome)).toEqual(['PASSED', 'PASSED', 'PASSED', 'PASSED'])
          expect(done.map(({ state }) => state)).toEqual(Array(4).fill('previewed'))
          expect(done[1]!.note).toContain('went in after the preview')
          const entries = draftOf('Second door').steps.map(({ look }) => look.hasEntryRule)
          expect(entries).toEqual([false, true, false, false])
        }
        isDone(records)
        // Now the draft has the entry point from the start.
        const resumed = await bench.run(plan, { resume: ledger.runId })
        expect(resumed.problem).toBeNull()
        isDone(resumed.records)

        const steps = [step(NEW), step(COUNTRY), step(CLOSE)]
        const away = branch('b1', planOf('x', steps), {
          rule: 'User is an approver',
          to: 'workflow',
          workflow: 'Reject an invoice',
          step: 'Reject it',
        })
        const other = await bench.run(planOf('Elsewhere', [steps[0]!, away, ...steps.slice(1)]))
        expect(other.problem).toBeNull()
        expect(other.records[1]!.checks.find(({ name }) => name === 'preview')?.detail).toContain(
          'another workflow',
        )
        expect(draftOf('Elsewhere').steps[1]!.branch).toEqual({ hasRule: true, to: 'workflow', order: null })
      },
    ),
  TIMEOUT,
)

it.concurrent(
  'works in a narrow window as well, where the workflow settings are a screen of their own',
  () =>
    withBench(
      openBench(apps, '/office', () => 'stop', { narrow: true }),
      async bench => {
        const { records, problem, ledger } = await bench.run(
          planOf('Narrow', [step(NEW), step(COUNTRY), step(CLOSE)]),
        )
        expect({ problem, again: triedAgain(ledger) }).toEqual({ problem: null, again: [] })
        expect(records.map(({ outcome }) => outcome)).toEqual(['PASSED', 'PASSED', 'PASSED'])
      },
    ),
  TIMEOUT,
)

it.concurrent(
  'goes on after a stop between a message and a branch, without a second message',
  () =>
    withBench(openBench(apps, '/office'), async bench => {
      const steps = [
        message({ id: 'm1', name: 'Welcome', text: 'Hello.' }),
        step(NEW),
        step(COUNTRY),
        step(CLOSE),
      ]
      const base = planOf('Stopped between', steps)
      const plan = { ...base, steps: [steps[0]!, steps[1]!, branch('b1', base, {}), ...steps.slice(2)] }
      const stopper = new AbortController()
      const first = await bench.run(plan, {
        signal: stopper.signal,
        onLive: event => said(event, 'Adding "If') && stopper.abort(),
      })
      expect(first.status).toBe('stopped')
      const second = await bench.run(plan, { resume: first.ledger.runId })
      expect({ problem: second.problem, questions: bench.questions }).toEqual({
        problem: null,
        questions: [],
      })
      expect(second.records.map(({ outcome }) => outcome)).toEqual(Array(5).fill('PASSED'))
      expect(draftOf('Stopped between').steps.map(({ kind }) => kind)).toEqual([
        'message',
        'control',
        'branch',
        'control',
        'control',
      ])
    }),
  TIMEOUT,
)

it.concurrent(
  'asks when Studio has no such rule or content, and does without it only when told to',
  () =>
    withBench(
      openBench(apps, '/office', ({ title }) =>
        title.startsWith('Studio does not offer') ? 'leave' : 'stop',
      ),
      async bench => {
        const steps = [
          step({
            ...NEW,
            settings: {
              entryRule: 'Nobody made this',
              buttons: ['Lost film', 'Unfinished film'].map((target, index) => ({
                label: `Watch ${index + 1}`,
                as: 'button',
                opens: 'video',
                target,
                step: null,
              })),
            },
          }),
          step(COUNTRY),
          step(CLOSE),
        ]
        const lost = branch('b1', planOf('x', steps), { rule: 'Also missing' })
        const plan = planOf('Without them', [steps[0]!, lost, ...steps.slice(1)])
        const { records, problem, ledger } = await bench.run(plan)
        expect({ problem, again: triedAgain(ledger) }).toEqual({ problem: null, again: [] })
        expect(bench.questions.map(({ title }) => title)).toEqual([
          'Studio does not offer "Lost film"',
          'Studio does not offer "Unfinished film"',
          'Studio does not offer "Also missing"',
          'Studio does not offer "Nobody made this"',
        ])
        expect(bench.questions[1]!.detail).toContain('in grey')
        expect(records[0]!.note).toContain('left out')
        expect(records[1]).toMatchObject({ state: 'blocked', outcome: 'NEEDS YOU' })
        const draft = draftOf('Without them')
        expect(draft.steps.map(({ kind }) => kind)).toEqual(['control', 'control', 'control'])
        expect(draft.steps[0]!.look).toMatchObject({ buttons: [], hasEntryRule: false })
      },
    ),
  TIMEOUT,
)

it.concurrent(
  'changes settings, messages and branches while it runs, also in steps that are saved',
  () =>
    withBench(openBench(apps, '/office', undefined, { losesMenu: true }), async bench => {
      const assistant = understanding({
        blink: { kind: 'setting', stepId: 's1', setting: 'highlight', value: 'blink' },
        'extra button': {
          kind: 'setting',
          stepId: 's1',
          setting: 'button',
          value: 'Watch > video > How to approve',
        },
        'approver branch': {
          kind: 'add-branch',
          afterStepId: 's1',
          rule: 'User is an approver',
          target: 'end',
        },
        'no welcome': { kind: 'remove-step', stepId: 'm1' },
      })
      const readMore = {
        label: 'Read more',
        as: 'link',
        opens: 'link',
        target: 'Intranet page',
        step: null,
      } as const
      const plan = planOf('Changed on the way', [
        message({ id: 'm1', name: 'Welcome', text: 'Hello.' }),
        step({ ...NEW, settings: { buttons: [readMore] } }),
        step(COUNTRY),
        step(CLOSE),
      ])
      const words = [
        'make step 2 blink',
        'an extra button for How to approve',
        'approver branch: User is an approver',
      ]
      let isPlayed = false
      const { records, problem, ledger } = await bench.run(plan, {
        assistant,
        procedure: plan.steps.map(({ source }) => source).join('\n'),
        onLive: (event, { say }) => {
          if (words.length > 0 && said(event, 'Filling in')) {
            for (const text of words.splice(0)) void say(text)
          } else if (!isPlayed && said(event, 'Playing step 4')) {
            isPlayed = true
            void say('no welcome, please')
          }
        },
      })
      expect({ problem, questions: bench.questions, again: triedAgain(ledger) }).toEqual({
        problem: null,
        questions: [],
        again: [],
      })
      const draft = draftOf('Changed on the way')
      expect(draft.steps.map(({ kind }) => kind)).toEqual(['control', 'branch', 'control', 'control'])
      expect(draft.steps[0]!.look).toMatchObject({
        highlight: 'blink',
        buttons: [{ label: 'Read more' }, { label: 'Watch' }],
      })
      expect(draft.steps[1]!.branch).toMatchObject({ hasRule: true, to: 'end' })
      expect(records.map(({ outcome }) => outcome)).toEqual(['PASSED', 'PASSED', 'PASSED', 'PASSED'])
    }),
  TIMEOUT,
)
