/** A workflow drawn from its start to its end, as Studio draws it. */
import type { PlanStep } from '../../core/plan.js'
import { el, type Child } from './dom.js'
import { icon, type IconName } from './icons.js'

export const ACTIONS: Record<PlanStep['action'], [string, IconName]> = {
  click: ['Click', 'click'],
  type: ['Type', 'keyboard'],
  select: ['Choose', 'list'],
  check: ['Tick', 'checkbox'],
  uncheck: ['Untick', 'checkbox'],
  date: ['Enter a date', 'calendar'],
  lookup: ['Look up', 'search'],
  'press-enter': ['Press Enter', 'enter'],
  hover: ['Point at', 'eye'],
  'right-click': ['Right-click', 'click'],
  message: ['Message', 'message'],
  branch: ['Branch', 'branch'],
}

const post = (name: string, sign: IconName, className: string): HTMLElement =>
  el('div', { className: `flow-end ${className}` }, el('span', {}, icon(sign)), name)

/** `between` is what stands on the line after a step. */
export const flow = (
  className: string,
  steps: readonly HTMLElement[],
  between: (index: number) => Child = () => null,
): HTMLElement =>
  el(
    'div',
    { className: `flow ${className}` },
    post('Start', 'flag', 'start'),
    el(
      'ol',
      {},
      steps.map((step, index) => el('li', {}, step, between(index))),
    ),
    post('End', 'check', 'end'),
  )
