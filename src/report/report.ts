import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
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
    return record ? [{ name: step.name, label: step.label, record }] : []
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

const PHASES: Record<string, string> = {
  find: 'finding the control',
  capture: 'capturing it',
  save: 'saving and checking',
  act: 'carrying it out',
}
const seconds = (milliseconds: number): string => `${(milliseconds / 1000).toFixed(1)} s`

const escape = (text: string): string => text.replace(/[&<>"']/g, char => `&#${char.charCodeAt(0)};`)

const MARKS = { pass: '✓', caution: '!', fail: '✗', 'not-tested': '–' } as const

const minutes = (seconds: number): string =>
  seconds < 90 ? `${seconds} s` : `${(seconds / 60).toFixed(1)} min`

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

export function renderHtml(report: Report): string {
  const { metrics, counts } = report
  const rows = report.steps.map(({ name, record }) => {
    const outcome = record.outcome ?? 'NEEDS YOU'
    const checks = record.checks.map(
      ({ name: check, status, detail }) =>
        `<li class="${status}"><b>${MARKS[status]} ${check}</b> ${escape(detail)}</li>`,
    )
    const more = [
      record.selection && `<p>Selector: <code>${escape(record.selection.selector)}</code></p>`,
      record.trigger && `<p>Advances on: ${record.trigger}</p>`,
      ...record.repairs.map(text => `<p>Repaired: ${escape(text)}</p>`),
      record.note && `<p>${escape(record.note)}</p>`,
    ].filter(Boolean)
    return `<tr class="${outcome === 'NEEDS YOU' ? 'open' : ''}"><td>${record.order ?? '–'}</td>
<td><b>${escape(name)}</b><details${outcome === 'NEEDS YOU' ? ' open' : ''}><summary>Checks</summary><ul>${checks.join('')}</ul>${more.join('')}</details></td>
<td><span class="tag ${outcome.replace(' ', '-')}">${outcome}</span></td></tr>`
  })
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta http-equiv="content-security-policy" content="default-src 'none'; style-src 'unsafe-inline'"><meta name="viewport" content="width=device-width"><title>${escape(report.workflowName)}</title>
<style>
body{font:15px/1.5 system-ui,sans-serif;max-width:900px;margin:32px auto;padding:0 16px;color:#1c2430;background:#fff}
h1{font-size:24px;margin:0}table{width:100%;border-collapse:collapse;margin-top:16px}td,th{padding:10px 8px;border-top:1px solid #d9dee5;text-align:left;vertical-align:top}
ul{list-style:none;padding:0;margin:8px 0}.fail{color:#a4161a}.caution{color:#855a00}.not-tested{color:#5b6675}code{word-break:break-all}
.tag{white-space:nowrap;font-weight:600;font-size:13px}.PASSED{color:#176b3a}.REPAIRED{color:#1d4f91}.NEEDS-YOU{color:#a4161a}summary{cursor:pointer;color:#5b6675}
</style></head><body>
<h1>${escape(report.workflowName)}</h1>
<p>${escape(headline(report))}${report.problem ? ` <span class="fail">${escape(report.problem)}</span> ${escape(report.advice ?? '')}` : ''}</p>
<p>${counts.PASSED} passed, ${counts.REPAIRED} repaired, ${counts['NEEDS YOU']} need you. The workflow is a draft. Review it in Studio and publish it there.</p>
<table><thead><tr><th>#</th><th>Step</th><th>Result</th></tr></thead><tbody>${rows.join('')}</tbody></table>
<h2>Figures</h2>
<p>${minutes(metrics.wallSeconds)} in all, ${minutes(metrics.activeSeconds)} without waiting for a person. ${metrics.retries} retries, ${metrics.questions} questions, ${metrics.aiCalls} AI calls (${metrics.tokensIn} tokens in, ${metrics.tokensOut} out).</p>
<p>${report.phases.map(({ phase, median, longest }) => `${PHASES[phase] ?? escape(phase)}: ${seconds(median)}, at most ${seconds(longest)}`).join('; ')}</p>
<p>Run ${escape(report.runId)}, version ${report.versions.tool}, Studio ${escape(report.versions.studio)}, Node ${report.versions.node}.</p>
</body></html>`
}

export function writeReport(ledger: Ledger, report: Report): string {
  writeFileSync(join(ledger.folder, 'report.json'), JSON.stringify(report, null, 2), { mode: 0o600 })
  const path = join(ledger.folder, 'report.html')
  writeFileSync(path, renderHtml(report), { mode: 0o600 })
  return path
}
