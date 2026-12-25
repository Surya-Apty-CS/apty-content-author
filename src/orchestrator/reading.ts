import { isDrawn, reviewPlan, type Plan, type PlanStep } from '../core/plan.js'
import { settlePlan } from '../core/settle.js'
import { normalise } from '../core/text.js'

const LOST =
  'The place in the text where the run was stopped was not found again, so the steps after it are missing.'

/** What a step is known by when the same text is read once more. */
type Mark = Pick<PlanStep, 'action' | 'source'>
const markOf = ({ action, source }: Mark): Mark => ({ action, source })
const keyOf = ({ action, source }: Mark): string => `${action} ${normalise(source)}`

/** Where the steps after the last `known` one begin, or null as long as that one has not come up. */
function startAfter(known: readonly Mark[], steps: readonly Mark[]): number | null {
  const last = known.at(-1)
  if (!last) return 0
  // The same line can ask for the same thing more than once.
  const wanted = known.filter(step => keyOf(step) === keyOf(last)).length
  const places = steps.flatMap((step, index) => (keyOf(step) === keyOf(last) ? [index] : []))
  const place = places[wanted - 1]
  return place === undefined ? null : place + 1
}

const linesWithoutStep = (plan: Plan, text: string): string[] =>
  reviewPlan(plan, text).flatMap(({ lacks, line }) => (lacks === 'step' && line ? [line] : []))

/**
 * A text the AI is still reading. Its steps are taken from here while it goes on, so that the first ones are
 * made long before the last ones are known.
 */
export class Reading {
  private plan: Plan | null = null
  private taken = 0
  /** Whether everything it had to say was taken, its open points as well. */
  isTaken = false
  private ended: 'no' | 'yes' | 'failed' = 'no'
  private problem: unknown = null
  private wake: () => void = () => undefined
  private show: ((plan: Plan) => void) | null = null

  constructor(
    read: (onPart: (plan: Plan) => void) => Promise<Plan>,
    text: string,
    /** What an earlier reading of the same text has given already, whatever became of it. */
    private readonly known: readonly Mark[] = [],
  ) {
    const take = (plan: Plan): void => {
      const settled = settlePlan(plan, text)
      // Only at the end, because until then the lines that follow have no step yet.
      const left = this.ended === 'yes' ? linesWithoutStep(settled, text) : []
      const note = `No step was made of ${left.map(line => `"${line}"`).join(', ')}.`
      this.plan = left.length > 0 ? { ...settled, open: [...(settled.open ?? []), note] } : settled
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

  /** A plan of messages alone cannot be started with. */
  private get isEnough(): boolean {
    const isFirst = this.taken === 0 && this.known.length === 0
    return isFirst ? this.fresh.some(step => !isDrawn(step)) : this.hasMore
  }

  /** The plan with only the steps that came since the last time. Waits for one, or for the end of the text. */
  async take(): Promise<Plan> {
    while (!this.isEnough && this.ended === 'no')
      await new Promise<void>(resolve => {
        this.wake = resolve
      })
    const { plan, fresh } = this
    if (!plan || (fresh.length === 0 && this.ended === 'failed')) throw this.problem
    this.taken += fresh.length
    const { start, isOver } = this
    const open = start === null ? [...(plan.open ?? []), LOST] : (plan.open ?? [])
    // Only a reading that goes on has to know where. A given plan can bring the note of another run along.
    if (isOver) {
      this.isTaken = true
      return { ...plan, steps: fresh, open, read: undefined }
    }
    const read = [...this.known, ...plan.steps.slice(start ?? 0, (start ?? 0) + this.taken)].map(markOf)
    return { ...plan, steps: fresh, open, read }
  }
}
