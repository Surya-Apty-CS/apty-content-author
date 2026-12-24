import { z } from 'zod'
import {
  applySetting,
  describeSettings,
  SETTING_NAMES,
  settingFits,
  STUDIO_DEFAULTS,
  type Adjustable,
  type Settings,
} from './settings.js'
import { normalise } from './text.js'
import { ACTIONS, KINDS, type ActionKind, type ElementKind } from './types.js'

/** One setting for many steps. An empty list or null means that it does not matter. */
export const RuleSchema = z.object({
  /** The person's own words. */
  line: z.string(),
  kinds: z.array(z.enum(KINDS)),
  actions: z.array(z.enum(ACTIONS)),
  /** The text on the control. */
  label: z.string().nullable(),
  position: z.enum(['any', 'first', 'last']),
  setting: z.enum(SETTING_NAMES),
  value: z.string(),
})
export type Rule = z.infer<typeof RuleSchema>

/** What a person wants for every step, sorted by who has to see to it. */
export const HouseRulesSchema = z.object({
  /** Code carries these out. */
  settings: z.array(RuleSchema),
  /** How names and texts are written. These go to the AI that writes them. */
  wording: z.array(z.string()),
  /** What cannot be a rule here, and why. Nothing is dropped in silence. */
  unused: z.array(z.object({ line: z.string(), why: z.string() })),
})
export type HouseRules = z.infer<typeof HouseRulesSchema>

export const NO_RULES: HouseRules = { settings: [], wording: [], unused: [] }

const MOST_LINES = 60
const LONGEST_LINE = 400

/** The rules in a text: one per line, without signs in front. A line that starts with # is a remark. */
export const ruleLines = (text: string): string[] =>
  text
    .split(/\r?\n/)
    .map(line => line.replace(/^\s*(?:[-*•]|\d+[.)])\s+/, '').trim())
    .filter(line => line && !line.startsWith('#'))
    .slice(0, MOST_LINES)
    .map(line => line.slice(0, LONGEST_LINE))

export interface Ruled extends Adjustable {
  id: string
  action: ActionKind
  label: string
  kind: ElementKind | null
  own: readonly string[]
}

/** What a control most likely is, as long as nobody has seen it. A click can be on anything. */
const LIKELY: Partial<Record<ActionKind, ElementKind>> = {
  type: 'text',
  date: 'date',
  lookup: 'lookup',
  select: 'combobox',
  check: 'checkbox',
  uncheck: 'checkbox',
}

const isFor = (
  { kinds, actions, label, position, setting }: Rule,
  step: Ruled,
  kind: ElementKind | null,
  steps: ReadonlyArray<Pick<Ruled, 'id' | 'action'>>,
): boolean => {
  const inRow = steps.filter(({ action }) => action !== 'branch')
  const wanted = { any: step.id, first: inRow[0]?.id, last: inRow.at(-1)?.id }[position]
  return (
    settingFits(step.action, setting) &&
    wanted === step.id &&
    (kinds.length === 0 || (kind !== null && kinds.includes(kind))) &&
    (actions.length === 0 || (step.action !== 'branch' && actions.includes(step.action))) &&
    (label === null || normalise(label) === normalise(step.label))
  )
}

/** What is said for certain steps wins over what is said for all. How long to wait depends on what is optional. */
const rankOf = ({ kinds, actions, label, position, setting }: Rule): number => {
  if (setting === 'wait') return 2
  return kinds.length > 0 || actions.length > 0 || label !== null || position !== 'any' ? 1 : 0
}

/**
 * The settings of one step: Studio's defaults, then the house style, then the rules for all steps, then the ones
 * for certain steps, and last what was said about this very step. `kind` is what its control really is.
 */
export function settle(
  step: Ruled,
  steps: ReadonlyArray<Pick<Ruled, 'id' | 'action'>>,
  rules: HouseRules,
  style: Partial<Settings>,
  kind: ElementKind | null = step.kind ?? LIKELY[step.action] ?? null,
): Adjustable {
  let result: Adjustable = { optional: step.optional, settings: { ...STUDIO_DEFAULTS, ...style } }
  for (const rule of rules.settings.toSorted((a, b) => rankOf(a) - rankOf(b))) {
    if (!isFor(rule, step, kind, steps) || (rule.setting === 'wait' && !result.optional)) continue
    const applied = applySetting(result, rule.setting, rule.value)
    if (applied.ok) result = { optional: applied.optional, settings: applied.settings }
  }
  const own = Object.fromEntries(Object.entries(step.settings).filter(([name]) => step.own.includes(name)))
  return {
    optional: step.own.includes('optional') ? step.optional : result.optional,
    settings: { ...result.settings, ...own },
  }
}

/** Brings all steps of a plan in line with the rules, as far as that is possible before anyone has seen a control. */
export function withRules<P extends { steps: Ruled[] }>(
  plan: P,
  rules: HouseRules,
  style: Partial<Settings>,
): P & { rules: HouseRules } {
  const steps = plan.steps.map(step => ({ ...step, ...settle(step, plan.steps, rules, style) }))
  return { ...plan, steps, rules }
}

/** Notes which settings a person changed by hand, so that no rule changes them back. */
export function withOwn<P extends { steps: Ruled[] }>(before: P, after: P): P {
  return {
    ...after,
    steps: after.steps.map(step => {
      const old = before.steps.find(({ id }) => id === step.id)
      const { optional, settings } = old ?? { optional: false, settings: STUDIO_DEFAULTS }
      const isChanged = (name: keyof Settings) =>
        JSON.stringify(settings[name]) !== JSON.stringify(step.settings[name])
      const changed = (Object.keys(STUDIO_DEFAULTS) as Array<keyof Settings>).filter(isChanged)
      const own = [...step.own, ...changed, ...(optional === step.optional ? [] : ['optional'])]
      return { ...step, own: [...new Set(own)] }
    }),
  }
}

/** Whether a setting makes sense at all, before any step is at hand. */
export const tryRule = ({ setting, value }: Pick<Rule, 'setting' | 'value'>) =>
  applySetting({ optional: false, settings: STUDIO_DEFAULTS }, setting, value)

const list = (names: readonly string[]): string =>
  names.length < 2 ? names.join('') : `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`

/** A rule in the words of this tool, so that a person sees how it was understood. */
export function describeRule(rule: Rule): string {
  const { kinds, actions, label, position, setting, value } = rule
  const applied = tryRule(rule)
  const what =
    (applied.ok && setting !== 'optional' && describeSettings(applied.settings)) || `${setting}: ${value}`
  const which = [
    position !== 'any' && `the ${position} step`,
    kinds.length > 0 && `${list(kinds)} controls`,
    actions.length > 0 && `steps that ${list(actions)}`,
    label && `"${label}"`,
  ].filter(Boolean)
  const who = which.length > 0 ? which.join(', ') : 'every step'
  return `${who[0]!.toUpperCase()}${who.slice(1)}: ${what}`
}

export interface ReadLine {
  line: string
  isUsed: boolean
  says: string
}

/** Line by line, what the rules will do, or why they will not. */
export const explainRules = ({ settings, wording, unused }: HouseRules): ReadLine[] => [
  ...settings.map(rule => ({ line: rule.line, isUsed: true, says: describeRule(rule) })),
  ...wording.map(line => ({ line, isUsed: true, says: 'For the names and texts, when a plan is made' })),
  ...unused.map(({ line, why }) => ({ line, isUsed: false, says: why })),
]
