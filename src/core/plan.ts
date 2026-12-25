import { z } from 'zod'
import { HouseRulesSchema } from './rules.js'
import { settingProblems, SettingsSchema } from './settings.js'
import { normalise, squash } from './text.js'
import { ACTIONS, AuthoringError, KINDS, type ActionKind } from './types.js'

export const MAX_STEP_NAME = 80
export const MAX_BALLOON_TEXT = 300

/** Where a step comes from. Each origin is checked in its own way. */
export const ORIGINS = ['procedure', 'wish', 'person', 'screen'] as const

/** A step as the AI drafts it. Where it comes from is for code to say, never for the AI. */
export const DraftStepSchema = z.object({
  id: z.string().min(1),
  /** The words of the procedure this step comes from, copied exactly. */
  source: z.string(),
  action: z.enum(ACTIONS),
  label: z.string().min(1),
  kind: z.enum(KINDS).nullable(),
  /** Names what tells two equal labels apart: a panel, a group, a list. */
  section: z.string().nullable(),
  /** The folders above a menu item, outermost first. */
  menuPath: z.array(z.string()),
  sampleData: z.string().nullable(),
  name: z.string().min(1).max(MAX_STEP_NAME),
  text: z.string().min(1).max(MAX_BALLOON_TEXT),
  optional: z.boolean(),
  /** The step saves, deletes, posts or approves something: it is captured and never pressed. */
  final: z.boolean(),
})
export type DraftStep = z.infer<typeof DraftStepSchema>

/** Where the workflow goes while the rule holds. Otherwise it goes on with the next step. */
export const BranchSchema = z.object({
  /** The name of a rule in Studio's library. */
  rule: z.string().trim().min(1),
  to: z.enum(['step', 'end', 'workflow']),
  /** For `step`: the ID of a later step of this plan. */
  stepId: z.string().nullable().default(null),
  /** For `workflow`: the name of the other workflow, and of the step it starts at. */
  workflow: z.string().trim().nullable().default(null),
  step: z.string().trim().nullable().default(null),
})
export type Branch = z.infer<typeof BranchSchema>

export const PlanStepSchema = DraftStepSchema.extend({
  /** Only a person adds a branch, because only a person knows the rules in Studio. */
  action: z.enum([...ACTIONS, 'branch']),
  origin: z.enum(ORIGINS).default('procedure'),
  /** For a step found on the screen: what made it necessary. */
  reason: z.string().nullable().default(null),
  /** A made-up sample value the AI suggests for a field the text gives no value for. */
  proposedData: z.string().nullable().default(null),
  settings: SettingsSchema.prefault({}),
  /** The settings that were made for this one step. The rules for all steps leave them alone. */
  own: z.array(z.string()).default([]),
  branch: BranchSchema.nullable().default(null),
})
export type PlanStep = z.infer<typeof PlanStepSchema>

export const PlanSchema = z.object({
  workflowName: z.string().min(1).max(255),
  steps: z.array(PlanStepSchema).min(1),
  /** Things the procedure leaves open. The plan is not ready while any is unanswered. */
  questions: z.array(z.string()),
  /** What was open and was settled without asking. It holds nothing up, and it is in the report. */
  open: z.array(z.string()).optional(),
  /** What was made into steps so far, while the text is still being read. Some may be taken out again since. */
  read: z.array(PlanStepSchema.pick({ action: true, source: true })).optional(),
  /** What the plan was made from: a written procedure, or a wish in a sentence or two. */
  basis: z.enum(['procedure', 'wish']).optional(),
  /** The person's rules for every step, as they were understood when the plan was made. */
  rules: HouseRulesSchema.optional(),
})
export type Plan = z.infer<typeof PlanSchema>

export interface PlanProblem {
  stepId: string | null
  problem: string
  blocking: boolean
  /** What a line of the procedure lacks, and the line itself. */
  lacks?: 'branch' | 'step'
  line?: string
}

/** Whether a step is drawn in Studio and has no control in the application. */
export const isDrawn = ({ action }: Pick<PlanStep, 'action'>): boolean =>
  action === 'message' || action === 'branch'

/** Whether the sample value is one the AI made up. The application may well refuse it. */
export const isMadeUp = ({ sampleData, proposedData }: PlanStep): boolean =>
  sampleData !== null && sampleData === proposedData

export const NEEDS_DATA: ReadonlySet<ActionKind> = new Set(['type', 'select', 'date', 'lookup'])
const BRANCH = /^[-*•\d.)|\s]*(?:if|when|unless|otherwise|in case|depending on|else)\b/i
const OPTIONAL_ONLY = /\b(?:optional(?:ly)?|if (?:needed|required|applicable|necessary))\b/i
const NUMBER = /^(?:step\s*\d+[\s:.)–-]*|\p{L}+\s*\d+\s*[:.)–-]+\s+|[\d.()|*•–-]+\s+)/iu
const NOT_A_STEP =
  /^#|^(?:note|tip|warning|caution|purpose|scope|prerequisite|procedure|steps?|result|overview)\b/i
/** What the columns of a table with steps are called. */
const COLUMN =
  /^(?:#|no|nr|number|steps?|step (?:no|number|name)|screens?|pages?|menu(?: path)?|path|actions?|tasks?|activity|descriptions?|details?|instructions?|fields?(?: name)?|controls?|elements?|types?|values?|(?:sample |test |example )?(?:data|values?)|expected results?|results?|notes?|comments?|remarks?)?$/i

/** The first row of a table, which names its columns. */
function isHeader(line: string): boolean {
  const cells = line.split('|').map(cell => cell.trim())
  return cells.length > 1 && cells.every(cell => COLUMN.test(cell.replace(/[.:]$/, '')))
}

/** What is wrong with where a step says it comes from, or null. */
function originProblem({ origin, source, reason }: PlanStep, wanted: string): string | null {
  if (origin === 'person') return source.trim() ? null : 'It is not known who asked for this step.'
  if (origin === 'screen') return reason?.trim() ? null : 'It is not known why this step was added.'
  const quote = normalise(source)
  if (quote && wanted.includes(quote)) return null
  return origin === 'wish'
    ? 'This step does not follow from what you asked for. Remove it.'
    : 'This step is not in the procedure. Remove it, or add it to the procedure.'
}

function branchProblem({ steps }: Plan, at: number): string | null {
  const { branch } = steps[at]!
  if (!branch) return 'It is not said when this branch is taken, and where it leads.'
  if (at === steps.length - 1) return 'A branch needs a step after it, for when its rule does not hold.'
  if (branch.to === 'workflow')
    return branch.workflow && branch.step
      ? null
      : 'A branch into another workflow needs the name of that workflow and of the step it starts at.'
  if (branch.to === 'end') return null
  const target = steps.findIndex(({ id }) => id === branch.stepId)
  if (target === -1) return 'The branch leads to a step that is not in the plan.'
  if (target <= at) return 'A branch can only lead to a later step.'
  if (target === at + 1) return 'Both ways of this branch lead to the same step.'
  return steps[target]!.action === 'branch' ? 'A branch cannot lead to another branch.' : null
}

function procedureLines(procedure: string): string[] {
  return procedure
    .split(/\r?\n/)
    .map(squash)
    .filter(line => normalise(line).split(' ').length >= 2)
}

/** What code can check about a plan without looking at the application. */
export function reviewPlan(plan: Plan, procedure: string): PlanProblem[] {
  const problems: PlanProblem[] = []
  const add = (
    stepId: string | null,
    problem: string,
    blocking: boolean,
    about: Pick<PlanProblem, 'lacks' | 'line'> = {},
  ) => problems.push({ stepId, problem, blocking, ...about })
  const wanted = normalise(procedure)

  for (const question of plan.questions) add(null, question, true)
  if (plan.steps.every(isDrawn))
    add(null, 'A workflow needs at least one step with a control in the application.', true)

  const ids = new Set<string>()
  const names = new Map<string, string>()
  for (const [at, step] of plan.steps.entries()) {
    if (ids.has(step.id)) add(step.id, 'Two steps have the same ID.', true)
    ids.add(step.id)

    // Studio does not name a branch after its rule, so two branches can share one.
    const twin = step.action === 'branch' ? undefined : names.get(normalise(step.name))
    if (twin)
      add(step.id, `Step name "${step.name}" is already used, so the two cannot be told apart later.`, true)
    if (step.action !== 'branch') names.set(normalise(step.name), step.id)

    const unfounded = originProblem(step, wanted)
    if (unfounded) add(step.id, unfounded, true)
    if (NEEDS_DATA.has(step.action) && !step.sampleData?.trim()) {
      const proposed = step.proposedData?.trim()
      add(
        step.id,
        proposed
          ? `"${step.label}" needs a sample value. Take the proposed "${proposed}", or enter your own.`
          : `"${step.label}" needs a sample value.`,
        true,
      )
    }
    const data = step.sampleData?.trim()
    if (data && data.length > 2 && normalise(`${step.name} ${step.text}`).includes(normalise(data))) {
      add(step.id, 'The step text repeats the sample value, which users would then copy.', false)
    }
    if (/<[a-z/][^>]*>/i.test(step.text)) add(step.id, 'The step text contains markup.', true)
    for (const [problem, blocking] of settingProblems(step.settings, step.optional))
      add(step.id, problem, blocking)
    const wrong = step.action === 'branch' ? branchProblem(plan, at) : null
    if (wrong) add(step.id, wrong, true)
  }

  const finals = plan.steps.filter(step => step.final)
  const lastStep = plan.steps.findLast(step => !isDrawn(step))
  for (const step of finals) {
    if (step !== lastStep) {
      add(
        step.id,
        `"${step.label}" is never pressed, so the steps after it can only be captured if their screen can be opened another way.`,
        false,
      )
    }
  }

  // A wish names a goal, not the way there, so there are no lines to tick off.
  if (plan.basis === 'wish') return problems

  const covered = plan.steps.map(step => normalise(step.source))
  const branches = plan.steps
    .filter(({ action }) => action === 'branch')
    .map(({ source }) => normalise(source))
  const optional = plan.steps.filter(step => step.optional).map(({ source }) => normalise(source))
  const lines = procedureLines(procedure)
  // A long line of a PDF ends in the middle of what a step quotes.
  const broken = covered.filter(source => !lines.some(line => normalise(line).includes(source)))
  for (const line of lines) {
    const bare = line.replace(NUMBER, '')
    const text = normalise(line)
    const words = normalise(bare)
    const isIn = (sources: readonly string[]) =>
      sources.some(source => source && (text.includes(source) || source.includes(text)))
    if (BRANCH.test(bare) && !OPTIONAL_ONLY.test(line)) {
      // Whoever does not need an optional step goes on without it, which is what such a line says.
      if (!isIn(branches) && !isIn(optional))
        add(
          null,
          `The procedure branches: "${line}". The workflow goes straight on, unless you add a branch with a rule from Studio.`,
          false,
          { lacks: 'branch', line },
        )
      continue
    }
    const isNote = NOT_A_STEP.test(line) && !/^step\s*\d/i.test(line)
    const isPart = words.includes(' ') && broken.some(source => source.startsWith(words))
    if (bare && !isNote && !isHeader(line) && !isIn(covered) && !isPart) {
      add(null, `No step covers this line: "${line}"`, false, { lacks: 'step', line })
    }
  }
  return problems
}

/** The last gate before a plan is carried out, for all of it and for every part that is read later. */
export function assertReady(plan: Plan, procedure: string): void {
  const blocking = reviewPlan(plan, procedure).filter(problem => problem.blocking)
  if (blocking.length > 0)
    throw new AuthoringError(
      `The plan is not ready:\n${blocking.map(({ problem }) => `  ${problem}`).join('\n')}`,
    )
}

export const sampleValues = (plan: Plan): string[] =>
  plan.steps.map(step => step.sampleData?.trim() ?? '').filter(value => value.length > 0)
