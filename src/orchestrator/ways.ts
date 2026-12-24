import { type PlanStep } from '../core/plan.js'

/** Where a play can arrive next, and which branches it goes through on the way there. */
export interface Way {
  /** The index of the step, the end of the workflow, or another workflow. */
  to: number | 'end' | 'elsewhere'
  branches: Array<{ id: string; held: boolean }>
}

/** Every way from `at` on, until a balloon or the end. The way on which no rule holds comes first. */
function from(steps: readonly PlanStep[], at: number, passed: Way['branches'] = []): Way[] {
  const step = steps[at]
  if (!step) return [{ to: 'end', branches: passed }]
  const { branch, id } = step
  if (!branch) {
    // Apty goes on without an optional step when its control does not come up.
    const without = step.optional && step.action !== 'message' ? from(steps, at + 1, passed) : []
    return [{ to: at, branches: passed }, ...without]
  }
  const held = [...passed, { id, held: true }]
  const target = steps.findIndex(({ id: other }) => other === branch.stepId)
  return [
    ...from(steps, at + 1, [...passed, { id, held: false }]),
    ...(branch.to === 'end'
      ? [{ to: 'end' as const, branches: held }]
      : branch.to === 'workflow'
        ? [{ to: 'elsewhere' as const, branches: held }]
        : // Never backwards, so this comes to an end whatever a plan says.
          target > at
          ? from(steps, target, held)
          : []),
  ]
}

/** The ways after the step at `at`. */
export const waysAfter = (steps: readonly PlanStep[], at: number): Way[] => from(steps, at + 1)

/** The ways a workflow can start: at its first step, or at any entry point whose rule holds. */
export const waysIn = (steps: readonly PlanStep[]): Way[] => [
  ...from(steps, 0),
  ...steps.flatMap(({ settings }, index) =>
    index > 0 && settings.entryRule ? [{ to: index, branches: [] }] : [],
  ),
]
