import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { Assistant, Correction } from '../../src/ai/assistant.js'
import type { LiveEvent } from '../../src/core/live.js'
import { DraftStepSchema, type Plan } from '../../src/core/plan.js'
import { AuthoringError } from '../../src/core/types.js'
import { readStoredWorkflow } from '../../src/studio/stored.js'
import { startFixtureApps, type FixtureApps } from '../fixtures/apps/server.js'
import { openBench, step, type Bench } from './harness.js'

const TIMEOUT = 150_000
let apps: FixtureApps
beforeAll(async () => {
  apps = await startFixtureApps()
})
afterAll(() => apps.close())

const draftOf = (name: string) =>
  readStoredWorkflow([...apps.drafts.values()].find(({ locales }) => locales[0]?.name === name))!
const namesIn = (name: string) => draftOf(name).steps.map(stored => stored.name)
const outcomes = (records: Array<{ outcome: unknown }>) => records.map(({ outcome }) => outcome)
const said = (event: LiveEvent, start: string) => event.type === 'doing' && event.text.startsWith(start)

/** An assistant that only understands corrections, each by a word in it. */
const understanding = (answers: Record<string, Correction>): Assistant => ({
  plan: () => Promise.reject(new Error('not used')),
  choose: async () => ({ choice: null, reason: '' }),
  understand: async words => Object.entries(answers).find(([word]) => words.includes(word))![1],
})

const office = (workflowName: string, name = 'Example Office'): Plan => ({
  workflowName,
  questions: [],
  steps: [
    step({ id: 's1', label: 'New', name: 'Click New', text: 'Click New.' }),
    step({ id: 's2', label: 'Office name', action: 'type', sampleData: name, name: 'Enter the name' }),
    step({ id: 's3', label: 'Country code', action: 'type', sampleData: 'XX', name: 'Enter the country' }),
    step({ id: 's4', label: 'Close', name: 'Close the form' }),
  ],
})
/** With a button that only the person presses, and steps on the screen after it. */
const withSave = (name: string): Plan => {
  const { steps, ...plan } = office(name)
  return {
    ...plan,
    steps: [
      ...steps.slice(0, 3),
      step({ id: 's4', label: 'Save', final: true, name: 'Save the office' }),
      step({ id: 's5', label: 'Labels', name: 'Print labels' }),
      step({ id: 's6', label: 'Settings', name: 'Open the settings' }),
    ],
  }
}

const benched =
  (work: (bench: Bench) => Promise<void>, answers: Record<string, string> = {}, place = '/office') =>
  async (): Promise<void> => {
    const bench = await openBench(
      apps,
      place,
      ({ title }) => Object.entries(answers).find(([start]) => title.startsWith(start))?.[1] ?? 'leave',
    )
    try {
      await work(bench)
    } finally {
      await bench.close()
    }
  }
const OTHER = understanding({
  wrong: { kind: 'other-control', stepId: 's1', description: 'Regions', section: null },
})

describe('a step that a person says is about another control', () => {
  it.concurrent(
    'does not pass on the old one when the right one is not found',
    benched(async bench => {
      const plan = office('Wrong control')
      plan.steps[0]!.name = 'Start an office'
      const result = await bench.run(plan, {
        assistant: OTHER,
        onLive: (event, { say }) => {
          if (said(event, 'Looking for "Country code"')) void say('step 1 is wrong, take Regions')
        },
      })
      expect(result.problem).toBeNull()
      expect(result.records[0]!.outcome).toBe('NEEDS YOU')
      expect(result.records[0]!.checks).toContainEqual({
        name: 'meaning',
        status: 'fail',
        detail: 'You said that it is about another control, which was not found yet.',
      })
    }),
    TIMEOUT,
  )

  it.concurrent(
    'does not keep a stopped run from being resumed',
    benched(async bench => {
      const stopper = new AbortController()
      const plan = office('Wrong control, stopped')
      const first = await bench.run(plan, {
        signal: stopper.signal,
        assistant: OTHER,
        onLive: (event, { say }) => {
          if (said(event, 'Looking for "Country code"')) void say('step 1 is wrong, take Regions')
          if (said(event, 'Looking for "Close"')) stopper.abort()
        },
      })
      expect(first.status).toBe('stopped')
      const second = await bench.run(plan, { resume: first.ledger.runId })
      expect(second.problem).toBeNull()
      expect(outcomes(second.records)).toEqual(['NEEDS YOU', 'PASSED', 'PASSED', 'PASSED'])
      expect(namesIn('Wrong control, stopped')[0]).toBe('Click Regions')
    }),
    TIMEOUT,
  )

  const withHelp = (name: string): Plan => {
    const { steps, ...plan } = office(name)
    return { ...plan, steps: [step({ id: 'h', label: 'Help', name: 'Click Help' }), ...steps] }
  }
  const about = (description: string) =>
    understanding({ wrong: { kind: 'other-control', stepId: 'h', description, section: null } })
  const selectorsIn = (name: string) => draftOf(name).steps.map(({ selection }) => selection?.selector)

  it.concurrent(
    'gets the right one in the preview, also after a stop',
    benched(
      async bench => {
        const stopper = new AbortController()
        const plan = withHelp('Guide, not help')
        const first = await bench.run(plan, {
          signal: stopper.signal,
          assistant: about('Guide'),
          onLive: (event, { say, page }) => {
            // So that it is not on the screen when the person says it.
            if (said(event, 'Looking for "Country code"'))
              void page()
                .evaluate(() => document.querySelector('[name="guide"]')?.remove())
                .then(() => say('step 1 is wrong, take Guide'))
            if (said(event, 'Looking for "Close"')) stopper.abort()
          },
        })
        expect(first.status).toBe('stopped')
        expect(bench.told.join()).toContain('Its screen is not open now.')
        const second = await bench.run(plan, { resume: first.ledger.runId })
        expect({ problem: second.problem, questions: bench.questions }).toEqual({
          problem: null,
          questions: [],
        })
        expect(outcomes(second.records)).toEqual(Array(5).fill('PASSED'))
        expect(namesIn('Guide, not help')[0]).toBe('Click Guide')
        expect(selectorsIn('Guide, not help')[0]).toContain('guide')
      },
      {},
      '/office-more',
    ),
    TIMEOUT,
  )

  it.concurrent.each([
    ['before', 'Saving and checking the draft'],
    ['after', 'meaning'],
  ])(
    'gets the right one when the run is stopped right %s Studio has it',
    async (when, sign) => {
      const bench = await openBench(apps, '/office-more', () => 'leave')
      try {
        const stopper = new AbortController()
        const plan = withHelp(`Guide, ${when}`)
        let isChanging = false
        const first = await bench.run(plan, {
          signal: stopper.signal,
          assistant: about('Guide'),
          onLive: (event, { say }) => {
            if (said(event, 'Looking for "Country code"')) void say('step 1 is wrong, take Guide')
            if (event.type === 'plan-changed') isChanging = true
            if (isChanging && event.type === 'check' && event.name === sign && event.status === 'pass')
              stopper.abort()
          },
          onPhase: text => {
            if (isChanging && text === sign) stopper.abort()
          },
        })
        expect(first.status).toBe('stopped')
        expect(selectorsIn(`Guide, ${when}`)[0]).toContain(when === 'before' ? 'help' : 'guide')
        const second = await bench.run(plan, { resume: first.ledger.runId })
        expect({ problem: second.problem, questions: bench.questions }).toEqual({
          problem: null,
          questions: [],
        })
        expect(outcomes(second.records)).toEqual(Array(5).fill('PASSED'))
        expect(second.records[0]).toMatchObject({ target: { label: 'Guide' } })
        expect(selectorsIn(`Guide, ${when}`)[0]).toContain('guide')
      } finally {
        await bench.close()
      }
    },
    TIMEOUT,
  )

  it.concurrent(
    'gets the right one after a stop, also when the old one has left the screen',
    benched(
      async bench => {
        const stopper = new AbortController()
        const plan = withHelp('Settings, not new')
        let isChanging = false
        const first = await bench.run(plan, {
          signal: stopper.signal,
          assistant: understanding({
            wrong: { kind: 'other-control', stepId: 's1', description: 'Settings', section: null },
          }),
          onLive: (event, { say }) => {
            if (said(event, 'Looking for "Country code"')) void say('step 2 is wrong, take Settings')
            if (event.type === 'plan-changed') isChanging = true
          },
          onPhase: text => {
            if (isChanging && text === 'Saving and checking the draft') stopper.abort()
          },
        })
        expect(first.status).toBe('stopped')
        expect(selectorsIn('Settings, not new')[1]).not.toContain('settings')
        const second = await bench.run(plan, { resume: first.ledger.runId })
        expect(second.problem).toBeNull()
        expect(bench.questions.map(({ title }) => title)).not.toContain('Some steps could not be put right')
        expect(second.records[1]).toMatchObject({ outcome: 'PASSED', target: { label: 'Settings' } })
        expect(selectorsIn('Settings, not new')[1]).toContain('settings')
      },
      {},
      '/office-more',
    ),
    TIMEOUT,
  )

  it.concurrent(
    'gets the lookup button of another field at once',
    benched(
      async bench => {
        const steps = [
          step({ id: 'h', label: 'Item', kind: 'button', name: 'Look up the item' }),
          step({ id: 's1', label: 'Next page' }),
          step({ id: 's2', label: 'Close' }),
        ]
        const plan: Plan = { workflowName: 'Site, not item', questions: [], steps }
        const result = await bench.run(plan, {
          assistant: about('Site'),
          onLive: (event, { say }) => {
            if (said(event, 'Looking for "Next page"')) void say('step 1 is wrong, take the one beside Site')
          },
        })
        expect(result.problem).toBeNull()
        expect(bench.told.join()).not.toContain('Its screen is not open now.')
        expect(result.records[0]!.outcome).toBe('PASSED')
        expect(selectorsIn('Site, not item')[0]).toContain('Site')
      },
      {},
      '/lookups',
    ),
    TIMEOUT,
  )

  it.concurrent(
    'does not lead a resumed run to a field of the same name in another section',
    benched(
      async bench => {
        const stopper = new AbortController()
        const plan: Plan = {
          workflowName: 'Two cities',
          questions: [],
          steps: [
            step({ id: 'h', label: 'Help' }),
            step({
              id: 's1',
              label: 'City',
              section: 'Shipping address',
              action: 'type',
              sampleData: 'Dover',
            }),
            step({ id: 's2', label: 'Country', action: 'type', sampleData: 'XX' }),
            step({ id: 's3', label: 'Close' }),
          ],
        }
        const first = await bench.run(plan, {
          signal: stopper.signal,
          assistant: about('Guide'),
          onLive: (event, { say }) => {
            // Saves the open steps, too, with the selector that Studio made and nobody checked yet.
            if (said(event, 'Looking for "Country"')) void say('step 1 is wrong, take Guide')
            if (said(event, 'Looking for "Close"')) stopper.abort()
          },
        })
        expect(first.status).toBe('stopped')
        const second = await bench.run(plan, { resume: first.ledger.runId })
        expect(second.problem).toBeNull()
        expect(bench.questions.map(({ title }) => title)).toContain('"City" is not on the screen')
        expect(second.records[1]!.outcome).toBe('NEEDS YOU')
        expect(selectorsIn('Two cities')[1]).not.toContain('#city')
      },
      {},
      '/two-cities',
    ),
    TIMEOUT,
  )

  it.concurrent(
    'does not pass on the old one when the run is stopped at the question about the right one',
    async () => {
      let answer = 'stop'
      const bench = await openBench(apps, '/office-more', ({ title }) =>
        title.startsWith('"Apply"') ? answer : 'leave',
      )
      try {
        const plan = withHelp('Apply, not help')
        const first = await bench.run(plan, {
          assistant: about('Apply'),
          onLive: (event, { say }) => {
            if (said(event, 'Looking for "Country code"')) void say('step 1 is wrong, take Apply')
          },
        })
        expect(first.status).toBe('stopped')
        answer = 'go'
        const second = await bench.run(plan, { resume: first.ledger.runId })
        expect(second.problem).toBeNull()
        expect(bench.questions.filter(({ title }) => title.startsWith('"Apply"'))).toHaveLength(2)
        expect(second.records[0]).toMatchObject({ outcome: 'PASSED', target: { label: 'Apply' } })
        expect(selectorsIn('Apply, not help')[0]).toContain('apply')
      } finally {
        await bench.close()
      }
    },
    TIMEOUT,
  )
})

it.concurrent(
  'makes a step that is added after another added one was taken out',
  benched(async bench => {
    const added = (label: string, name: string): Correction => ({
      kind: 'add-step',
      afterStepId: name.includes('settings') ? 's4' : 's3',
      step: DraftStepSchema.parse(step({ id: 'n', label, name })),
    })
    const typed = new Set<string>()
    const result = await bench.run(office('Added again'), {
      assistant: understanding({
        'open the address': added('Address', 'Open the address'),
        'leave the address': { kind: 'remove-step', stepId: 'p1' },
        'open the settings': added('Settings', 'Open the settings'),
      }),
      onLive: (event, { say }) => {
        const type = (text: string) => {
          if (!typed.has(text)) void say(text)
          typed.add(text)
        }
        if (said(event, 'Looking for "Country code"')) type('open the address')
        if (said(event, 'Playing step 5')) {
          type('leave the address out')
          type('open the settings at the end')
        }
      },
    })
    expect(result.problem).toBeNull()
    expect(namesIn('Added again')).toEqual([
      'Click New',
      'Enter the name',
      'Enter the country',
      'Close the form',
      'Open the settings',
    ])
    expect(result.records.at(-1)).toMatchObject({ target: { label: 'Settings' }, order: 5 })
  }),
  TIMEOUT,
)

describe('a correction that the run is stopped in the middle of', () => {
  it.concurrent(
    'gets to Studio when the run is resumed',
    benched(async bench => {
      const stopper = new AbortController()
      const plan = office('Stopped setting')
      let isChanging = false
      const first = await bench.run(plan, {
        signal: stopper.signal,
        assistant: understanding({ left: { kind: 'setting', stepId: 's1', setting: 'side', value: 'left' } }),
        onLive: (event, { say }) => {
          if (said(event, 'Looking for "Country code"')) void say('step 1 is to stand on the left')
          if (event.type === 'plan-changed') isChanging = true
        },
        onPhase: text => {
          if (isChanging && text.startsWith('Saving and checking')) stopper.abort()
        },
      })
      expect(first.status).toBe('stopped')
      const second = await bench.run(plan, { resume: first.ledger.runId })
      expect({ problem: second.problem, questions: bench.questions }).toEqual({
        problem: null,
        questions: [],
      })
      const { side } = second.ledger.plan.steps[0]!.settings
      expect(side).toMatch(/LEFT/)
      expect(draftOf('Stopped setting').steps[0]!.look.side).toBe(side)
      expect(outcomes(second.records)).toEqual(Array(4).fill('PASSED'))
    }),
    TIMEOUT,
  )

  it.concurrent(
    'is not called passed for what was seen before it',
    benched(async bench => {
      const stopper = new AbortController()
      let previews = 0
      const result = await bench.run(office('Corrected after'), {
        signal: stopper.signal,
        assistant: understanding({
          next: { kind: 'setting', stepId: 's1', setting: 'advance', value: 'next' },
        }),
        onLive: (event, { say }) => {
          if (previews === 1 && said(event, 'Playing step 4')) void say('step 1 goes on with next')
        },
        onPhase: text => {
          if (text.startsWith('Preview') && ++previews === 2) stopper.abort()
        },
      })
      expect(result.status).toBe('stopped')
      expect(draftOf('Corrected after').steps[0]!.triggers).toEqual(['CLICK_NEXT'])
      expect(result.records[0]!.outcome).toBe('NEEDS YOU')
    }),
    TIMEOUT,
  )
})

describe('a final button that the person presses before being asked to', () => {
  it.concurrent(
    'counts while the draft is still being saved',
    benched(async bench => {
      let press = async (): Promise<void> => undefined
      const result = await bench.run(withSave('Pressed while saving'), {
        onLive: (event, { page, control }) => {
          if (event.type === 'mode' && event.mode === 'person-in-control')
            setTimeout(() => control.resume(), 500)
          if (event.type !== 'timing' || event.stepId !== 's4' || event.phase !== 'capture') return
          press = async () => {
            press = async () => undefined
            // Until then, Studio would take the press for another step.
            await page()
              .locator('[data-qa="studio-recording-recording-status"]')
              .waitFor({ state: 'detached' })
            await page().click('[name="save"]')
          }
        },
        onPhase: text => {
          if (text.startsWith('Saving and checking')) void press()
        },
      })
      expect(result.problem).toBeNull()
      expect(result.records[3]!.performed).toBe(true)
      expect(namesIn('Pressed while saving')).toHaveLength(6)
      expect(bench.questions.filter(({ title }) => title.startsWith('Your turn'))).toHaveLength(1)
    }),
    TIMEOUT,
  )

  it.concurrent(
    'is asked about when the button is gone before anybody looked',
    benched(
      async bench => {
        const plan = withSave('Pressed while reading')
        let readOn!: () => void
        const isPressed = new Promise<void>(resolve => (readOn = resolve))
        const result = await bench.run(plan, {
          read: async onPart => {
            onPart({ ...plan, steps: plan.steps.slice(0, 5) })
            await isPressed
            return plan
          },
          onLive: (event, { page, control }) => {
            if (event.type === 'mode' && event.mode === 'person-in-control') {
              setTimeout(() => {
                control.resume()
                readOn()
              }, 500)
            }
            if (event.type === 'check' && event.stepId === 's4' && event.name === 'trigger')
              setTimeout(() => void page().click('[name="save"]'), 1_500)
          },
        })
        expect(result.problem).toBeNull()
        expect(bench.questions[0]!.title).toBe('Did you press "Save"?')
        expect(result.records[3]!.performed).toBe(true)
      },
      { 'Did you press': 'done' },
    ),
    TIMEOUT,
  )
})

it.concurrent(
  'does not take a final button for pressed because it is away when the preview comes to it',
  async () => {
    const isAsked = ({ title }: { title: string }) => title.startsWith('Your turn')
    const bench = await openBench(apps, '/office', question =>
      isAsked(question) ? new Promise<string>(() => undefined) : 'leave',
    )
    try {
      let turns = 0
      let isBack = false
      let playedOn = false
      const result = await bench.run(withSave('Away for a moment'), {
        onLive: (event, { page }) => {
          const press = (after: number) =>
            setTimeout(() => void page().click('[name="save"]', { timeout: 8_000 }), after)
          if (event.type === 'question' && isAsked(event)) press(++turns === 1 ? 500 : 5_000)
          if (said(event, 'Playing step 5')) playedOn = isBack
          if (event.type !== 'check' || event.stepId !== 's4' || event.name !== 'balloon' || turns > 1) return
          void page().evaluate(() => {
            const save = document.querySelector('[name="save"]')!
            const gap = document.createComment('')
            save.replaceWith(gap)
            setTimeout(() => gap.replaceWith(save), 3_000)
          })
          setTimeout(() => (isBack = true), 3_000)
        },
      })
      expect(result.problem).toBeNull()
      expect({ turns, playedOn }).toEqual({ turns: 2, playedOn: true })
      expect(outcomes(result.records)).toEqual(Array(6).fill('PASSED'))
    } finally {
      await bench.close()
    }
  },
  TIMEOUT,
)

it.concurrent(
  'keeps the title of the page out of a step that it adds on the way',
  benched(
    async bench => {
      const plan = { ...office('On the way'), steps: [step({ id: 's1', label: 'Notes' })] }
      const result = await bench.run(plan, {
        assistant: {
          plan: () => Promise.reject(new Error('not used')),
          choose: async () => ({ choice: null, reason: '' }),
          wayTo: async () => ({ choice: 1, reason: 'It is in there.' }),
        },
      })
      expect(result.problem).toBeNull()
      expect(result.ledger.plan.steps).toMatchObject([{ label: 'More', section: null }, { label: 'Notes' }])
      expect(JSON.stringify(result.ledger.plan)).not.toContain('Jane Example')
    },
    {},
    '/record',
  ),
  TIMEOUT,
)

it.concurrent(
  'knows a control again after a stop when its label holds a sample value',
  benched(async bench => {
    const stopper = new AbortController()
    const plan = office('Sample in a label', 'Country')
    const first = await bench.run(plan, {
      signal: stopper.signal,
      onLive: event => {
        if (said(event, 'Clicking "Close"')) stopper.abort()
      },
    })
    expect(first.status).toBe('stopped')
    const second = await bench.run(plan, { resume: first.ledger.runId })
    expect({ problem: second.problem, questions: bench.questions }).toEqual({ problem: null, questions: [] })
    // Its selector held the value, too, and got another one.
    expect(outcomes(second.records)).toEqual(['PASSED', 'PASSED', 'REPAIRED', 'PASSED'])
    expect(second.records[2]!.target!.label).toBe('Country code')
  }),
  TIMEOUT,
)

it.concurrent(
  'leaves a branch out when no step is left after it',
  benched(async bench => {
    const result = await bench.run(office('Branch at the end'), {
      assistant: understanding({
        branch: { kind: 'add-branch', afterStepId: 's3', rule: 'User is new', target: 'end' },
      }),
      onLive: (event, { say }) => {
        if (said(event, 'Looking for "Country code"')) void say('branch: after step 3 end if "User is new"')
        if (said(event, 'Looking for "Close"')) void say('skip')
      },
    })
    expect(result.problem).toBeNull()
    expect(bench.told.join()).toContain('is left out, because no step of the workflow follows it.')
    expect(outcomes(result.records)).toEqual(['PASSED', 'PASSED', 'PASSED', 'NEEDS YOU', 'NEEDS YOU'])
  }),
  TIMEOUT,
)

it.concurrent(
  'asks the person when the AI does not answer, and goes on',
  benched(
    async bench => {
      const plan = office('Without the AI')
      plan.steps[3]!.label = 'Close it'
      const result = await bench.run(plan, {
        assistant: {
          plan: () => Promise.reject(new Error('not used')),
          choose: () => Promise.reject(new AuthoringError('The AI is over its limit.')),
        },
      })
      expect(result.problem).toBeNull()
      expect(bench.questions).toMatchObject([
        {
          title: 'Where is "Close it"?',
          detail: expect.stringContaining('The AI could not help: The AI is over its limit.') as string,
        },
      ])
      expect(namesIn('Without the AI')).toHaveLength(3)
    },
    { 'Where is': 'skip' },
  ),
  TIMEOUT,
)
