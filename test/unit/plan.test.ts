import { describe, expect, it } from 'vitest'
import { reviewPlan, type Plan, type PlanStep } from '../../src/core/plan.js'
import { settlePlan } from '../../src/core/settle.js'
import { planStep } from './make.js'

const plan = (steps: Plan['steps'], questions: string[] = []): Plan => ({
  workflowName: 'Test',
  steps,
  questions,
})
const blocking = (steps: Plan['steps'], procedure: string) =>
  reviewPlan(plan(steps), procedure)
    .filter(problem => problem.blocking)
    .map(({ problem }) => problem)

describe('reviewPlan', () => {
  it('accepts a plan that follows the procedure', () => {
    expect(reviewPlan(plan([planStep()]), '1. Click New')).toEqual([])
  })

  it('stops a step the AI made up', () => {
    expect(
      blocking([planStep(), planStep({ id: 's2', source: 'Click Approve', name: 'Approve' })], 'Click New'),
    ).toEqual(['This step is not in the procedure. Remove it, or add it to the procedure.'])
  })

  it('stops missing sample values, equal names and open questions', () => {
    const steps = [planStep(), planStep({ id: 's2', action: 'type' })]
    expect(blocking(steps, 'Click New')).toHaveLength(2)
    expect(reviewPlan(plan([planStep()], ['Which site?']), 'Click New')).toMatchObject([{ blocking: true }])
  })

  it('points out a choice, unless a branch or an optional step stands for it', () => {
    const line = 'If more contacts exist, click New'
    const problems = (step: Partial<PlanStep>) =>
      reviewPlan(plan([planStep({ source: line, ...step })]), line).map(({ lacks }) => lacks)
    expect(problems({})).toEqual(['branch'])
    expect(problems({ optional: true })).toEqual([])
    expect(reviewPlan(plan([planStep({ source: 'If needed, click New' })]), 'If needed, click New')).toEqual(
      [],
    )
  })

  it('points out lines that no step covers', () => {
    expect(reviewPlan(plan([planStep()]), 'Click New\nEnter the name')).toMatchObject([
      { problem: 'No step covers this line: "Enter the name"', blocking: false, lacks: 'step' },
    ])
  })

  it('reads the rows of a table, and takes neither its header nor a title for a step', () => {
    const table = [
      '# Create supplier',
      'No. | Screen | Action | Sample value | Expected result',
      '1 | Suppliers | Click New | | An empty form opens',
      '2 | Suppliers | Click Save',
    ].join('\n')
    expect(reviewPlan(plan([planStep()]), table)).toEqual([
      {
        stepId: null,
        problem: 'No step covers this line: "2 | Suppliers | Click Save"',
        blocking: false,
        lacks: 'step',
        line: '2 | Suppliers | Click Save',
      },
    ])
    const branch = '3 | If the supplier exists, open it'
    expect(reviewPlan(plan([planStep()]), `Click New\n${branch}`)).toMatchObject([
      { blocking: false, lacks: 'branch', line: branch },
    ])
  })
})

describe('settlePlan', () => {
  const settled = (steps: Plan['steps'], text: string, questions: string[] = []) => {
    const result = settlePlan(plan(steps, questions), text)
    expect(reviewPlan(result, text).filter(({ blocking }) => blocking)).toEqual([])
    return result
  }

  it('changes nothing about a plan that is ready', () => {
    const ready = plan([planStep()])
    expect(settlePlan(ready, 'Click New')).toEqual({ ...ready, open: [] })
  })

  it('uses made-up values where the text has none, and says which', () => {
    const type = { action: 'type', source: 'Fill in the form' } as const
    const { steps, open } = settled(
      [
        planStep({ id: 'a', name: 'City', label: 'City', ...type, proposedData: 'Sampleton' }),
        planStep({ id: 'b', name: 'Street', label: 'Street', ...type }),
        planStep({ id: 'c', name: 'Name', label: 'Name', ...type, sampleData: 'Example Ltd' }),
      ],
      'Fill in the form with the name Example Ltd',
    )
    expect(steps.map(({ sampleData }) => sampleData)).toEqual(['Sampleton', 'Example', 'Example Ltd'])
    expect(open).toEqual(['The text gives no value for "City", "Street". Made-up ones are used.'])
  })

  it('keeps questions and choices as open points instead of waiting for an answer', () => {
    const choice = 'If more contacts exist, repeat this'
    const { questions, open } = settled([planStep()], `Click New\n${choice}`, ['Which site?'])
    expect(questions).toEqual([])
    expect(open).toEqual([
      'Which site?',
      `There is a choice here, and the workflow goes straight on: "${choice}"`,
    ])
  })

  it('tells steps with the same name or ID apart', () => {
    const { steps } = settled([planStep(), planStep(), planStep({ name: 'New' })], 'Click New')
    expect(new Set(steps.map(({ id }) => id)).size).toBe(3)
    expect(steps.map(({ name }) => name)).toEqual(['Start a new record', 'Start a new record 2', 'New'])
  })

  it.each(['procedure', 'wish'] as const)('leaves out what a %s does not ask for', origin => {
    const line = '3. Click the New button in the toolbar'
    const { steps, open } = settled(
      [
        // A quote that is not exact is tied to the line it means.
        planStep({ origin, source: 'Click New button in toolbar' }),
        planStep({ origin, id: 's2', name: 'Approve', source: 'Approve the order' }),
      ],
      line,
    )
    expect(steps.map(({ source }) => source)).toEqual([line])
    expect(open).toEqual(['"Approve" is left out, because your text does not ask for it.'])
  })
})
