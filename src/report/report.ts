import { readFileSync } from 'node:fs'
import type { Ledger, StepRecord } from '../core/ledger.js'
import type { Plan } from '../core/plan.js'
import type { Outcome } from '../core/types.js'
import type { RunResult } from '../orchestrator/run.js'

export interface Report {
  runId: string
  workflowName: string
  status: RunResult['status']
  problem: string | null
  advice: string | null
  workflowId: string | null
  counts: Record<Outcome, number>
  metrics: RunResult['metrics'] & { aiCalls: number; tokensIn: number; tokensOut: number }
  /** How long each kind of work took, in milliseconds. */
  phases: Array<{ phase: string; times: number; median: number; longest: number }>
  versions: { node: string; tool: string; studio: string }
  steps: Array<{ name: string; label: string; record: StepRecord }>
  /** What the text left open, and how it was settled without asking. */
  open: string[]
}

const { version } = JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8')) as {
  version: string
}
export const TOOL_VERSION = version

export function buildReport(plan: Plan, ledger: Ledger, result: RunResult): Report {
  const counts: Record<Outcome, number> = { PASSED: 0, REPAIRED: 0, 'NEEDS YOU': 0 }
  const byId = new Map(result.records.map(record => [record.stepId, record]))
  const steps = plan.steps.flatMap(step => {
    const record = byId.get(step.id)
    return record ? [{ name: ledger.hideSamples(step.name), label: step.label, record }] : []
  })
  for (const { record } of steps) counts[record.outcome ?? 'NEEDS YOU']++
  const ai = ledger.entries().filter(entry => entry.type === 'ai')
  // The report is what people pass on.
  return ledger.withoutSamples({
    runId: ledger.runId,
    workflowName: plan.workflowName,
    status: result.status,
    problem: result.problem,
    advice: result.advice,
    workflowId: result.workflowId,
    counts,
    metrics: {
      ...result.metrics,
      aiCalls: ai.length,
      tokensIn: ai.reduce((sum, { input }) => sum + input, 0),
      tokensOut: ai.reduce((sum, { output }) => sum + output, 0),
    },
    phases: phasesOf(ledger),
    versions: { node: process.version, tool: TOOL_VERSION, studio: result.studioVersion },
    steps,
    open: (plan.open ?? []).map(point => ledger.hideSamples(point)),
  })
}

function phasesOf(ledger: Ledger): Report['phases'] {
  const all = new Map<string, number[]>()
  for (const entry of ledger.entries()) {
    if (entry.type !== 'live' || entry.event.type !== 'timing' || entry.event.stepId === 'preview') continue
    const { phase, milliseconds } = entry.event
    all.set(phase, [...(all.get(phase) ?? []), milliseconds])
  }
  return [...all].map(([phase, unsorted]) => {
    const times = unsorted.toSorted((a, b) => a - b)
    return { phase, times: times.length, median: times[times.length >> 1]!, longest: times.at(-1)! }
  })
}

export function headline({ status, counts, steps }: Report): string {
  if (status !== 'finished') return 'The run ended before the draft was complete.'
  const open = steps.filter(({ record }) => record.outcome === 'NEEDS YOU')
  const [first] = open
  const unpressed = steps.filter(({ record }) => record.order !== null && !record.performed)
  // Said even when all is well: nobody should think that it was tried.
  const limits = unpressed.map(
    ({ label }) => ` "${label}" is never pressed, so what happens after it is not tested.`,
  )
  if (!first) return `All ${steps.length} steps are ready for your review.${limits.join('')}`
  const others =
    open.length > 1 ? ` So ${open.length === 2 ? 'does one more' : `do ${open.length - 1} more`}.` : ''
  return `${counts.PASSED + counts.REPAIRED} of ${steps.length} steps are ready. Step ${steps.indexOf(first) + 1}, "${first.name}", needs you: ${reasonFor(first.record)}${others}${limits.join('')}`
}

/** The one thing to look at first. */
function reasonFor({ checks, note }: StepRecord): string {
  const problem =
    checks.find(({ status }) => status === 'fail') ??
    (note ? undefined : checks.find(({ status }) => status === 'not-tested'))
  return problem?.detail ?? note ?? 'It was not finished.'
}
