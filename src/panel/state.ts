import type { StepRecord } from '../core/ledger.js'
import type { Box, RunMode, Speed } from '../core/live.js'
import type { Plan, PlanProblem } from '../core/plan.js'
import type { ReadLine } from '../core/rules.js'
import type { Settings } from '../core/settings.js'
import type { HumanQuestion } from '../orchestrator/human.js'

/** One line of what was done, said or decided, as it is read from top to bottom. */
export interface Line {
  number: number
  from: 'tool' | 'person'
  text: string
  why?: string
  tone?: 'good' | 'warn'
}

/** What a workflow is made from. */
export interface Request {
  basis: 'procedure' | 'wish'
  text: string
  /** Whether the steps are looked through before the work begins. */
  check: boolean
}

/** How the run ended, in the words a person reads first. */
export interface Result {
  headline: string
  problem: string | null
  advice: string | null
  /** Whether there is a draft in Studio to look at. */
  hasDraft: boolean
}

/** Everything the page shows. It is sent as it is, so nothing in here may be secret. */
export interface PanelState {
  stage: 'procedure' | 'planning' | 'plan' | 'running' | 'done'
  basis: Request['basis']
  /** Whether the steps are looked through before the work begins. */
  check: boolean
  phase: string
  /** The endings of files that can be opened, and how large a file may be. */
  documents: readonly string[]
  mostBytes: number
  /** What Studio gives a new step. */
  defaults: Settings
  procedure: string
  /** The person's rules for every step, and how each line was understood. Null while nobody has read them. */
  rules: { text: string; read: ReadLine[] | null }
  plan: Plan | null
  problems: PlanProblem[]
  records: StepRecord[]
  lines: Line[]
  /** The step being worked on. */
  currentId: string | null
  mode: RunMode
  reason: string
  speed: Speed
  /** Whether there is a live picture, and what is pointed at on it. */
  hasPicture: boolean
  /** Whether the pointer has to be drawn on the picture, because it is not on the page. */
  drawsPointer: boolean
  target: Box | null
  /** Whether typed corrections are understood, not only the four commands. */
  understands: boolean
  question: (HumanQuestion & { number: number }) | null
  result: Result | null
}
