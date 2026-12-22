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

export const PlanStepSchema = z.object({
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
export type PlanStep = z.infer<typeof PlanStepSchema>

export const PlanSchema = z.object({
  workflowName: z.string().min(1).max(255),
  steps: z.array(PlanStepSchema).min(1),
  /** Things the procedure leaves open. The plan cannot be approved while any is unanswered. */
  questions: z.array(z.string()),
})
export type Plan = z.infer<typeof PlanSchema>

export interface PlanProblem {
  stepId: string | null
  problem: string
  blocking: boolean
}

const NEEDS_DATA: ReadonlySet<ActionKind> = new Set(['type', 'select', 'date', 'lookup'])
const BRANCH = /^\s*(?:[-*•\d.)]+\s*)?(?:if|when|unless|otherwise|in case|depending on|else)\b/i
const OPTIONAL_ONLY = /\b(?:optional(?:ly)?|if (?:needed|required|applicable|necessary))\b/i
const NOT_A_STEP =
  /^(?:note|tip|warning|caution|purpose|scope|prerequisite|procedure|steps?|result|overview)\b/i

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

    const source = normalise(step.source)
    if (!source || !wanted.includes(source)) {
      add(step.id, 'This step is not in the procedure. Remove it, or add it to the procedure.', true)
    }
    if (NEEDS_DATA.has(step.action) && !step.sampleData?.trim()) {
      add(step.id, `"${step.label}" needs a sample value.`, true)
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
