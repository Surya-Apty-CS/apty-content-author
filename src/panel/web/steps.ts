/** The flow while it is being built and once it is done: which step stands where. */
import type { StepRecord } from '../../core/ledger.js'
import type { PlanStep } from '../../core/plan.js'
import type { CheckStatus, StepState } from '../../core/types.js'
import type { PanelState } from '../state.js'
import { el, type foldings } from './dom.js'
import { flow } from './flow.js'
import { icon, type IconName } from './icons.js'

const STATES: Record<StepState, string> = {
  planned: 'Waiting',
  'target-found': 'Found',
  captured: 'Captured',
  configured: 'Settings entered',
  verified: 'Checked',
  saved: 'Saved',
  previewed: 'Previewed',
  blocked: 'Left out',
}
const OUTCOMES = { PASSED: 'Passed', REPAIRED: 'Repaired', 'NEEDS YOU': 'Needs you' }
const SIGNS: Record<CheckStatus, [IconName, string]> = {
  pass: ['check', 'Passed'],
  caution: ['warning', 'Take care'],
  fail: ['close', 'Failed'],
  'not-tested': ['info', 'Not tested'],
}

type Tone = 'waiting' | 'current' | 'done' | 'open'
function toneOf(record: StepRecord | undefined, isCurrent: boolean): Tone {
  if (record?.outcome === 'NEEDS YOU' || record?.state === 'blocked') return 'open'
  if (isCurrent) return 'current'
  return record?.outcome || record?.state === 'saved' || record?.state === 'previewed' ? 'done' : 'waiting'
}

function checksOf({ stepId, checks }: StepRecord, folding: ReturnType<typeof foldings>): HTMLElement | null {
  if (checks.length === 0) return null
  const passed = checks.filter(({ status }) => status === 'pass').length
  return folding(
    stepId,
    `${passed} of ${checks.length} checks passed`,
    el(
      'ul',
      { className: 'checks' },
      checks.map(({ status, detail }) => {
        const [sign, word] = SIGNS[status]
        return el(
          'li',
          { className: status },
          icon(sign),
          el('span', { className: 'unseen' }, `${word}: `),
          detail,
        )
      }),
    ),
  )
}

function stepRow(
  step: PlanStep,
  number: number,
  record: StepRecord | undefined,
  isCurrent: boolean,
  folding: ReturnType<typeof foldings>,
): HTMLElement {
  const tone = toneOf(record, isCurrent)
  const failed = record?.checks.filter(({ status }) => status === 'fail') ?? []
  const word = record?.outcome ? OUTCOMES[record.outcome] : STATES[record?.state ?? 'planned']
  return el(
    'div',
    { className: `step-row ${tone}`, ...(isCurrent ? { 'aria-current': 'step' } : {}) },
    el(
      'span',
      { className: 'marker', 'aria-hidden': 'true' },
      tone === 'done' ? icon('check') : tone === 'open' ? icon('warning') : String(number),
    ),
    el(
      'div',
      { className: 'step-row-body' },
      el('p', { className: 'step-name' }, `${number}. ${step.name}`),
      el('p', { className: 'step-state' }, isCurrent && word === 'Waiting' ? 'Working on it' : word),
      step.origin === 'screen' && el('p', { className: 'hint' }, `Added. ${step.reason ?? ''}`),
      failed.map(({ detail }) => el('p', { className: 'failed' }, detail)),
      record?.repairs.map(text => el('p', { className: 'hint' }, text)),
      record?.note && el('p', { className: 'hint' }, record.note),
      record && checksOf(record, folding),
    ),
  )
}

export function stepFlow(
  { plan, records, currentId }: Pick<PanelState, 'plan' | 'records' | 'currentId'>,
  folding: ReturnType<typeof foldings>,
): HTMLElement {
  const byId = new Map(records.map(record => [record.stepId, record]))
  return flow(
    'run-flow',
    (plan?.steps ?? []).map((step, index) =>
      stepRow(step, index + 1, byId.get(step.id), step.id === currentId, folding),
    ),
  )
}

/** How many steps are through, of how many. */
export const progressOf = ({ plan, records }: PanelState): { done: number; all: number } => ({
  done: records.filter(record => toneOf(record, false) !== 'waiting').length,
  all: plan?.steps.length ?? 0,
})
