import type { ElementKind, SelectorProblem, SelectorProposal } from '../core/types.js'
import type { AppProfile } from '../profiles/types.js'
import { isRendered, safeQuery } from './tree.js'

const VOLATILE = [
  /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i,
  /(?=[0-9a-f]*\d)(?=[0-9a-f]*[a-f])[0-9a-f]{12,}/i,
  /\d{5,}/,
  /^\d+$/,
  /^[:«]r[0-9a-z]+[:»]$/i,
  /^(?:ember|ext-gen|ext-comp-|yui_|gwt-uid-|ui-id-|uid|auto_)\d*/i,
  /^(?:mat|cdk|radix|headlessui|select2|react-select|downshift|mui|chakra|aria|rc|tippy|popper)[-_:].*\d/i,
  /[-_:]\d{2,}$/,
]

const GENERATED_CLASS = [
  /^(?:css|sc|jss|emotion|makeStyles|tss)-/i,
  /^[a-z]{1,3}[A-Z0-9][A-Za-z0-9]{4,}$/,
  /[-_]{1,2}(?=[A-Za-z0-9]*\d)(?=[A-Za-z0-9]*[A-Za-z])[A-Za-z0-9]{5,}$/,
  /\d{4,}/,
]

const STATE_CLASS =
  /(?:^|[-_])(?:hover(?:ed)?|focus(?:ed|-visible|-within)?|active|pressed|animat(?:e|ed|ing)|transition(?:ing)?|loading|busy|ripple|selected|open(?:ed)?|expanded|collapsed|disabled|dragging|dirty|touched|pristine|invalid|valid)(?:$|[-_])/i

const STATE_ATTRIBUTE =
  /^(?:aria-(?:expanded|selected|hidden|pressed|checked|busy|disabled|activedescendant|describedby|controls|owns|labelledby)|tabindex|style|value|checked|class)$/i

const patterns = (list: string[]): RegExp[] => list.map(source => new RegExp(source, 'i'))

const isSteadyValue = (value: string, profile: AppProfile): boolean =>
  patterns(profile.steadyValues).some(pattern => pattern.test(value))

export const isVolatileValue = (value: string, profile: AppProfile): boolean =>
  !isSteadyValue(value, profile) &&
  [...VOLATILE, ...patterns(profile.volatileValues)].some(pattern => pattern.test(value))

/** Portals number their frames, often in letters and digits. A code like tccom100 has its digits at the end. */
const FRAME_NUMBER = /(?:^|[^a-z0-9])(?=[a-z0-9]*\d[a-z])[a-z0-9]{8,}(?:$|[^a-z0-9])/i

/** Whether the name of a frame, as a selector has it, can be another one after the page has loaded again. */
export const isPassingFrame = (selector: string): boolean =>
  [...selector.matchAll(/"((?:[^"\\]|\\.)*)"|[#.]([\w-]+)/g)]
    .map(([, quoted, bare]) => quoted ?? bare ?? '')
    .some(value => [...VOLATILE, FRAME_NUMBER].some(pattern => pattern.test(value)))

export const isPassingClass = (name: string, profile: AppProfile): boolean =>
  STATE_CLASS.test(name) || patterns(profile.stateClasses).some(p => p.test(name))

const isUsableClass = (name: string, profile: AppProfile): boolean =>
  !isPassingClass(name, profile) && !GENERATED_CLASS.some(pattern => pattern.test(name))

const quote = (value: string): string => value.replace(/[\\"]/g, '\\$&').replace(/\n/g, '\\a ')

/** A value as short as "100" is also a part of names such as "tccom100", so it only counts where it stands alone. */
const CHANCE_LENGTH = 4
const holdsSampleData = (value: string, samples: string[]): boolean => {
  const text = value.toLowerCase()
  return samples.some(sample => {
    if (sample.length <= 2) return false
    const wanted = sample.toLowerCase()
    if (sample.length > CHANCE_LENGTH) return text.includes(wanted)
    return ` ${text} `.split(wanted).some((before, index, parts) => {
      const after = parts[index + 1]
      return after !== undefined && !/[\p{L}\p{N}]$/u.test(before) && !/^[\p{L}\p{N}]/u.test(after)
    })
  })
}

interface Context {
  profile: AppProfile
  samples: string[]
}

/** `[id="x"]`, or the steady part of a value that also holds a changing one. */
function attributeSelectors(element: Element, { profile, samples }: Context): string[] {
  const found: string[] = []
  for (const attribute of profile.attributePriority) {
    const value = element.getAttribute(attribute)
    if (!value || value.length > 120 || holdsSampleData(value, samples)) continue
    if (!isVolatileValue(value, profile)) {
      found.push(`[${attribute}="${quote(value)}"]`)
      continue
    }
    const steady = value
      .split(/[-_:.]?(?:[0-9a-f]{8}-[0-9a-f-]{27}|\d+)[-_:.]?/i)
      .filter(part => /[a-z]{4}/i.test(part) && !isVolatileValue(part, profile))
      .sort((a, b) => b.length - a.length)[0]
    if (steady)
      found.push(
        `[${attribute}${value.startsWith(steady) ? '^' : value.endsWith(steady) ? '$' : '*'}="${quote(steady)}"]`,
      )
  }
  return found
}

function classSelector(element: Element, profile: AppProfile): string | null {
  const names = [...element.classList].filter(name => isUsableClass(name, profile)).slice(0, 3)
  return names.length > 0 ? names.map(name => `.${CSS.escape(name)}`).join('') : null
}

function fromRules(
  element: Element,
  kind: ElementKind,
  profile: AppProfile,
  isPlace = false,
): SelectorProposal[] {
  const found: SelectorProposal[] = []
  for (const rule of profile.selectorRules) {
    if ((rule.isPlace ?? false) !== isPlace) continue
    if (rule.kinds && !rule.kinds.includes(kind)) continue
    if (!element.matches(rule.match)) continue
    const match = new RegExp(rule.pattern, 'i').exec(element.getAttribute(rule.attribute) ?? '')
    if (!match) continue
    const selector = rule.template
      .replaceAll('$tag', element.localName)
      .replace(/\$(\d)/g, (_, group: string) => quote(match[Number(group)] ?? ''))
    found.push({ selector, reason: rule.reason, positional: false })
  }
  return found
}

type Fit = 'only' | 'only-visible' | null

/** Whether Apty's lookup, which takes the first match on screen, lands on this element. */
function fit(element: Element, selector: string): Fit {
  const matches = safeQuery(element.getRootNode() as Document | ShadowRoot, selector)
  if (!matches.includes(element)) return null
  if (matches.length === 1) return 'only'
  const shown = matches.filter(isRendered)
  return shown.length === 1 && shown[0] === element ? 'only-visible' : null
}

function positionalPath(element: Element, context: Context): string {
  const parts: string[] = []
  let current: Element | null = element
  while (current && parts.length < 12) {
    const anchor =
      current === element
        ? undefined
        : [
            ...attributeSelectors(current, context),
            ...fromRules(current, 'row', context.profile, true).map(({ selector }) => selector),
          ].find(s => fit(current!, s) === 'only')
    if (anchor) return `${anchor} > ${parts.join(' > ')}`
    const parent: Element | null = current.parentElement
    const twins = parent ? [...parent.children].filter(child => child.localName === current!.localName) : []
    parts.unshift(
      twins.length > 1
        ? `${current.localName}:nth-of-type(${twins.indexOf(current) + 1})`
        : current.localName,
    )
    current = parent
  }
  return parts.join(' > ')
}

/** Selectors for an element inside its own document or shadow root, steadiest first. */
export function propose(
  element: Element,
  kind: ElementKind,
  context: Context,
  limit = 6,
): SelectorProposal[] {
  const { profile } = context
  const only: SelectorProposal[] = []
  const onlyVisible: SelectorProposal[] = []
  const seen = new Set<string>()
  const offer = (proposal: SelectorProposal): void => {
    if (seen.has(proposal.selector)) return
    seen.add(proposal.selector)
    const result = fit(element, proposal.selector)
    if (result === 'only') only.push(proposal)
    if (result === 'only-visible') onlyVisible.push(proposal)
  }

  const rules = fromRules(element, kind, profile)
  rules.forEach(offer)
  const ruled = [...only, ...onlyVisible]
  only.length = 0
  onlyVisible.length = 0

  const own = attributeSelectors(element, context)
  const tag = element.localName
  const classes = classSelector(element, profile)
  for (const selector of own) {
    offer({ selector, reason: 'a steady attribute', positional: false })
    offer({ selector: `${tag}${selector}`, reason: 'a steady attribute', positional: false })
  }
  own
    .slice(0, 3)
    .forEach((first, index) =>
      own
        .slice(index + 1, 4)
        .forEach(second =>
          offer({ selector: `${tag}${first}${second}`, reason: 'two steady attributes', positional: false }),
        ),
    )

  const locals = [...rules.map(rule => rule.selector), ...own.map(selector => `${tag}${selector}`)]
  if (classes) locals.push(`${tag}${classes}`)
  locals.push(tag)
  let levels = 0
  for (let outer = element.parentElement; outer && levels < 10; outer = outer.parentElement, levels++) {
    for (const anchor of attributeSelectors(outer, context).slice(0, 2)) {
      for (const local of locals) {
        offer({
          selector: `${anchor} ${local}`,
          reason: 'inside a steadily named part of the page',
          positional: false,
        })
      }
    }
    if (only.length >= limit) break
  }
  if (classes) offer({ selector: `${tag}${classes}`, reason: 'its style names', positional: false })

  const proposals = [...ruled, ...only, ...onlyVisible]
  if (proposals.length === 0) {
    fromRules(element, kind, profile, true).forEach(rule => offer({ ...rule, positional: true }))
    offer({
      selector: positionalPath(element, context),
      reason: 'its position in the layout',
      positional: true,
    })
    proposals.push(...only, ...onlyVisible)
  }
  return proposals.slice(0, limit)
}

/** What in a stored selector is likely to be different next time. */
export function selectorProblems(
  selector: string,
  profile: AppProfile,
  samples: string[],
): SelectorProblem[] {
  const problems: SelectorProblem[] = []
  const bare = selector.replace(/:not\([^)]*\)/g, '')
  for (const match of bare.matchAll(
    /\[\s*([\w:-]+)\s*(?:[*^$~|]?=\s*(?:"((?:[^"\\]|\\.)*)"|'((?:[^'\\]|\\.)*)'|([^\]\s]+)))?\s*\]/g,
  )) {
    const [part, name = ''] = match
    const value = (match[2] ?? match[3] ?? match[4] ?? '').replace(/\\(.)/g, '$1')
    if (STATE_ATTRIBUTE.test(name)) problems.push({ part, problem: 'describes a passing state' })
    else if (patterns(profile.placeValues).some(pattern => pattern.test(value)))
      problems.push({ part, problem: 'depends on the position in the list' })
    // The code of a field can hold a common word that was typed somewhere, too.
    else if (isSteadyValue(value, profile)) continue
    else if (holdsSampleData(value, samples)) problems.push({ part, problem: 'contains the sample data' })
    else if (isVolatileValue(value, profile)) problems.push({ part, problem: 'changes between visits' })
  }
  const isStateMeant = patterns(profile.statesMeant).some(pattern => pattern.test(selector))
  const withoutAttributes = bare.replace(/\[[^\]]*\]/g, '')
  for (const [part, id = ''] of withoutAttributes.matchAll(/#((?:[\w-]|\\.|[^\x00-\x7F])+)/g)) {
    const value = id.replace(/\\(.)/g, '$1')
    if (holdsSampleData(value, samples)) problems.push({ part, problem: 'contains the sample data' })
    else if (isVolatileValue(value, profile)) problems.push({ part, problem: 'changes between visits' })
  }
  for (const [part, name = ''] of withoutAttributes.matchAll(/\.((?:[\w-]|\\.|[^\x00-\x7F])+)/g)) {
    const value = name.replace(/\\(.)/g, '$1')
    if (isPassingClass(value, profile)) {
      if (!isStateMeant) problems.push({ part, problem: 'describes a passing state' })
    } else if (GENERATED_CLASS.some(pattern => pattern.test(value))) {
      problems.push({ part, problem: 'is generated and changes with each release' })
    }
  }
  for (const [part] of bare.matchAll(/:nth-[\w-]+\([^)]*\)|:(?:first|last)-(?:child|of-type)|:eq\(\d+\)/g)) {
    problems.push({ part, problem: 'depends on the position in the layout' })
  }
  return problems
}
