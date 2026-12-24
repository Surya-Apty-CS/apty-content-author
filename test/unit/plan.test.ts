import { describe, expect, it } from 'vitest'
import { reviewPlan, type Plan } from '../../src/core/plan.js'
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

  it('stops branches and lets optional steps through', () => {
    expect(blocking([planStep()], 'Click New\nIf the partner exists, open it')).toHaveLength(1)
    expect(blocking([planStep({ source: 'If needed, click New' })], 'If needed, click New')).toEqual([])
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
      { blocking: true, lacks: 'branch', line: branch },
    ])
  })
})
