import { squash } from '../core/text.js'
import type { CheckResult } from '../core/types.js'
import type { StepSettings } from '../studio/driver.js'
import type { StoredStep } from '../studio/stored.js'

/** Compares what the server stored with what was meant. */
export function checkSaved(stored: StoredStep | undefined, order: number, wanted: StepSettings): CheckResult {
  const name = 'saved'
  if (!stored) return { name, status: 'fail', detail: `The saved draft has no step ${order}.` }
  const wrong: string[] = []
  if (stored.order !== order) wrong.push(`it is number ${stored.order}, not ${order}`)
  if (squash(stored.name) !== squash(wanted.name)) wrong.push('its name differs')
  if (squash(stored.text) !== squash(wanted.text)) wrong.push('its text differs')
  if (stored.triggers.length !== 1 || stored.triggers[0] !== wanted.trigger) {
    wrong.push(`it advances on ${stored.triggers.join(' and ') || 'nothing'}, not ${wanted.trigger}`)
  }
  if (stored.optional !== wanted.optional)
    wrong.push(wanted.optional ? 'it is not optional' : 'it is optional')
  if (wanted.position && stored.position !== wanted.position) wrong.push('its balloon is placed elsewhere')
  if (!stored.selection?.selector) wrong.push('it has no element')
  return wrong.length === 0
    ? { name, status: 'pass', detail: 'The server stored what was meant.' }
    : { name, status: 'fail', detail: `In the saved draft ${wrong.join(', ')}.` }
}
