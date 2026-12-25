/**
 * The guard in the page. It judges a press inside the event itself, before the application hears of it, so
 * nothing can change between the judgement and the press.
 */
import { normalise } from '../core/text.js'
import { TYPING, type ElementInfo } from '../core/types.js'
import { BORROWED, isWorse } from '../policy/consequence.js'
import type { AppProfile } from '../profiles/types.js'
import { codeOf, consequence, describeExactly, isCandidate, kindOf, labelOf } from './describe.js'
import { takesText } from './fields.js'
import { ancestors, contains, deepestAt, isClosedHost, shadowOf } from './tree.js'

/** What the gate judged. The control must still be exactly that when it is pressed. */
export type Judged = Pick<ElementInfo, 'fingerprint' | 'consequence'>

/** `interrupted`: it began well and was then held back. `unseen`: no press arrived in this frame. `null`: the page is a new one and knows of no guard. */
export type PressResult = 'passed' | 'blocked' | 'interrupted' | 'unseen' | null

const PRESS_EVENTS = [
  'pointerdown',
  'mousedown',
  'pointerup',
  'mouseup',
  'click',
  'auxclick',
  'contextmenu',
  'keydown',
  'keypress',
  'keyup',
]
/** A press that arrives later than this was not the one that was judged. */
const GUARD_LIFETIME = 5_000

const PRESSABLE = new Set(['button', 'link', 'menu-item', 'tab', 'option', 'cell'])

/** A component and the button it is built around: one control for a person, two elements in the page. */
function isSameControl(inner: Element, outer: Element, profile: AppProfile): boolean {
  if (codeOf(inner, profile) !== codeOf(outer, profile)) return false
  if (isWorse(consequence(inner, profile), consequence(outer, profile))) return false
  const nameOf = (element: Element): string => {
    const { label, source } = labelOf(element, profile)
    return BORROWED.has(source) ? '' : normalise(label)
  }
  const name = nameOf(inner)
  if (name !== nameOf(outer)) return false
  let rivals = 0
  const count = (node: Element): void => {
    if (node !== inner && !contains(inner, node) && !contains(node, inner)) {
      if (PRESSABLE.has(kindOf(node, profile)) && (!name || nameOf(node) === name)) rivals++
    }
    for (const child of [...node.children, ...(shadowOf(node)?.children ?? [])]) count(child)
  }
  count(outer)
  if (rivals > 0) return false
  if (name) return true
  // Without names, only a control that fills most of the other one can be the same.
  const [small, large] = [inner, outer].map(element => element.getBoundingClientRect())
  return small!.width * small!.height > (large!.width * large!.height) / 2
}

/** What a click on `found` presses: `element` itself, or another control inside it. */
export function pressedInstead(
  found: Element,
  element: Element,
  profile: AppProfile,
): 'nothing' | 'harmless' | 'doubtful' {
  let result: 'nothing' | 'harmless' = 'nothing'
  for (const node of ancestors(found, true)) {
    if (node === element) return result
    if (node.localName !== 'td' && !PRESSABLE.has(kindOf(node, profile)) && !isCandidate(node, profile))
      continue
    if (isSameControl(node, element, profile)) continue
    // The gate and the person judged `element`, so nothing they did not see may be pressed in its place.
    if (consequence(node, profile) !== 'none') return 'doubtful'
    result = 'harmless'
  }
  return result
}

export interface PressGuard {
  /** Has to be called again after `document.open()`. Listening twice does nothing. */
  listen(): void
  arm(element: Element | null, expected: Judged | typeof TYPING | null): void
  disarm(): PressResult
  shield(up: boolean): void
}

export function createGuard(profile: () => AppProfile, idOf: (element: Element) => number): PressGuard {
  let guard: {
    element: Element | null
    expected: Judged | typeof TYPING | null
    until: number
    isOver: boolean
    result: PressResult
  } | null = null

  const landing = (event: Event): Element | null => {
    const [target] = event.composedPath()
    // The click after Enter has no place, and one after a move goes to what both places share.
    if (
      event instanceof MouseEvent &&
      (event.type !== 'click' || (target instanceof Element && isClosedHost(target)))
    ) {
      return deepestAt(event.clientX, event.clientY)
    }
    if (event instanceof MouseEvent) return target instanceof Element ? target : null
    let found = document.activeElement
    for (let inner = found; inner; inner = shadowOf(inner)?.activeElement ?? null) found = inner
    return found
  }

  const mayBegin = (event: Event): boolean => {
    const { element, expected } = guard!
    const found = landing(event)
    if (!element?.isConnected || !expected || !found || !contains(element, found)) return false
    if (expected === TYPING) return takesText(found)
    const current = profile()
    if (pressedInstead(found, element, current) === 'doubtful') return false
    const now = describeExactly(element, idOf(element), current)
    return now.fingerprint === expected.fingerprint && now.consequence === expected.consequence
  }

  /** Many controls act on the first event and are gone by the next. Only landing on something doubtful is wrong. */
  const mayGoOn = (event: Event): boolean => {
    const { element, expected } = guard!
    const found = landing(event)
    if (!found || (expected === TYPING && event.type !== 'click' && takesText(found))) return true
    const current = profile()
    if (element && expected !== TYPING && contains(element, found)) {
      if (pressedInstead(found, element, current) === 'doubtful') return false
      if (consequence(element, current) !== expected?.consequence) return false
      // A harmless control may rename itself while pressed. One that a person allowed must stay what it was.
      return (
        expected.consequence === 'none' ||
        !element.isConnected ||
        describeExactly(element, idOf(element), current).fingerprint === expected.fingerprint
      )
    }
    for (const node of ancestors(found, true)) {
      if (PRESSABLE.has(kindOf(node, current)) || isCandidate(node, current)) {
        if (consequence(node, current) !== 'none') return false
      }
    }
    return true
  }

  const onPress = (event: Event): void => {
    if (!guard || guard.isOver || !event.isTrusted) return
    const isLate = performance.now() > guard.until
    if (guard.result === null) guard.result = !isLate && mayBegin(event) ? 'passed' : 'blocked'
    else if (guard.result === 'passed' && (isLate || !mayGoOn(event))) guard.result = 'interrupted'
    // A guard nobody took down costs a person one press, and then steps aside.
    if (isLate && ['click', 'auxclick', 'contextmenu', 'keyup'].includes(event.type)) guard.isOver = true
    if (guard.result === 'passed') return
    event.preventDefault()
    event.stopImmediatePropagation()
  }

  let shielded: Element | null = null
  const holdBack = (event: Event): void => {
    if (!event.isTrusted) return
    event.preventDefault()
    event.stopImmediatePropagation()
  }

  return {
    listen() {
      for (const type of PRESS_EVENTS)
        window.addEventListener(type, onPress, { capture: true, passive: false })
    },
    arm(element, expected) {
      guard = { element, expected, until: performance.now() + GUARD_LIFETIME, isOver: false, result: null }
    },
    disarm() {
      const result = guard && (guard.result ?? 'unseen')
      guard = null
      return result
    },
    shield(up) {
      for (const type of PRESS_EVENTS) shielded?.removeEventListener(type, holdBack, true)
      shielded = up ? document.documentElement : null
      for (const type of PRESS_EVENTS) shielded?.addEventListener(type, holdBack, true)
    },
  }
}
