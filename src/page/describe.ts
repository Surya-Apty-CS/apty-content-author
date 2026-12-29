import { legible, normalise, squash } from '../core/text.js'
import { BORROWED, consequenceOf, isFinalWord } from '../policy/consequence.js'
import {
  CHOSEN_VALUE,
  IN_A_RECORD,
  MAYBE_RECORD,
  WITHHELD,
  type Consequence,
  type ElementInfo,
  type ElementKind,
} from '../core/types.js'
import type { AppProfile } from '../profiles/types.js'
import { BUTTON_INPUTS, isField, labelsOf, showsValue, shownIn, valueOf, VALUES } from './fields.js'
import { remembering } from './memo.js'
import { isDoubtfulRow, isInList, isRowLike, mayBeInRecord, rowOf, saysRecord } from './records.js'
import { isPassingClass } from './selectors.js'
import {
  shadowOf,
  ancestors,
  closest,
  isClosedHost,
  isRendered,
  isSeen,
  parentOf,
  safeQuery,
  textsIn,
  visibleText,
  type Root,
} from './tree.js'

const ROLE_KINDS: Record<string, ElementKind> = {
  button: 'button',
  link: 'link',
  menuitem: 'menu-item',
  menuitemcheckbox: 'menu-item',
  menuitemradio: 'menu-item',
  treeitem: 'menu-item',
  tab: 'tab',
  textbox: 'text',
  searchbox: 'text',
  spinbutton: 'text',
  combobox: 'combobox',
  listbox: 'combobox',
  checkbox: 'checkbox',
  switch: 'checkbox',
  radio: 'radio',
  option: 'option',
  row: 'row',
  gridcell: 'cell',
}

const DATE_INPUTS = new Set(['date', 'datetime-local', 'month', 'time', 'week'])
const DATE_HINT =
  '.datepicker, .hasDatepicker, ids-date-picker, [aria-haspopup="dialog"][data-date], .date-picker'
const LOOKUP_HINT =
  '.lookup, .lookup-wrapper, ids-lookup, [aria-haspopup="grid"], lightning-lookup, .LookupField'

const INTERACTIVE =
  'a[href], button, input:not([type="hidden"]), select, textarea, summary, [contenteditable=""], [contenteditable="true"], ' +
  Object.keys(ROLE_KINDS)
    .filter(role => !['listbox', 'row', 'gridcell'].includes(role))
    .map(role => `[role="${role}"]`)
    .join(', ') +
  ', [onclick], [tabindex="0"][aria-label], label[for] > img'

export function kindOf(element: Element, profile: AppProfile): ElementKind {
  for (const rule of profile.kindRules) if (element.matches(rule.match)) return rule.kind
  const role = element.getAttribute('role')?.trim().split(/\s+/)[0] ?? ''
  if (element instanceof HTMLSelectElement) return 'select'
  if (element instanceof HTMLInputElement) {
    const type = element.type.toLowerCase()
    if (BUTTON_INPUTS.has(type)) return 'button'
    if (type === 'checkbox') return 'checkbox'
    if (type === 'radio') return 'radio'
    if (DATE_INPUTS.has(type) || closest(element, DATE_HINT)) return 'date'
    if (role === 'combobox' || element.getAttribute('aria-haspopup') === 'listbox') return 'combobox'
    return closest(element, LOOKUP_HINT) ? 'lookup' : 'text'
  }
  const byRole = ROLE_KINDS[role]
  if (byRole) return byRole
  if (
    element instanceof HTMLTextAreaElement ||
    element.matches('[contenteditable=""], [contenteditable="true"]')
  ) {
    return 'text'
  }
  if (element.matches('a[href]')) return 'link'
  if (element.matches('button, summary, [onclick], [tabindex="0"]')) return 'button'
  return 'other'
}

/** Worth offering as a target. Containers and plain text are left out. */
export function isCandidate(element: Element, profile: AppProfile): boolean {
  if (element.matches(INTERACTIVE)) return true
  if (profile.kindRules.some(rule => element.matches(rule.match))) return true
  if (isRowLike(element, profile) && rowOf(element, profile) === element) return true
  if (!(element instanceof HTMLElement) || element.childElementCount > 3) return false
  const ownText = [...element.childNodes].some(node => node instanceof Text && node.data.trim().length > 0)
  if (!ownText && !element.matches('img, svg, i, [class*="icon" i]')) return false
  if (getComputedStyle(element).cursor !== 'pointer') return false
  for (const outer of ancestors(element)) {
    if (outer.matches(INTERACTIVE)) return false
    if (outer === document.body) break
  }
  const parent = parentOf(element)
  return !parent || getComputedStyle(parent).cursor !== 'pointer' || rowOf(element, profile) !== null
}

const headingsOf = remembering(table => safeQuery(table, 'thead tr:last-child > *, [role="columnheader"]'))

/** How far above a filter its heading can stand, in pixels. */
const HEADING_GAP = 80
/** How much wider than its filter the heading of a column can be. */
const WIDER_THAN_FILTER = 2
/** What names a part of the page, and no column. It can be the record that is open there. */
const PART_TITLES = 'h1, h2, h3, h4, h5, h6, [role="heading"], header, caption, legend'

/**
 * The heading of a list's filter where the list is built of plain boxes: the words nearest above it, in the same
 * column. Records stand below a filter, and never count, nor does what stands around the list. It `isCertain` where a
 * row or another filter shows that this is the list, and the words are no wider than a column. Anything else could be a
 * record.
 */
function headingAbove(filter: Element, profile: AppProfile): { text: string; isCertain: boolean } {
  const none = { text: '', isCertain: false }
  const box = filter.getBoundingClientRect()
  const middle = box.x + box.width / 2
  const leftOut = [MAYBE_VALUES, PART_TITLES, ...profile.headings].join(', ')
  const isLeftOut = (node: Node): boolean =>
    node instanceof Element && (node.matches(leftOut) || isRowLike(node, profile) || !isSeen(node))
  // Another field to fill in belongs to the form around the list, which an empty list does not tell from its own.
  const isOfForm = (field: Element): boolean =>
    kindOf(field, profile) !== 'filter' && !profile.recordRows.some(row => closest(field, row))
  for (
    let outer = filter.parentElement, level = 0;
    outer && level < 8;
    outer = outer.parentElement, level++
  ) {
    const fields = safeQuery(outer, TO_FILL_IN)
    if (fields.some(isOfForm)) return none
    const hasRows = safeQuery(outer, profile.recordRows.join(', ')).length > 0
    const words = document.createTreeWalker(outer, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT, node =>
      isLeftOut(node) ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT,
    )
    let nearest = { gap: HEADING_GAP, text: '', isColumn: false }
    for (let node = words.nextNode(); node; node = words.nextNode()) {
      const holder = node instanceof Text && squash(node.data) ? node.parentElement : null
      if (!holder) continue
      const { left, right, bottom, height } = holder.getBoundingClientRect()
      const gap = box.top - bottom
      if (height > 0 && left <= middle && right >= middle && gap >= -2 && gap < nearest.gap)
        nearest = {
          gap,
          text: visibleText(holder, { limit: 80 }),
          isColumn: right - left <= box.width * WIDER_THAN_FILTER,
        }
    }
    const hasFilters = fields.some(field => field !== filter && kindOf(field, profile) === 'filter')
    if (nearest.text) return { text: nearest.text, isCertain: nearest.isColumn && (hasRows || hasFilters) }
    if (hasRows) return none
  }
  return none
}

/** The heading above a cell. `withValues` reads the button of a filter in it, too, which can show what was chosen. */
function columnOf(element: Element, withValues = false): string {
  const cell = closest(element, 'td, [role="gridcell"], [role="cell"]')
  const table = cell && closest(cell, 'table, [role="grid"], [role="treegrid"], [role="table"]')
  if (!cell || !table) return ''
  const label = cell.getAttribute('data-label') ?? ''
  if (label) return squash(label)
  const index =
    Number(cell.getAttribute('aria-colindex')) || [...(cell.parentElement?.children ?? [])].indexOf(cell) + 1
  const headers = headingsOf(table)
  const header =
    headers.find(item => Number(item.getAttribute('aria-colindex')) === index) ?? headers[index - 1]
  return header ? (withValues ? visibleText(header, { limit: 80 }) : nameIn(header, 80)) : ''
}

const LIST_OPENER = '[aria-haspopup="listbox"]'
/** A button that opens a list shows a value or says what it is for. Nothing else is named by it, to be safe. */
const MAYBE_VALUES = `${VALUES}, ${LIST_OPENER}`

// The title of an LN window can hold the record that is open in it.
const TITLE = 'h1, [role="heading"][aria-level="1"], .WindowTitle'
/** What cannot be the label of a field that stands beside it. */
const noLabel = (profile: AppProfile): string => [MAYBE_VALUES, TITLE, ...profile.headings].join(', ')

const namedBy = (element: Element, attribute: string): Element[] => {
  const root = element.getRootNode() as Root
  return (element.getAttribute(attribute) ?? '')
    .split(/\s+/)
    .filter(Boolean)
    .map(id => root.getElementById(id) ?? document.getElementById(id))
    .filter(found => found !== null)
}

/** What names something, without what is chosen or typed in a list or field that stands in it. */
const nameIn = (element: Element, limit: number): string =>
  visibleText(element, { limit, skip: inner => inner.matches(MAYBE_VALUES) })

const byIds = (element: Element, attribute: string): string =>
  namedBy(element, attribute)
    .map(found => found.getAttribute('aria-label') || (found.matches(MAYBE_VALUES) ? '' : nameIn(found, 120)))
    .filter(Boolean)
    .join(' ')

/** The words right after a tick box or a radio button, as long as they belong to no other one. */
function textAfter(element: Element): string {
  let current: Element | null = element
  for (let level = 0; current && level < 3 && fieldsIn(current) < 2; level++) {
    for (let node = current.nextSibling; node; node = node.nextSibling) {
      if (node instanceof Element && (node.matches(MAYBE_VALUES) || node.querySelector(MAYBE_VALUES)))
        return ''
      const text =
        node instanceof Text
          ? squash(node.data)
          : node instanceof Element && isRendered(node)
            ? visibleText(node, { limit: 80 })
            : ''
      if (text) return text
    }
    current = parentOf(current)
  }
  return ''
}

/** The cell with words before the one a field is alone in, through the tables that are there for the layout. */
function cellBefore(element: Element, profile: AppProfile): Element | null {
  const excluded = noLabel(profile)
  let cell = closest(element, 'td')
  for (let level = 0; cell && level < 4 && fieldsIn(cell) < 2; level++) {
    const before = cell.previousElementSibling
    if (before?.matches(excluded) || before?.querySelector(excluded)) return null
    if (before && visibleText(before, { limit: 80 })) return before
    const outer = parentOf(cell)
    cell = outer && closest(outer, 'td')
  }
  return null
}

function nearbyText(element: Element, profile: AppProfile): string {
  if (element.matches(TICKS)) {
    const text = textAfter(element)
    if (text) return text
  }
  const inCell = cellBefore(element, profile)
  if (inCell) return visibleText(inCell, { limit: 80 })
  const excluded = noLabel(profile)
  let current: Element | null = element
  for (let level = 0; current && level < 4; level++) {
    for (let sibling = current.previousElementSibling; sibling; sibling = sibling.previousElementSibling) {
      if (sibling.querySelector(excluded) || sibling.matches(excluded)) return ''
      const text = isRendered(sibling) ? visibleText(sibling, { limit: 80 }) : ''
      if (text) return text
    }
    current = parentOf(current)
  }
  return ''
}

const TICKS = 'input[type="checkbox"], input[type="radio"]'
const TO_FILL_IN = 'input:not([type="hidden"], [type="checkbox"], [type="radio"]), select, textarea'

/**
 * Whether a field can stand in a list, though no headings are marked: in a grid, or below a row that can be the
 * headings. What stands before the field is then the record.
 */
function canBeInList(field: Element): boolean {
  if (closest(field, '[role="row"], [role="table"], [role="grid"], [role="treegrid"]')) return true
  const row = closest(field, 'tr') as HTMLTableRowElement | null
  const table = row?.closest('table')
  if (!row || !table) return false
  const above = Array.from({ length: Math.min(3, row.rowIndex) }, (_, at) => [...table.rows[at]!.cells])
  return above.some(cells => {
    const isNamed = (cell: Element): boolean =>
      visibleText(cell, { limit: 80, skip: inner => inner.matches(VALUES) }) !== ''
    // In a form, a field has its words in the cell before it. The filter of a column has them in its own.
    return (
      cells.filter(isNamed).length > 1 &&
      !cells.some(cell => !isNamed(cell) && cell.querySelector(TO_FILL_IN))
    )
  })
}

interface Named {
  label: string
  source: string
  /** Whether a better source holds only characters that nobody sees. */
  isAfterHidden: boolean
}

const HOST_LABELS = ['aria-label', 'label', 'data-label', 'field-label', 'title', 'alt']

export function labelOf(element: Element, profile: AppProfile): Named {
  let holdsValue = element.matches(LIST_OPENER)
  const isFilter = kindOf(element, profile) === 'filter'
  const above = () => headingAbove(element, profile)
  const answers: Array<[string, () => string]> = [
    ['aria-labelledby', () => byIds(element, 'aria-labelledby')],
    ['aria-label', () => element.getAttribute('aria-label') ?? ''],
    [
      'label',
      () =>
        labelsOf(element)
          .map(label => nameIn(label, 120))
          .join(' '),
    ],
    [
      'button value',
      () => (element instanceof HTMLInputElement && BUTTON_INPUTS.has(element.type) ? element.value : ''),
    ],
    [
      'text',
      () =>
        showsValue(element)
          ? ''
          : visibleText(element, {
              limit: 120,
              skip: inner => {
                if (profile.menu !== null && inner.matches(profile.menu.item + ', [role="group"]'))
                  return true
                holdsValue ||= inner.matches(MAYBE_VALUES) && isSeen(inner)
                return false
              },
            }),
    ],
    [
      'component',
      () => {
        let root = element.getRootNode()
        for (let depth = 0; root instanceof ShadowRoot && depth < 4; depth++) {
          const { host } = root
          for (const attribute of HOST_LABELS) {
            const value = host.getAttribute(attribute)
            if (value) return value
          }
          root = host.getRootNode()
        }
        return ''
      },
    ],
    ['title', () => element.getAttribute('title') ?? ''],
    [
      'picture text',
      () => element.getAttribute('alt') ?? element.querySelector('img[alt]')?.getAttribute('alt') ?? '',
    ],
    ['placeholder', () => element.getAttribute('placeholder') ?? ''],
    ['column', () => columnOf(element) || (isFilter && above().isCertain ? above().text : '')],
    [CHOSEN_VALUE, () => (showsValue(element) ? columnOf(element, true) : '')],
    [
      'nearby text',
      () => {
        const text = showsValue(element) && !rowOf(element, profile) ? nearbyText(element, profile) : ''
        if (text.endsWith(':')) return text
        // A list of names to tick looks just like a form of options.
        if (element.matches(TICKS) && textAfter(element)) return ''
        // Whatever stands around a list without headings says nothing certain about its filter.
        if (isFilter) return ''
        // Words from around the table a field stands in can be a record with a small form of its own.
        const cell = cellBefore(element, profile)
        const isAround = cell !== null && cell.nextElementSibling !== closest(element, 'td')
        return isAround || canBeInList(element) ? '' : text
      },
    ],
    [
      MAYBE_RECORD,
      () => (isFilter && above().text) || (showsValue(element) ? nearbyText(element, profile) : ''),
    ],
  ]
  let isAfterHidden = false
  for (const [source, read] of answers) {
    const label = squash(read()).replace(/[\s*:]+$/, '')
    if (legible(label).trim())
      return { label, source: source === 'text' && holdsValue ? CHOSEN_VALUE : source, isAfterHidden }
    isAfterHidden ||= label !== ''
  }
  return { label: '', source: 'none', isAfterHidden }
}

/** Whether a name repeats what stands in the control, as the tooltip of many dropdowns does. */
const saysOwnValue = (element: Element, label: string): boolean =>
  element.matches(MAYBE_VALUES) &&
  [
    ...[element, ...element.querySelectorAll('input')].map(shownIn),
    // Piece by piece, too, because an arrow, a button "Clear" or a second value can stand beside it.
    ...[...textsIn(element)].map(({ data }) => data),
  ]
    .map(normalise)
    .some(value => value.length > 1 && ` ${normalise(label)} `.includes(` ${value} `))

/** Whether the name of a field, or of a button of its own, can give away what stands in it or in its record. */
const givesAway = (element: Element, { label, isAfterHidden }: Named, profile: AppProfile): boolean =>
  isAfterHidden || saysOwnValue(element, label) || saysRecord(element, label, profile)

const LOOKUP = /zoom|look-?up|search|browse|find|magnif/i
const NAMES = ['id', 'class', 'title', 'aria-label', 'name', 'src', 'href', 'data-icon']
/** Whether a part of the page calls itself a lookup. A button's picture often is the only one to say so. */
const saysLookup = (part: Element): boolean =>
  !isField(part) && NAMES.some(name => LOOKUP.test(part.getAttribute(name) ?? ''))

const holdsLookup = remembering(holder => [...holder.querySelectorAll('*')].some(saysLookup))
const hasLookup = (element: Element): boolean => saysLookup(element) || holdsLookup(element)

/**
 * The label of the field a lookup button belongs to. A button with a name of its own, such as "Save", belongs
 * to no field, and one without any only where the field has no lookup button that says what it is.
 */
function besideOf(
  element: Element,
  { kind, label }: { kind: ElementKind; label: string },
  profile: AppProfile,
): Pick<ElementInfo, 'beside' | 'besideIsWithheld'> {
  const none = { beside: '', besideIsWithheld: false }
  if (!['button', 'link', 'other'].includes(kind) || isField(element)) return none
  const says = hasLookup(element)
  if (label && !says) return none
  let holder = element.parentElement
  for (let level = 0; holder && level < 3; level++, holder = holder.parentElement) {
    // The field of another row is not its own.
    if (holdsSeveralFields(holder) || holder.matches('tbody, table')) return none
    if (fieldsIn(holder) === 0) continue
    const field = holder.querySelector('input:not([type="hidden"]), select, textarea')
    if (!field) continue
    const isMeant = says || !holdsLookup(holder)
    const name = labelOf(field, profile)
    return isMeant && name.source !== CHOSEN_VALUE
      ? {
          beside: name.label,
          besideIsWithheld: name.source === MAYBE_RECORD || givesAway(field, name, profile),
        }
      : none
  }
  return none
}

const SECTION =
  'fieldset, [role="group"], [role="region"], [role="dialog"], [role="alertdialog"], [role="tabpanel"], [role="toolbar"], [role="navigation"], nav, section, form, article, aside, dialog, table, [role="grid"], .panel, .card, .group-box, .GroupBox, .WindowBase'

interface SectionName {
  outer: Element
  text: string
  /** Whether it is the title of the page. */
  isTitle: boolean
}

/** The named groups around an element, for telling equal labels apart. */
function sectionsOf(element: Element): SectionName[] {
  const names: SectionName[] = []
  for (const outer of ancestors(element)) {
    if (!outer.matches(SECTION)) continue
    const name = nameOfSection(outer)
    if (name.text && !names.some(({ text }) => text === name.text)) names.push(name)
    if (names.length === 2) break
  }
  return names
}

const inWords = (names: readonly SectionName[]): string => names.map(({ text }) => text).join(' in ')

/** A record can be the title of a page, and name the group of buttons in its row. */
const mayBeTold = ({ outer, text, isTitle }: SectionName, profile: AppProfile): boolean =>
  !isTitle && !isInList(outer, profile) && !saysRecord(outer, text, profile)

const nameOfSection = remembering((outer): SectionName => {
  const legend = outer.querySelector(':scope > legend, :scope > caption')
  const heading =
    outer.querySelector(':scope > h1, :scope > h2, :scope > h3, :scope > h4, :scope > h5, :scope > header') ??
    outer.querySelector(
      ':scope > * > h1, :scope > * > h2, :scope > * > h3, :scope > * > h4, :scope > .title, :scope > .WindowTitle',
    )
  const isTitle = (named: Element) => named.matches(TITLE) || named.querySelector(TITLE) !== null
  const byOthers = squash(byIds(outer, 'aria-labelledby'))
  if (byOthers) return { outer, text: byOthers, isTitle: namedBy(outer, 'aria-labelledby').some(isTitle) }
  const own = outer.getAttribute('aria-label') || (legend ? nameIn(legend, 80) : '')
  if (squash(own)) return { outer, text: squash(own), isTitle: false }
  return heading
    ? { outer, text: squash(nameIn(heading, 80)), isTitle: isTitle(heading) }
    : { outer, text: '', isTitle: false }
})

/** Labels of the folders above a menu item, outermost first. */
export function menuPathOf(element: Element, profile: AppProfile): string[] {
  const item = profile.menu?.item ?? '[role="treeitem"], [role="menuitem"]'
  if (!element.matches(item)) return []
  const path: string[] = []
  const add = (parent: Element): void => {
    const { label } = labelOf(parent, profile)
    if (label) path.unshift(label)
  }

  const level = Number(element.getAttribute('aria-level'))
  if (level > 1) {
    const tree = closest(element, '[role="tree"]') ?? element.parentElement
    const items = tree ? safeQuery(tree, item) : []
    let wanted = level - 1
    for (let index = items.indexOf(element) - 1; index >= 0 && wanted > 0; index--) {
      const candidate = items[index]!
      if (Number(candidate.getAttribute('aria-level')) === wanted) {
        add(candidate)
        wanted--
      }
    }
    return path
  }

  for (const outer of ancestors(element)) {
    if (outer.matches(item)) {
      add(outer)
      continue
    }
    const before = outer.previousElementSibling
    if (before?.matches(item) && before.parentElement === outer.parentElement) add(before)
  }
  return path
}

export function codeOf(element: Element, profile: AppProfile): string | null {
  for (const rule of profile.codes) {
    if (!element.matches(rule.match)) continue
    const found = new RegExp(rule.pattern, 'i').exec(element.getAttribute(rule.attribute) ?? '')
    if (found?.[1]) return found[1]
  }
  return null
}

const flag = (element: Element, attribute: string): boolean | null => {
  const value = element.getAttribute(attribute)
  return value === null ? null : value === 'true'
}

export function expandedState(element: Element, profile: AppProfile): boolean | null {
  const aria = flag(element, 'aria-expanded')
  if (aria !== null) return aria
  if (element instanceof HTMLDetailsElement || element.localName === 'summary') {
    return (closest(element, 'details') as HTMLDetailsElement | null)?.open ?? null
  }
  const menu = profile.menu
  if (!menu || !element.matches(menu.item)) return null
  const has = (selector: string | null) =>
    selector !== null && (element.matches(selector) || element.querySelector(selector) !== null)
  if (has(menu.openWhen)) return true
  return has(menu.closedWhen) ? false : null
}

function selectedState(element: Element): boolean | null {
  if (element instanceof HTMLInputElement && ['checkbox', 'radio'].includes(element.type))
    return element.checked
  return flag(element, 'aria-checked') ?? flag(element, 'aria-selected') ?? flag(element, 'aria-pressed')
}

export function hasValue(element: Element): boolean {
  if (element instanceof HTMLInputElement) {
    return !['checkbox', 'radio'].includes(element.type) && element.value.trim() !== ''
  }
  if (element instanceof HTMLTextAreaElement || element instanceof HTMLSelectElement)
    return element.value.trim() !== ''
  return (
    element.matches('[contenteditable=""], [contenteditable="true"]') &&
    (element.textContent ?? '').trim() !== ''
  )
}

const isEnabled = (element: Element, { disabledWhen }: AppProfile): boolean =>
  !element.matches(':disabled') &&
  closest(element, ['[aria-disabled="true"], [inert], fieldset:disabled', ...disabledWhen].join(', ')) ===
    null

/** Stops at the second one: a large form is asked this for each of its fields, and a long table for each of its buttons. */
const fieldsIn = remembering(holder => {
  const walker = document.createTreeWalker(holder, NodeFilter.SHOW_ELEMENT)
  let fields = 0
  for (let node = walker.nextNode(); node && fields < 2; node = walker.nextNode())
    if ((node as Element).matches('input, select, textarea')) fields++
  return fields
})
const holdsSeveralFields = (holder: Element): boolean => fieldsIn(holder) > 1

function isRequired(element: Element, profile: AppProfile): boolean {
  if (element.matches(':required, [aria-required="true"]')) return true
  if (!isField(element)) return false
  let holder: Element | null = element.parentElement
  for (let level = 0; holder && level < 3; level++, holder = holder.parentElement) {
    if (holdsSeveralFields(holder)) return false
    const field = holder
    if (profile.requiredMarkers.some(selector => field.matches(selector) || field.querySelector(selector)))
      return true
  }
  return false
}

/** Whether an entry belongs to the navigation. A pop-up menu is not part of it, wherever it opens. */
function isInNavigation(element: Element, profile: AppProfile): boolean {
  if (element.matches('[role="treeitem"]') || (profile.menu && element.matches(profile.menu.item)))
    return true
  const holder = closest(element, '[role="menu"], [role="tree"], [role="navigation"], nav')
  return holder !== null && !holder.matches('[role="menu"]')
}

const ICON = 'img, svg, i, [class*="icon" i]'

export function consequence(element: Element, profile: AppProfile): Consequence {
  let kind = kindOf(element, profile)
  const code = codeOf(element, profile)
  const { label, source, isAfterHidden } = labelOf(element, profile)
  const row = rowOf(element, profile)
  const isCell = row !== null && (kind === 'cell' || (kind === 'other' && element.localName === 'td'))
  // A cell that shows an icon can be the button that deletes its record.
  const text = isCell ? (element.textContent ?? '') : ''
  const isIcon =
    isCell && !normalise(text) && (/[^\s\p{P}]/u.test(text) || element.querySelector(ICON) !== null)
  if (row) {
    if ((element === row || isCell) && !isDoubtfulRow(row, profile)) {
      // Record text such as "Pay Systems Ltd" is not an act. A cell that says only "Delete" may be.
      const byCode = { kind, label: '', labelSource: '', code, inNavigation: false, expanded: null }
      if (consequenceOf(byCode, profile) === 'final') return 'final'
      if (element === row) return 'none'
      return (source !== 'column' && isFinalWord(label)) || isIcon ? 'unclear' : 'none'
    }
    // Clickable text or an icon in a record: judged like a link, whose words can also be a name.
    if (kind === 'other' || element === row || isCell) kind = 'link'
  }
  // A bare picture or sign is no less a button without a name. Only one that says that it looks something up is harmless.
  if (kind === 'other' && !normalise(label) && !hasLookup(element)) return 'unclear'
  const found = consequenceOf(
    {
      kind,
      label,
      labelSource: source,
      code,
      inNavigation: isInNavigation(element, profile),
      expanded: expandedState(element, profile),
    },
    profile,
  )
  return found === 'none' && (isIcon || isAfterHidden) ? 'unclear' : found
}

const ROW_KEYS = ['data-id', 'data-key', 'data-row-key', 'data-row-id', 'data-recordid']

const isControl = (node: Element, row: Element, profile: AppProfile): boolean =>
  node !== row &&
  node.localName !== 'td' &&
  kindOf(node, profile) !== 'cell' &&
  !isField(node) &&
  isCandidate(node, profile)

/** All a row says, with what is typed in it. */
function textsOf(row: Element): string {
  const texts = ROW_KEYS.map(name => row.getAttribute(name) ?? '')
  const add = (node: Node): void => {
    const text = textOf(node)
    if (text) texts.push(text)
    if (node instanceof Element) shadowOf(node)?.childNodes.forEach(add)
    node.childNodes.forEach(add)
  }
  add(row)
  return texts.join('\n')
}

const textOf = (node: Node): string => (node instanceof Text ? node.data.trim() : valueOf(node))

/** What tells one record from another. `ofRecord` leaves out its controls, which every record has. */
function contentOf(row: Element, element: Element, profile: AppProfile): { all: string; ofRecord: string } {
  const keys = ROW_KEYS.map(name => row.getAttribute(name) ?? '')
  const all = [...keys]
  const ofRecord = [...keys]
  const add = (node: Node, inControl: boolean): void => {
    const within =
      inControl || (node instanceof Element && (node === element || isControl(node, row, profile)))
    const text = textOf(node)
    if (text) {
      all.push(text)
      if (!within) ofRecord.push(text)
    }
    if (node instanceof Element) shadowOf(node)?.childNodes.forEach(child => add(child, within))
    node.childNodes.forEach(child => add(child, within))
  }
  add(row, false)
  return { all: all.join('\n'), ofRecord: ofRecord.join('') }
}

/** The element's own number is added when its row cannot be told from others, so that only this very element is meant. */
function rowIdentity(row: Element, element: Element, id: number, profile: AppProfile): string {
  const { all, ofRecord } = contentOf(row, element, profile)
  const twin = [...(row.parentElement?.children ?? [])].some(
    // Asked while a press is under way, so a long list must not hold up the application.
    other => other !== row && other.localName === row.localName && textsOf(other) === all,
  )
  return ofRecord === '' || twin ? `${all}\n${id}` : all
}

const PICTURE = ['src', 'href', 'xlink:href', 'data-icon', 'd']
const DRAWN = 'path, use, image, img, i, [class*="icon" i]'
/** What a control looks like that does not say what it is. A class that comes and goes says nothing. */
function pictureOf(element: Element, profile: AppProfile): string {
  const { label, source } = labelOf(element, profile)
  const isNamed = label !== '' && source !== 'column'
  if (isNamed || element.matches('td, tr') || !['button', 'link', 'other'].includes(kindOf(element, profile)))
    return ''
  // The wave that some buttons draw when they are pressed. Some call the box around their picture the same.
  const ripples = [...element.querySelectorAll('[class*="ripple" i]')].filter(
    part => !part.matches(DRAWN) && !part.querySelector(DRAWN),
  )
  return [element, ...element.querySelectorAll('*')]
    .filter(part => !ripples.some(ripple => ripple.contains(part)))
    .flatMap(part => [
      ...[...part.classList].filter(name => !isPassingClass(name, profile)),
      ...PICTURE.map(name => part.getAttribute(name) ?? ''),
    ])
    .join(' ')
}

function fingerprintOf(element: Element, id: number, profile: AppProfile): string {
  const row = rowOf(element, profile)
  const text = [
    labelOf(element, profile).label,
    pictureOf(element, profile),
    inWords(sectionsOf(element)),
    codeOf(element, profile) ?? '',
    row ? rowIdentity(row, element, id, profile) : '',
  ].join('\n')
  let hash = 0x811c9dc5
  for (let index = 0; index < text.length; index++)
    hash = Math.imul(hash ^ text.charCodeAt(index), 0x01000193)
  return (hash >>> 0).toString(16)
}

/** One element, with what is needed to know it again. Comparing rows is too slow to do for a whole screen. */
export const describeExactly = (element: Element, id: number, profile: AppProfile): ElementInfo => ({
  ...describe(element, id, profile),
  fingerprint: fingerprintOf(element, id, profile),
})

export function describe(element: Element, id: number, profile: AppProfile): ElementInfo {
  const rect = element.getBoundingClientRect()
  const kind = kindOf(element, profile)
  const row = rowOf(element, profile)
  const found = labelOf(element, profile)
  const isOwnControl =
    element !== row &&
    element.matches('button, [role="button"]') &&
    !['text', CHOSEN_VALUE].includes(found.source)
  const wouldHoldRecord = !isField(element) && !['checkbox', 'radio'].includes(kind) && !isOwnControl
  const isRecordData = row !== null && wouldHoldRecord
  const isBeside = found.source === 'nearby text'
  const isWithheld =
    !isRecordData &&
    (isBeside || !BORROWED.has(found.source)) &&
    !WITHHELD.has(found.source) &&
    ((wouldHoldRecord && !isBeside && mayBeInRecord(element)) || givesAway(element, found, profile))
  // Words from beside a control stay just that: they never say what it does.
  const withheldAs = isBeside ? MAYBE_RECORD : IN_A_RECORD
  const column = isRecordData ? columnOf(element) : ''
  const label = isRecordData ? (element === row ? 'a row of the list' : column) : found.label
  const sections = sectionsOf(element)
  let shadowDepth = 0
  let behindClosedShadow = false
  for (let root = element.getRootNode(); root instanceof ShadowRoot; root = root.host.getRootNode()) {
    shadowDepth++
    behindClosedShadow ||= isClosedHost(root.host)
  }
  return {
    id,
    tag: element.localName,
    type: element instanceof HTMLInputElement ? element.type : '',
    role: element.getAttribute('role') ?? '',
    kind,
    label,
    labelSource: isRecordData ? 'list column (contents withheld)' : isWithheld ? withheldAs : found.source,
    ...(isRecordData ? { beside: '', besideIsWithheld: false } : besideOf(element, { kind, label }, profile)),
    section: inWords(sections),
    sectionForAi: inWords(sections.filter(name => mayBeTold(name, profile))),
    menuPath: menuPathOf(element, profile),
    code: codeOf(element, profile),
    rendered: isRendered(element),
    inViewport: rect.bottom > 0 && rect.right > 0 && rect.top < innerHeight && rect.left < innerWidth,
    enabled: isEnabled(element, profile),
    readOnly: element.matches(':read-only') && isField(element) && !(element instanceof HTMLSelectElement),
    required: isRequired(element, profile),
    expanded: expandedState(element, profile),
    selected: selectedState(element),
    hasValue: hasValue(element),
    shadowDepth,
    behindClosedShadow,
    isRecordData,
    consequence: consequence(element, profile),
    inNavigation: isInNavigation(element, profile),
    fingerprint: '',
    rect: { x: rect.x, y: rect.y, width: rect.width, height: rect.height },
  }
}
