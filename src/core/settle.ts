import { isMadeUp, MAX_STEP_NAME, NEEDS_DATA, reviewPlan, type Plan, type PlanStep } from './plan.js'
import { settingProblems } from './settings.js'
import { clip, normalise, similarity } from './text.js'

/** How alike a step's quote and a line have to be, so that the line can be what was meant. */
const ALIKE = 0.6
const NUMBERING = /^[\s\d.)|-]+/

/** What goes into a field when nobody proposes anything. */
const lastResort = ({ action }: PlanStep): string =>
  action === 'date' ? new Date().toISOString().slice(0, 10) : 'Example'

const list = (steps: readonly PlanStep[]): string => steps.map(({ label }) => `"${label}"`).join(', ')

/** The line of the document a step means, although it does not quote it exactly. */
function lineMeant({ source }: PlanStep, lines: readonly string[]): string | null {
  const [best] = lines
    .map(line => ({ line, score: similarity(source, line.replace(NUMBERING, '')) }))
    .toSorted((a, b) => b.score - a.score)
  return best && best.score >= ALIKE ? best.line : null
}

/**
 * Gives steps with the same name or ID others. The first one keeps its own, so more steps change nothing before
 * them. IDs that are `taken` go to no step here.
 */
export function apart(steps: readonly PlanStep[], taken: Iterable<string> = []): PlanStep[] {
  const ids = new Set(taken)
  const names = new Set<string>()
  return steps.map(step => {
    let { id, name } = step
    for (let count = 2; names.has(normalise(name)); count++)
      name = `${clip(step.name, MAX_STEP_NAME - 4)} ${count}`
    for (let count = 2; ids.has(id); count++) id = `${step.id}-${count}`
    names.add(normalise(name))
    ids.add(id)
    return { ...step, id, name }
  })
}

/**
 * Settles what a plan leaves open, so that the work can begin at once. Every decision is written down in `open`,
 * which the panel and the report show. What it cannot settle is left for `reviewPlan` to find.
 */
export function settlePlan(plan: Plan, text: string): Plan {
  const open = [...(plan.open ?? []), ...plan.questions]
  const lines = text.split(/\r?\n/)
  const wanted = normalise(text)
  const steps = plan.steps.flatMap(step => {
    const quote = normalise(step.source)
    const isFromText = step.origin === 'procedure' || step.origin === 'wish'
    const isQuoted = !isFromText || (quote && wanted.includes(quote))
    const source = isQuoted ? step.source : lineMeant(step, lines)
    if (source === null) {
      open.push(`"${step.name}" is left out, because your text does not ask for it.`)
      return []
    }
    const [wrong] = settingProblems(step.settings, step.optional).filter(([, blocking]) => blocking)
    if (wrong) open.push(`The extra buttons of "${step.name}" are left out. ${wrong[0]}`)
    const needsValue = NEEDS_DATA.has(step.action) && !step.sampleData?.trim()
    const value = step.proposedData?.trim() || lastResort(step)
    return {
      ...step,
      source,
      text: step.text.replace(/<[a-z/][^>]*>/gi, ''),
      settings: wrong ? { ...step.settings, buttons: [] } : step.settings,
      ...(needsValue ? { sampleData: value, proposedData: value } : {}),
    }
  })
  const madeUp = steps.filter(isMadeUp)
  if (madeUp.length > 0) open.push(`The text gives no value for ${list(madeUp)}. Made-up ones are used.`)
  const settled = { ...plan, steps: apart(steps), questions: [] }
  for (const { lacks, line } of reviewPlan(settled, text))
    if (lacks === 'branch') open.push(`There is a choice here, and the workflow goes straight on: "${line}"`)
  return { ...settled, open }
}
