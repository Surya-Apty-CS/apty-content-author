import type { PlanStep } from '../core/plan.js'
import { normalise, similarity } from '../core/text.js'
import { MAYBE_RECORD, type ActionKind, type ElementInfo, type ElementKind } from '../core/types.js'

const FIELDS: ElementKind[] = ['text', 'lookup', 'date', 'combobox', 'filter']

const FITS: Record<ActionKind, ReadonlySet<ElementKind> | null> = {
  type: new Set(FIELDS),
  date: new Set(['date', 'text', 'filter']),
  lookup: new Set(['lookup', 'text', 'combobox']),
  // Procedures also say "select" about a field with a lookup button beside it.
  select: new Set(['select', 'combobox', 'lookup', 'text']),
  check: new Set(['checkbox', 'radio']),
  uncheck: new Set(['checkbox']),
  'press-enter': new Set([...FIELDS, 'button', 'link']),
  click: null,
  hover: null,
  'right-click': null,
  // Nothing on the screen ever belongs to these.
  message: new Set(),
  branch: new Set(),
}

export interface Ranked<T> {
  item: T
  info: ElementInfo
  score: number
  exact: boolean
  /** Its name fits just as well, but can be that of a record. */
  isHeld: boolean
}

export const fits = (action: ActionKind, info: ElementInfo): boolean => {
  if (action === 'click' && FIELDS.includes(info.kind)) return false
  return FITS[action]?.has(info.kind) ?? true
}

const samePath = (wanted: string[], found: string[]): boolean => {
  const tail = found.slice(-wanted.length)
  return (
    tail.length === wanted.length &&
    wanted.every((part, index) => normalise(part) === normalise(tail[index]!))
  )
}

const isFilter = (step: PlanStep): boolean =>
  step.kind === 'filter' || /\bfilter\b/i.test(`${step.label} ${step.section ?? ''}`)

const LOOKUP_WORDS = /\b(zoom|look ?up|search|browse|magnif\w+|glass|button|icon)\b/g

/** How well a step's label names the field a lookup button belongs to. */
const matchBeside = ({ action, label }: PlanStep, { beside }: ElementInfo): number =>
  action === 'click' && beside ? similarity(normalise(label).replace(LOOKUP_WORDS, ''), beside) : 0
/** A control that carries the name itself comes before a button beside a field of that name. */
const BESIDE = 0.95

/**
 * Orders what is on the screen by how well it fits a step. Uses no AI. What stands before a field can be the record of
 * its row, and a click on that name means the record. Only a plan that names the kind of control means the field, or
 * the button beside it, or a person who says that it `isControl`.
 */
export function rank<T>(
  step: PlanStep,
  items: readonly T[],
  infoOf: (item: T) => ElementInfo,
  isControl = false,
): Ranked<T>[] {
  const wantsFilter = isFilter(step)
  const wantsRecord = step.kind === 'row' || step.kind === 'cell'
  const label = wantsFilter ? step.label.replace(/\bfilter\b/i, '') : step.label
  const meansOnly = (kind: ElementKind): boolean => isControl || step.action !== 'click' || step.kind === kind
  const ranked: Ranked<T>[] = []
  for (const item of items) {
    const info = infoOf(item)
    if (!info.rendered || !fits(step.action, info)) continue
    // A list's filter box and a form's field often carry the same name, and are never interchangeable.
    if ((info.kind === 'filter') !== wantsFilter) continue
    if (info.isRecordData && !wantsRecord) continue
    const found = info.kind === 'filter' ? info.label.replace(/\bfilter\b/i, '') : info.label
    const own = info.code && normalise(info.code) === normalise(step.label) ? 1 : similarity(label, found)
    const beside = matchBeside(step, info)
    let score = Math.max(own, beside * BESIDE)
    if (score === 0) continue
    let exact =
      (own === 1 && (info.labelSource !== MAYBE_RECORD || meansOnly(info.kind))) ||
      (beside === 1 && (!info.besideIsWithheld || meansOnly('button')))
    let isHeld = !exact && (own === 1 || beside === 1)
    if (step.menuPath.length > 0) {
      if (info.menuPath.length > 0 && !samePath(step.menuPath, info.menuPath)) continue
      if (info.kind !== 'menu-item') score -= 0.15
    }
    if (step.section) {
      const place = Math.max(
        similarity(step.section, info.section),
        ...info.section.split(' in ').map(part => similarity(step.section!, part)),
      )
      score += place * 0.2 - 0.1
      if (place < 0.6) exact = isHeld = false
    }
    // One record is as good as another: whether it is a row or a cell says nothing.
    // Many call tabs a menu as well, so that word alone does not choose between the two.
    const isOfKind = step.kind === info.kind || (step.kind === 'menu-item' && info.kind === 'tab')
    if (step.kind && !isOfKind && !info.isRecordData) score -= 0.1
    if (step.action === 'select' && info.kind === 'text') score -= 0.1
    if (!info.enabled) score -= 0.02
    ranked.push({ item, info, score, exact, isHeld })
  }
  return ranked.sort((a, b) => b.score - a.score)
}

export type Decision<T> =
  | { kind: 'certain'; item: T }
  /** Several fit exactly. Only a person can say which one is meant. */
  | { kind: 'twins'; items: T[] }
  | { kind: 'unsure'; items: T[] }
  | { kind: 'nothing' }

export const MAX_CANDIDATES = 40

/** So much more makes one control the better one, such as the kind that the plan names. */
const CLEAR = 0.04
const PRESSED: ReadonlySet<ElementKind> = new Set(['button', 'link', 'menu-item', 'tab'])
/** Whether the name of a step can mean the one as well as the other. A tick box is not a link of that name. */
const isAlike = (a: ElementKind, b: ElementKind): boolean => a === b || (PRESSED.has(a) && PRESSED.has(b))

/** Certain only when a single element carries exactly the label the plan asks for. */
export function decide<T>(ranked: readonly Ranked<T>[]): Decision<T> {
  let exact = ranked.filter(entry => entry.exact)
  const best = exact[0]
  if (exact.length > 1 && best) {
    // The kind the plan names settles it, if it singles one out.
    const clear = exact.filter(entry => best.score - entry.score < CLEAR)
    if (clear.length === 1) exact = clear
  }
  const [only] = exact
  if (only && exact.length === 1) {
    const held = ranked.filter(
      ({ isHeld, info, score }) => isHeld && isAlike(info.kind, only.info.kind) && only.score - score < CLEAR,
    )
    if (held.length === 0) return { kind: 'certain', item: only.item }
    exact = [only, ...held]
  }
  if (exact.length > 1) return { kind: 'twins', items: exact.map(({ item }) => item) }
  if (ranked.length > 0)
    return { kind: 'unsure', items: ranked.slice(0, MAX_CANDIDATES).map(({ item }) => item) }
  return { kind: 'nothing' }
}

/** Whether the AI's pick is also what the labels alone point to. If not, a person decides. */
export function agrees<T>(ranked: readonly Ranked<T>[], picked: T): boolean {
  const [first, second] = ranked
  if (!first || first.item !== picked || first.score < 0.55) return false
  return !second || first.score - second.score >= 0.1
}

/** Whether a control has anything to do with a step's label at all. */
export const resembles = (step: PlanStep, info: ElementInfo): boolean =>
  similarity(step.label, info.label) > 0 || matchBeside(step, info) > 0

/** Whether an element found again later is still the control a step was made for. Record data has no label. */
export const sameControl = (
  info: Pick<ElementInfo, 'label' | 'kind' | 'isRecordData'>,
  known: { label: string; kind: string } | null,
): boolean =>
  !known ||
  (info.kind === known.kind && (info.isRecordData || normalise(info.label) === normalise(known.label)))
