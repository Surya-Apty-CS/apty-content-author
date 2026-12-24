import type { Plan, PlanStep } from '../core/plan.js'
import { settlePlan } from '../core/settle.js'
import { normalise } from '../core/text.js'

const LOST =
  'The place in the text where the run was stopped was not found again, so the steps after it are missing.'

/** What a step is known by when the same text is read once more. */
const keyOf = ({ action, source }: PlanStep): string => `${action} ${normalise(source)}`

/** Where the steps after the last `known` one begin, or null as long as that one has not come up. */
function startAfter(known: readonly PlanStep[], steps: readonly PlanStep[]): number | null {
  const last = known.at(-1)
  if (!last) return 0
  // The same line can ask for the same thing more than once.
  const wanted = known.filter(step => keyOf(step) === keyOf(last)).length
  const places = steps.flatMap((step, index) => (keyOf(step) === keyOf(last) ? [index] : []))
  const place = places[wanted - 1]
  return place === undefined ? null : place + 1
}

/**
 * A text the AI is still reading. Its steps are taken from here while it goes on, so that the first ones are
 * made long before the last ones are known.
 */
export class Reading {
  private plan: Plan | null = null
  private taken = 0
  private ended: 'no' | 'yes' | 'failed' = 'no'
  private problem: unknown = null
  private wake: () => void = () => undefined
  private show: ((plan: Plan) => void) | null = null

  constructor(
    read: (onPart: (plan: Plan) => void) => Promise<Plan>,
    text: string,
    /** Steps that an earlier reading of the same text has given already. */
    private readonly known: readonly PlanStep[] = [],
  ) {
    const take = (plan: Plan): void => {
      this.plan = settlePlan(plan, text)
      this.show?.(this.plan)
      this.wake()
    }
    void read(take)
      .then(plan => {
        this.ended = 'yes'
        take(plan)
      })
      .catch((error: unknown) => {
        this.ended = 'failed'
        this.problem = error
        this.wake()
      })
  }

  /** Who is told of the plan as it grows. */
  watch(show: ((plan: Plan) => void) | null): void {
    this.show = show
    if (this.plan) show?.(this.plan)
  }

  private get start(): number | null {
    return startAfter(this.known, this.plan?.steps ?? [])
  }

  private get fresh(): PlanStep[] {
    const { plan, start, taken } = this
    return plan && start !== null ? plan.steps.slice(start + taken) : []
  }

  /** Whether there are steps that nobody took yet. */
  get hasMore(): boolean {
    return this.fresh.length > 0
  }

  /** Whether all of the text was read. */
  get isOver(): boolean {
    return this.ended === 'yes'
  }

  /** The plan with only the steps that came since the last time. Waits for one, or for the end of the text. */
  async take(): Promise<Plan> {
    while (!this.hasMore && this.ended === 'no')
      await new Promise<void>(resolve => {
        this.wake = resolve
      })
    const { plan, fresh } = this
    if (!plan || (fresh.length === 0 && this.ended === 'failed')) throw this.problem
    this.taken += fresh.length
    const open = plan.open ?? []
    return { ...plan, steps: fresh, open: this.start === null ? [...open, LOST] : open }
  }
}
