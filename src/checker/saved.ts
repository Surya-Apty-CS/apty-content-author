import type { Branch } from '../core/plan.js'
import type { Settings } from '../core/settings.js'
import { squash } from '../core/text.js'
import type { CheckResult } from '../core/types.js'
import type { StepSettings } from '../studio/form.js'
import type { StoredLook, StoredStep } from '../studio/stored.js'

const verdict = (wrong: readonly string[]): CheckResult =>
  wrong.length === 0
    ? { name: 'saved', status: 'pass', detail: 'The server stored what was meant.' }
    : { name: 'saved', status: 'fail', detail: `In the saved draft ${wrong.join(', ')}.` }

const missing = (order: number): CheckResult => ({
  name: 'saved',
  status: 'fail',
  detail: `The saved draft has no step ${order}.`,
})

/** The places of a message, as the hundredths of the screen Studio stores. */
const percent = (place: Settings['place']): { x: number; y: number } => ({
  x: place.endsWith('left') ? 0 : place.endsWith('right') ? 100 : 50,
  y: place.startsWith('top') ? 0 : place.startsWith('bottom') ? 100 : 50,
})

function wrongButtons(stored: StoredLook, { buttons }: Settings): string[] {
  const wrong: string[] = []
  for (const { label, as, opens } of buttons) {
    const found = stored.buttons.find(button => squash(button.label) === squash(label))
    if (!found) wrong.push(`its button "${label}" is missing`)
    else if (found.as !== as || found.opens !== opens || !found.hasTarget)
      wrong.push(`its button "${label}" is another one than meant`)
  }
  if (stored.buttons.length > buttons.length) wrong.push('it has a button that was not asked for')
  return wrong
}

const wrongEntry = ({ hasEntryRule }: StoredLook, { entryRule }: Settings): string[] =>
  hasEntryRule === Boolean(entryRule) ? [] : [entryRule ? 'it is no entry point' : 'it is an entry point']

const wrongStart = ({ hasStartRule }: StoredLook, { startRule }: Settings): string[] =>
  hasStartRule === Boolean(startRule)
    ? []
    : [startRule ? 'it does not start by itself' : 'it starts by itself']

function wrongLook(stored: StoredLook, wanted: Settings, isOptional: boolean): string[] {
  const { highlight, colour, side, distance, scroll, offScreen, wait } = wanted
  const wrong: string[] = []
  if (stored.highlight !== highlight) wrong.push('its highlight is another one')
  else if ((highlight === 'highlight' || highlight === 'blink') && stored.colour !== colour)
    wrong.push('its highlight has another colour')
  if (stored.side !== side) wrong.push('its balloon is placed elsewhere')
  if (stored.distance !== distance) wrong.push('its balloon has another distance')
  if (stored.scroll !== scroll) wrong.push(scroll ? 'it does not scroll to the element' : 'it scrolls')
  if (stored.offScreen !== offScreen)
    wrong.push(offScreen ? 'it is hidden off the screen' : 'it shows off the screen')
  if (isOptional && stored.wait !== wait) wrong.push('its waiting time is another one')
  return wrong
}

const wrongWords = (stored: StoredStep, order: number, wanted: StepSettings): string[] => [
  ...(stored.order === order ? [] : [`it is number ${stored.order}, not ${order}`]),
  ...(squash(stored.name) === squash(wanted.name) ? [] : ['its name differs']),
  ...(squash(stored.text) === squash(wanted.text) ? [] : ['its text differs']),
]

/** Compares what the server stored with what was meant. */
export function checkSaved(stored: StoredStep | undefined, order: number, wanted: StepSettings): CheckResult {
  if (!stored) return missing(order)
  const wrong = wrongWords(stored, order, wanted)
  if (stored.triggers.length !== 1 || stored.triggers[0] !== wanted.trigger) {
    wrong.push(`it advances on ${stored.triggers.join(' and ') || 'nothing'}, not ${wanted.trigger}`)
  }
  if (stored.optional !== wanted.optional)
    wrong.push(wanted.optional ? 'it is not optional' : 'it is optional')
  wrong.push(...wrongLook(stored.look, wanted.look, wanted.optional))
  wrong.push(...wrongEntry(stored.look, wanted.look), ...wrongStart(stored.look, wanted.look))
  wrong.push(...wrongButtons(stored.look, wanted.look))
  if (!stored.selection?.selector) wrong.push('it has no element')
  return verdict(wrong)
}

export function checkMessage(
  stored: StoredStep | undefined,
  order: number,
  wanted: StepSettings,
): CheckResult {
  if (!stored) return missing(order)
  if (stored.kind !== 'message') return verdict([`step ${order} is no message`])
  const { x, y } = percent(wanted.look.place)
  const isPlaced = Math.abs(stored.look.at.x - x) < 1 && Math.abs(stored.look.at.y - y) < 1
  return verdict([
    ...wrongWords(stored, order, wanted),
    ...(isPlaced ? [] : ['it stands at another place']),
    ...wrongStart(stored.look, wanted.look),
    ...wrongButtons(stored.look, wanted.look),
  ])
}

/** `target` is the number of the step the branch leads to, when that is in this workflow. */
export function checkBranch(
  stored: StoredStep | undefined,
  order: number,
  wanted: Branch,
  target: number | null,
): CheckResult {
  if (!stored) return missing(order)
  const { branch } = stored
  if (stored.kind !== 'branch' || !branch) return verdict([`step ${order} is no branch`])
  return verdict([
    ...(stored.order === order ? [] : [`it is number ${stored.order}, not ${order}`]),
    ...(branch.hasRule ? [] : ['the branch has no rule']),
    ...(branch.to === wanted.to && (wanted.to !== 'step' || branch.order === target)
      ? []
      : ['the branch leads elsewhere']),
  ])
}
