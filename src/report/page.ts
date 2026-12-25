/** The report as a page of its own: one file without scripts, which opens anywhere and can be passed on. */
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { Ledger } from '../core/ledger.js'
import type { CheckResult, Outcome } from '../core/types.js'
import { headline, type Report } from './report.js'

const PHASES: Record<string, string> = {
  find: 'Finding the control',
  capture: 'Capturing it',
  save: 'Saving and checking',
  act: 'Carrying it out',
}
const MARKS: Record<CheckResult['status'], string> = { pass: '✓', caution: '!', fail: '✗', 'not-tested': '–' }
const RESULTS: Record<Outcome, { word: string; count: string; tone: string }> = {
  PASSED: { word: 'Passed', count: 'passed', tone: 'good' },
  REPAIRED: { word: 'Repaired', count: 'repaired', tone: 'good' },
  'NEEDS YOU': { word: 'Needs you', count: 'for you to look at', tone: 'bad' },
}

const seconds = (milliseconds: number): string => `${(milliseconds / 1000).toFixed(1)} s`
const minutes = (all: number): string => (all < 90 ? `${all} s` : `${(all / 60).toFixed(1)} min`)
const escape = (text: string): string => text.replace(/[&<>"']/g, char => `&#${char.charCodeAt(0)};`)

let style: string | null = null
const styleSheet = (): string =>
  (style ??= readFileSync(new URL('../../dist/report/report.css', import.meta.url), 'utf8'))

function stepRow({ name, record }: Report['steps'][number]): string {
  const outcome = record.outcome ?? 'NEEDS YOU'
  const { word, tone } = RESULTS[outcome]
  const isWorthALook = tone === 'bad' || record.checks.some(({ status }) => status === 'caution')
  const checks = record.checks.map(
    ({ status, detail }) =>
      `<li class="${status}"><span class="mark">${MARKS[status]}</span>${escape(detail)}</li>`,
  )
  const more = [
    record.selection && `<p>Selector: <code>${escape(record.selection.selector)}</code></p>`,
    record.trigger && `<p>Advances on: ${escape(record.trigger)}</p>`,
    ...record.repairs.map(text => `<p>Repaired: ${escape(text)}</p>`),
    record.note && `<p>${escape(record.note)}</p>`,
  ].filter(Boolean)
  return `<li class="step ${tone}"><span class="number">${record.order ?? '–'}</span><div>
<div class="step-head"><h3>${escape(name)}</h3><span class="tag ${tone}">${word}</span></div>
<details${isWorthALook ? ' open' : ''}><summary>What was checked</summary><ul class="checks">${checks.join('')}</ul>${more.join('')}</details>
</div></li>`
}

const figure = (name: string, value: string): string => `<div><dt>${name}</dt><dd>${value}</dd></div>`

export function renderHtml(report: Report): string {
  const { metrics, counts, versions, problem, advice } = report
  const isWhole = report.status === 'finished' && counts['NEEDS YOU'] === 0
  const outcomes = Object.entries(RESULTS)
    .map(([outcome, { count, tone }]) => ({ number: counts[outcome as Outcome], count, tone }))
    .filter(({ number }) => number > 0)
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8">
<meta http-equiv="content-security-policy" content="default-src 'none'; style-src 'unsafe-inline'">
<meta name="viewport" content="width=device-width">
<title>${escape(report.workflowName)}</title>
<style>${styleSheet()}</style></head><body>
<header><p>Apty <b>Content Author</b></p><p>Report</p></header>
<main>
<h1>${escape(report.workflowName)}</h1>
<section class="result ${isWhole ? 'good' : 'bad'}">
<p class="headline">${escape(headline(report))}</p>
${problem ? `<p>${escape(problem)} ${escape(advice ?? '')}</p>` : ''}
<ul class="counts">${outcomes.map(({ number, count, tone }) => `<li class="tag ${tone}">${number} ${count}</li>`).join('')}</ul>
<p>The workflow is a draft. Review it in Studio and publish it there.</p>
</section>
<h2>Steps</h2>
<ol class="steps">${report.steps.map(stepRow).join('')}</ol>
${report.open.length > 0 ? `<h2>What the text left open</h2>\n<ul>${report.open.map(point => `<li>${escape(point)}</li>`).join('')}</ul>` : ''}
<h2>Figures</h2>
<dl>
${figure('In all', minutes(metrics.wallSeconds))}
${figure('Without waiting for a person', minutes(metrics.activeSeconds))}
${figure('Retries', String(metrics.retries))}
${figure('Questions', String(metrics.questions))}
${figure('AI calls', `${metrics.aiCalls} (${metrics.tokensIn} tokens in, ${metrics.tokensOut} out)`)}
${report.phases.map(({ phase, median, longest }) => figure(PHASES[phase] ?? escape(phase), `${seconds(median)}, at most ${seconds(longest)}`)).join('\n')}
</dl>
<footer>Run ${escape(report.runId)}, version ${versions.tool}, Studio ${escape(versions.studio)}, Node ${versions.node}.</footer>
</main></body></html>`
}

export function writeReport(ledger: Ledger, report: Report): string {
  writeFileSync(join(ledger.folder, 'report.json'), JSON.stringify(report, null, 2), { mode: 0o600 })
  const path = join(ledger.folder, 'report.html')
  writeFileSync(path, renderHtml(report), { mode: 0o600 })
  return path
}
