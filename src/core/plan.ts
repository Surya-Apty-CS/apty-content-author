import { z } from 'zod'
import { normalise, squash } from './text.js'
import type { ActionKind, ElementKind } from './types.js'

const ACTIONS = [
  'click',
  'type',
  'select',
  'check',
  'uncheck',
  'date',
  'lookup',
  'press-enter',
  'hover',
  'right-click',
] as const satisfies readonly ActionKind[]

const KINDS = [
  'button',
  'link',
  'menu-item',
  'tab',
  'text',
  'lookup',
  'date',
  'select',
  'combobox',
  'checkbox',
  'radio',
  'option',
  'row',
  'cell',
  'filter',
  'other',
] as const satisfies readonly ElementKind[]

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

export const PlanStepSchema = DraftStepSchema.extend({
  origin: z.enum(ORIGINS).default('procedure'),
  /** For a step found on the screen: what made it necessary. */
  reason: z.string().nullable().default(null),
  /** A sample value the AI suggests. It is not used until a person makes it the sample value. */
  proposedData: z.string().nullable().default(null),
})
export type PlanStep = z.infer<typeof PlanStepSchema>

export const PlanSchema = z.object({
  workflowName: z.string().min(1).max(255),
  steps: z.array(PlanStepSchema).min(1),
  /** Things the procedure leaves open. The plan cannot be approved while any is unanswered. */
  questions: z.array(z.string()),
  /** What the plan was made from: a written procedure, or a wish in a sentence or two. */
  basis: z.enum(['procedure', 'wish']).optional(),
})
export type Plan = z.infer<typeof PlanSchema>

export interface PlanProblem {
  stepId: string | null
  problem: string
  blocking: boolean
}

export const NEEDS_DATA: ReadonlySet<ActionKind> = new Set(['type', 'select', 'date', 'lookup'])
const BRANCH = /^\s*(?:[-*•\d.)]+\s*)?(?:if|when|unless|otherwise|in case|depending on|else)\b/i
const OPTIONAL_ONLY = /\b(?:optional(?:ly)?|if (?:needed|required|applicable|necessary))\b/i
const NOT_A_STEP =
  /^(?:note|tip|warning|caution|purpose|scope|prerequisite|procedure|steps?|result|overview)\b/i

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

function procedureLines(procedure: string): string[] {
  return procedure
    .split(/\r?\n/)
    .map(squash)
    .filter(line => normalise(line).split(' ').length >= 2)
}

/** What code can check about a plan without looking at the application. */
export function reviewPlan(plan: Plan, procedure: string): PlanProblem[] {
  const problems: PlanProblem[] = []
  const add = (stepId: string | null, problem: string, blocking: boolean) =>
    problems.push({ stepId, problem, blocking })
  const wanted = normalise(procedure)

  for (const question of plan.questions) add(null, question, true)

  const ids = new Set<string>()
  const names = new Map<string, string>()
  for (const step of plan.steps) {
    if (ids.has(step.id)) add(step.id, 'Two steps have the same ID.', true)
    ids.add(step.id)

    const twin = names.get(normalise(step.name))
    if (twin)
      add(step.id, `Step name "${step.name}" is already used, so the two cannot be told apart later.`, true)
    names.set(normalise(step.name), step.id)

    const unfounded = originProblem(step, wanted)
    if (unfounded) add(step.id, unfounded, true)
    if (NEEDS_DATA.has(step.action) && !step.sampleData?.trim()) {
      const proposed = step.proposedData?.trim()
      add(
        step.id,
        proposed
          ? `"${step.label}" needs a sample value. Take the suggested "${proposed}", or enter your own.`
          : `"${step.label}" needs a sample value.`,
        true,
      )
    }
    const data = step.sampleData?.trim()
    if (data && data.length > 2 && normalise(`${step.name} ${step.text}`).includes(normalise(data))) {
      add(step.id, 'The step text repeats the sample value, which users would then copy.', false)
    }
    if (/<[a-z/][^>]*>/i.test(step.text)) add(step.id, 'The step text contains markup.', true)
  }

  const finals = plan.steps.filter(step => step.final)
  const lastStep = plan.steps.at(-1)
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
  for (const line of procedureLines(procedure)) {
    if (BRANCH.test(line) && !OPTIONAL_ONLY.test(line)) {
      add(
        null,
        `The procedure branches: "${line}". This version builds straight-line workflows. Choose one path.`,
        true,
      )
      continue
    }
    const text = normalise(line)
    if (
      !NOT_A_STEP.test(line) &&
      !covered.some(source => source && (text.includes(source) || source.includes(text)))
    ) {
      add(null, `No step covers this line: "${line}"`, false)
    }
  }
  return problems
}

export const sampleValues = (plan: Plan): string[] =>
  plan.steps.map(step => step.sampleData?.trim() ?? '').filter(value => value.length > 0)
