import type { ActionKind, CheckResult, ElementInfo, Trigger, WatchedEvents } from '../core/types.js'

/**
 * What Apty should wait for. `events` are what the element really received when the step was carried out:
 * many rich widgets never fire `change`, and a step waiting for it would hang for ever.
 */
export function chooseTrigger(
  action: ActionKind,
  info: Pick<ElementInfo, 'tag' | 'type'>,
  events: WatchedEvents | null,
): Trigger {
  switch (action) {
    case 'click':
      return 'CLICK_ELEMENT'
    case 'right-click':
      return 'MOUSE_RIGHT_CLICK'
    case 'hover':
      return 'MOUSEOVER_ELEMENT'
    case 'check':
    case 'uncheck':
      if (events?.change && ['checkbox', 'radio'].includes(info.type)) return 'CHANGE_ELEMENT'
      return events?.mousedown ? 'CLICK_ELEMENT' : 'CLICK_NEXT'
    case 'select':
      return info.tag === 'select' && events?.change ? 'CHANGE_ELEMENT' : 'CLICK_NEXT'
    // Typing, dates, lookups and Enter: only the user knows when the field is finished.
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
