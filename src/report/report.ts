import { writeFileSync } from 'node:fs'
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
  versions: { node: string; tool: string }
  steps: Array<{ name: string; label: string; record: StepRecord }>
}

export const TOOL_VERSION = '0.1.0'

export function buildReport(plan: Plan, ledger: Ledger, result: RunResult): Report {
  const counts: Record<Outcome, number> = { PASSED: 0, REPAIRED: 0, 'NEEDS YOU': 0 }
  const byId = new Map(result.records.map(record => [record.stepId, record]))
  const steps = plan.steps.flatMap(step => {
    const record = byId.get(step.id)
    return record ? [{ name: step.name, label: step.label, record }] : []
  })
  for (const { record } of steps) counts[record.outcome ?? 'NEEDS YOU']++
  const ai = ledger.entries().filter(entry => entry.type === 'ai')
  return {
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
    versions: { node: process.version, tool: TOOL_VERSION },
    steps,
  }
}

const escape = (text: string): string => text.replace(/[&<>"']/g, char => `&#${char.charCodeAt(0)};`)

const MARKS = { pass: '✓', caution: '!', fail: '✗', 'not-tested': '–' } as const

const minutes = (seconds: number): string =>
  seconds < 90 ? `${seconds} s` : `${(seconds / 60).toFixed(1)} min`

export function headline({ status, counts, steps }: Report): string {
  if (status !== 'finished') return 'The run ended before the draft was complete.'
  if (counts['NEEDS YOU'] === 0) return `All ${steps.length} steps are ready for your review.`
  return `${counts['NEEDS YOU']} of ${steps.length} steps need you.`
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
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>${escape(report.workflowName)}</title>
<style>
body{font:15px/1.5 system-ui,sans-serif;max-width:900px;margin:32px auto;padding:0 16px;color:#1c2430;background:#fff}
h1{font-size:24px;margin:0}table{width:100%;border-collapse:collapse;margin-top:16px}td,th{padding:10px 8px;border-top:1px solid #d9dee5;text-align:left;vertical-align:top}
ul{list-style:none;padding:0;margin:8px 0}.fail{color:#a4161a}.caution{color:#855a00}.not-tested{color:#5b6675}code{word-break:break-all}
.tag{white-space:nowrap;font-weight:600;font-size:13px}.PASSED{color:#176b3a}.REPAIRED{color:#1d4f91}.NEEDS-YOU{color:#a4161a}summary{cursor:pointer;color:#5b6675}
</style></head><body>
<h1>${escape(report.workflowName)}</h1>
<p>${headline(report)}${report.problem ? ` <span class="fail">${escape(report.problem)}</span> ${escape(report.advice ?? '')}` : ''}</p>
<p>${counts.PASSED} passed, ${counts.REPAIRED} repaired, ${counts['NEEDS YOU']} need you. The workflow is a draft. Review it in Studio and publish it there.</p>
<table><thead><tr><th>#</th><th>Step</th><th>Result</th></tr></thead><tbody>${rows.join('')}</tbody></table>
<h2>Figures</h2>
<p>${minutes(metrics.wallSeconds)} in all, ${minutes(metrics.activeSeconds)} without waiting for a person. ${metrics.retries} retries, ${metrics.questions} questions, ${metrics.aiCalls} AI calls (${metrics.tokensIn} tokens in, ${metrics.tokensOut} out).</p>
<p>Run ${escape(report.runId)}, version ${report.versions.tool}, Node ${report.versions.node}.</p>
</body></html>`
}

export function writeReport(ledger: Ledger, report: Report): string {
  writeFileSync(join(ledger.folder, 'report.json'), JSON.stringify(report, null, 2), { mode: 0o600 })
  const path = join(ledger.folder, 'report.html')
  writeFileSync(path, renderHtml(report), { mode: 0o600 })
  return path
}
