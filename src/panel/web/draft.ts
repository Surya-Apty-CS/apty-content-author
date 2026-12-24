/** The plan as a person changes it, before it is approved. */
import type { Branch, Plan, PlanStep } from '../../core/plan.js'
import type { Settings } from '../../core/settings.js'

const BRANCH: Branch = { rule: '', to: 'step', stepId: null, workflow: null, step: null }

function newStep(plan: Plan, settings: Settings, changes: Partial<PlanStep>): PlanStep {
  let number = 1
  while (plan.steps.some(({ id }) => id === `p${number}`)) number++
  return {
    id: `p${number}`,
    source: 'Added while checking the plan',
    origin: 'person',
    reason: null,
    action: 'message',
    label: 'Message',
    kind: null,
    section: null,
    menuPath: [],
    sampleData: null,
    proposedData: null,
    name: '',
    text: '',
    optional: false,
    final: false,
    own: [],
    branch: null,
    settings: structuredClone(settings),
    ...changes,
  }
}

export const newMessage = (plan: Plan, settings: Settings): PlanStep => newStep(plan, settings, {})

/** `line` is the line of the procedure this branch is for. */
export function newBranch(plan: Plan, settings: Settings, line?: string): PlanStep {
  const step = newStep(plan, settings, {
    action: 'branch',
    branch: structuredClone(BRANCH),
    ...(line ? { source: line } : {}),
  })
  nameBranch(step, plan)
  return step
}

/** Studio gives a branch neither name nor text, so these only say in the lists here what it does. */
export function nameBranch(step: PlanStep, { steps }: Plan): void {
  if (!step.branch) return
  const { rule, to, stepId, workflow } = step.branch
  const target = steps.find(({ id }) => id === stepId)?.name ?? '…'
  const leads = {
    end: 'ends the workflow',
    step: `goes to "${target}"`,
    workflow: `goes to "${workflow ?? '…'}"`,
  }[to]
  step.label = rule || 'Branch'
  step.name = `If "${rule || '…'}"`.slice(0, 80)
  step.text = `While "${rule || '…'}" holds, it ${leads}.`.slice(0, 300)
}

/** The place after the last step that comes before this line of the procedure, but never the very last one. */
export function placeFor(line: string, { steps }: Plan, procedure: string): number {
  const place = procedure.indexOf(line)
  const before = steps.findLastIndex(({ source }) => {
    const found = procedure.indexOf(source)
    return source !== '' && found >= 0 && found < place
  })
  return Math.min(before + 1, steps.length - 1)
}

/** Where a step comes from, so that nobody has to guess what was asked for and what was added. */
export function sourceOf({ origin, source, reason }: PlanStep, procedure: string): string {
  if (origin === 'screen') return `Added. ${reason ?? ''}`
  const isQuoted = source.startsWith('Added ') || procedure.includes(source)
  if (origin === 'person' && !isQuoted) return `You said: ${source}`
  if (origin === 'wish') return reason ? `For your wish: ${reason}` : 'For your wish'
  return source
}

const PLACE = 'draft'
/** Changes that nobody has sent yet. They survive a reload, and go with this tab. */
export const keepDraft = (plan: Plan, draft: Plan): void =>
  sessionStorage.setItem(PLACE, JSON.stringify({ of: JSON.stringify(plan), draft }))

export function draftOf(plan: Plan): Plan {
  const kept = JSON.parse(sessionStorage.getItem(PLACE) ?? 'null') as { of: string; draft: Plan } | null
  sessionStorage.removeItem(PLACE)
  return kept?.of === JSON.stringify(plan) ? kept.draft : structuredClone(plan)
}
