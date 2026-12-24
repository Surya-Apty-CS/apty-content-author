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
function open(known?: PlanStep[]) {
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

it('says so when the place where it stopped is not found again', async () => {
  const { reading, end } = open([click('x', 'Gone')])
  end(planOf(STEPS))
  const { steps, open: points } = await reading.take()
  expect(steps).toEqual([])
  expect(points).toEqual([expect.stringContaining('not found again')])
})
