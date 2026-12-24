import type { PlanStep } from '../core/plan.js'
import type { Advance } from '../core/settings.js'
import type { CheckResult, ElementInfo, ElementKind, Trigger, WatchedEvents } from '../core/types.js'

/** Clicked or not, what is in these is only complete once the user says so. */
const FILLED_IN: ReadonlySet<ElementKind> = new Set([
  'text',
  'date',
  'lookup',
  'select',
  'combobox',
  'filter',
])
const CHOSEN: Record<Exclude<Advance, 'auto'>, Trigger> = {
  next: 'CLICK_NEXT',
  click: 'CLICK_ELEMENT',
  change: 'CHANGE_ELEMENT',
}

/**
 * What Apty should wait for: the press on what is pressed, and "Next" for what is filled in, unless something
 * else was asked for. `events` are what the element really received when the step was carried out: many rich
 * widgets never fire `change`, and a step waiting for it would hang for ever.
 */
export function chooseTrigger(
  { action, settings: { advance } }: Pick<PlanStep, 'action' | 'settings'>,
  { kind, type }: Pick<ElementInfo, 'kind' | 'type'>,
  events: WatchedEvents | null,
): Trigger {
  if (advance !== 'auto') return CHOSEN[advance]
  switch (action) {
    case 'click':
      return FILLED_IN.has(kind) ? 'CLICK_NEXT' : 'CLICK_ELEMENT'
    case 'right-click':
      return 'MOUSE_RIGHT_CLICK'
    case 'hover':
      return 'MOUSEOVER_ELEMENT'
    case 'check':
    case 'uncheck':
      if (events?.change && ['checkbox', 'radio'].includes(type)) return 'CHANGE_ELEMENT'
      return events?.mousedown ? 'CLICK_ELEMENT' : 'CLICK_NEXT'
    default:
      return 'CLICK_NEXT'
  }
}

const NEEDS: Partial<Record<Trigger, (events: WatchedEvents) => boolean>> = {
  CLICK_ELEMENT: events => events.mousedown > 0 || events.enterOrSpace > 0,
  CHANGE_ELEMENT: events => events.change > 0,
  MOUSEOVER_ELEMENT: events => events.mouseover > 0,
  MOUSE_RIGHT_CLICK: events => events.contextmenu > 0,
}

export function checkTrigger(
  trigger: Trigger,
  performed: boolean,
  events: WatchedEvents | null,
): CheckResult {
  const name = 'trigger'
  const needs = NEEDS[trigger]
  if (!needs) return { name, status: 'pass', detail: 'The user presses "Next".' }
  if (!performed) return { name, status: 'not-tested', detail: 'The element is never pressed by this tool.' }
  if (!events)
    return { name, status: 'caution', detail: 'The screen was replaced at once. The preview decides.' }
  return needs(events)
    ? { name, status: 'pass', detail: 'The element received the event Apty waits for.' }
    : { name, status: 'fail', detail: 'The element never received the event Apty waits for.' }
}
