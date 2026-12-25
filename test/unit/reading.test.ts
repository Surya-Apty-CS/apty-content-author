import { expect, it } from 'vitest'
import type { Plan, PlanStep } from '../../src/core/plan.js'
import { Reading } from '../../src/orchestrator/reading.js'
import { planStep } from './make.js'

const TEXT = 'Click New\nClick Save and Exit\nClick OK\nClick Save and Exit\nClick Close'
const click = (id: string, label: string): PlanStep =>
  planStep({ id, label, name: `Press ${label} (${id})`, source: `Click ${label}` })
const STEPS = [
  click('a', 'New'),
  click('b', 'Save and Exit'),
  click('c', 'OK'),
  click('d', 'Save and Exit'),
  click('e', 'Close'),
]
const planOf = (steps: PlanStep[], questions: string[] = []): Plan => ({
  workflowName: 'Test',
  steps,
  questions,
})

/** A text that is read when the test says so. */
function open(known?: Plan['read']) {
  let write!: (plan: Plan) => void
  let end!: (plan: Plan) => void
  let fail!: (error: Error) => void
  const reading = new Reading(
    onPart => {
      write = onPart
      return new Promise((resolve, reject) => {
        end = resolve
        fail = reject
      })
    },
    TEXT,
    known,
  )
  const take = async () => (await reading.take()).steps.map(({ id }) => id).join('')
  return { reading, take, write, end, fail }
}

it('hands over each step once, and waits for the next one', async () => {
  const { reading, take, write, end } = open()
  const first = take()
  write(planOf(STEPS.slice(0, 2)))
  expect(await first).toBe('ab')
  expect([reading.hasMore, reading.isOver]).toEqual([false, false])
  const second = take()
  write(planOf(STEPS.slice(0, 2)))
  write(planOf(STEPS.slice(0, 3)))
  expect(await second).toBe('c')
  end(planOf(STEPS, ['Which office?']))
  const { steps, open: points } = await reading.take()
  expect(steps).toHaveLength(2)
  expect(points).toEqual(['Which office?'])
  expect(reading.isOver).toBe(true)
  expect(await take()).toBe('')
})

it('names the lines that no step was made of, once everything is read', async () => {
  const { reading, take, write, end } = open()
  const first = take()
  write(planOf(STEPS.slice(0, 2)))
  await first
  expect(reading.isOver).toBe(false)
  end(planOf(STEPS.slice(0, 4)))
  expect((await reading.take()).open).toEqual(['No step was made of "Click Close".'])
})

it('knows a line by its words, also when it has a number and is broken in two', async () => {
  const steps = [
    'Open Master Data and choose Partners in the menu on the left',
    'Step 2: Enter the name of the partner on the tab General',
    'Click Continue at the bottom of the form',
  ].map((source, at) => planStep({ id: `s${at}`, label: `Label ${at}`, name: `Name ${at}`, source }))
  const text = `1. Open Master Data and choose Partners
in the menu on the left
Step 2: Enter the name of the partner
on the tab General
Schritt 3: Click Continue at the
bottom of the form
Step 4: Click Approve order
Steps to go on with
Step 5`
  const reading = new Reading(() => Promise.resolve(planOf(steps)), text)
  expect((await reading.take()).open).toEqual(['No step was made of "Step 4: Click Approve order".'])
})

it('names a line without a step, also when another line says the same or more', async () => {
  const text = `1. Enter the name and then
click Save
2. Enter the city
3. Click Save
4. Click Close
5. Click Close and go on`
  const steps = ['1. Enter the name and then click Save', '2. Enter the city', '5. Click Close and go on']
  const plan = planOf(steps.map((source, at) => planStep({ id: `s${at}`, name: `Name ${at}`, source })))
  const reading = new Reading(() => Promise.resolve(plan), text)
  expect((await reading.take()).open).toEqual(['No step was made of "3. Click Save", "4. Click Close".'])
})

it('does not hand over messages alone at the start, because nothing can be built from them', async () => {
  const hint = planStep({ id: 'm', action: 'message', label: 'Hint', name: 'Hint', source: 'Click New' })
  const { take, write } = open()
  write(planOf([hint]))
  const first = take()
  write(planOf([hint, STEPS[0]!]))
  expect(await first).toBe('ma')
  write(planOf([hint, STEPS[0]!, { ...hint, id: 'n', source: 'Click OK' }]))
  expect(await take()).toBe('n')
})

it('gives what was read before it says that the reading failed', async () => {
  const { take, write, fail } = open()
  write(planOf(STEPS.slice(0, 1)))
  fail(new Error('no connection'))
  await new Promise(resolve => setTimeout(resolve, 5))
  expect(await take()).toBe('a')
  await expect(take()).rejects.toThrow('no connection')
})

it('goes on after the last known step when a text is read again, also where a line comes twice', async () => {
  for (const [known, rest] of [
    [2, 'cde'],
    [4, 'e'],
    [5, ''],
  ] as const) {
    const { take, write, end } = open(STEPS.slice(0, known))
    write(planOf(STEPS.slice(0, 1)))
    end(planOf(STEPS))
    expect(await take()).toBe(rest)
  }
})

it('goes on where it stopped, whatever became of the steps meanwhile', async () => {
  const { reading, write } = open()
  write(planOf(STEPS.slice(0, 2)))
  const { read: first } = await reading.take()
  write(planOf(STEPS.slice(0, 4)))
  const { read } = await reading.take()
  expect([first, read].map(marks => marks?.map(({ source }) => source.slice(6)))).toEqual([
    ['New', 'Save and Exit'],
    ['New', 'Save and Exit', 'OK', 'Save and Exit'],
  ])
  const again = open(read)
  again.end(planOf(STEPS))
  const { steps, read: rest } = await again.reading.take()
  expect(steps.map(({ id }) => id)).toEqual(['e'])
  // The text is read to its end, so nobody has to know any more.
  expect(rest).toBeUndefined()
})

it('says so when the place where it stopped is not found again', async () => {
  const { reading, end } = open([click('x', 'Gone')])
  end(planOf(STEPS))
  const { steps, open: points } = await reading.take()
  expect(steps).toEqual([])
  expect(points).toEqual([expect.stringContaining('not found again')])
})

it('does not pass on where another run was in the text', async () => {
  const { reading, end } = open()
  end({ ...planOf(STEPS), read: STEPS.slice(0, 2) })
  const { steps, read } = await reading.take()
  expect(steps).toHaveLength(5)
  expect(read).toBeUndefined()
})
