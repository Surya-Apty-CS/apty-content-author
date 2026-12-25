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
import { isPassingClass } from './selectors.js'
import {
  shadowOf,
  ancestors,
  closest,
  contains,
  isClosedHost,
  isRendered,
  parentOf,
  rootsOf,
  safeQuery,
  visibleText,
  type Root,
} from './tree.js'

/** What several controls of one page have in common. Finding it again for each of them would take a large page seconds. */
interface Shared {
  labels: Map<Element, HTMLLabelElement[]>
  hasHeader: Map<Element, boolean>
  hasColumns: Map<Element, boolean>
  words: Map<Element, Map<string, number>>
  said: Map<Element, string>
  columns: Map<Element, Element[]>
  names: Map<Element, SectionName>
  fields: Map<Element, number>
  lookups: Map<Element, boolean>
}

let shared: Shared | null = null

/** Reads the page in one go, without a pause in which it could change. */
export const inOneGo =
  <T>(read: () => T) =>
  (): T => {
    const labels: Shared['labels'] = new Map()
    // The browser searches the whole page each time it is asked for the labels of a field.
    for (const root of rootsOf(document)) {
      for (const label of root.querySelectorAll('label')) {
        const field = label.control
        if (field) labels.set(field, [...(labels.get(field) ?? []), label])
      }
    }
    shared = {
      labels,
      hasHeader: new Map(),
      hasColumns: new Map(),
      words: new Map(),
      said: new Map(),
      columns: new Map(),
      names: new Map(),
      fields: new Map(),
      lookups: new Map(),
    }
    try {
      return read()
    } finally {
      shared = null
    }
  }

const labelsOf = (element: Element): HTMLLabelElement[] =>
  shared ? (shared.labels.get(element) ?? []) : [...((element as HTMLInputElement).labels ?? [])]

function remembered<T>(known: Map<Element, T> | undefined, element: Element, find: () => T): T {
  const before = known?.get(element)
  if (before !== undefined) return before
  const found = find()
  known?.set(element, found)
  return found
}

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

const BUTTON_INPUTS = new Set(['button', 'submit', 'reset', 'image'])
const DATE_INPUTS = new Set(['date', 'datetime-local', 'month', 'time', 'week'])
const DATE_HINT =
  '.datepicker, .hasDatepicker, ids-date-picker, [aria-haspopup="dialog"][data-date], .date-picker'
const LOOKUP_HINT =
  '.lookup, .lookup-wrapper, ids-lookup, [aria-haspopup="grid"], lightning-lookup, .LookupField'
export const ROW = '[role="row"], tr'

const INTERACTIVE =
  'a[href], button, input:not([type="hidden"]), select, textarea, summary, [contenteditable=""], [contenteditable="true"], ' +
  Object.keys(ROLE_KINDS)
    .filter(role => !['listbox', 'row', 'gridcell'].includes(role))
    .map(role => `[role="${role}"]`)
    .join(', ') +
  ', [onclick], [tabindex="0"][aria-label], label[for] > img'

const FIELDS = 'input, select, textarea, [contenteditable=""], [contenteditable="true"], [role="textbox"]'
export const isField = (element: Element): boolean => element.matches(FIELDS)

const NOT_TYPED_IN = new Set([...BUTTON_INPUTS, 'checkbox', 'radio', 'file', 'color', 'range'])
/** Whether a key writes a letter into it. The space key presses other inputs. */
export const takesText = (element: Element): boolean =>
  element instanceof HTMLInputElement
    ? !NOT_TYPED_IN.has(element.type)
    : element.matches('textarea, [role="textbox"]') ||
      (element instanceof HTMLElement && element.isContentEditable)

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

const isRowLike = (element: Element, profile: AppProfile): boolean =>
  element.matches(ROW) || profile.recordRows.some(selector => element.matches(selector))

const hasHeader = (table: Element): boolean =>
  remembered(
    shared?.hasHeader,
    table,
    () => table.querySelector('thead th, tr > th, [role="columnheader"]') !== null,
  )

const PRESENTATION = '[role="presentation"], [role="none"]'
const GRID = '[role="grid"], [role="treegrid"], [role="table"]'
const TABLE = `table, ${GRID}`
const CELL = 'td, [role="gridcell"], [role="cell"]'

/** Whether a table surely is a list: it has headings of its own above its columns, and not just a title or a list in it. */
const hasColumns = (table: Element): boolean =>
  remembered(shared?.hasColumns, table, () =>
    safeQuery(table, 'thead tr > *, tr > th, [role="columnheader"]').some(heading => {
      const row = heading.parentElement!
      const cell = closest(row, CELL)
      if (cell && contains(table, cell)) return false
      const isBar = row.childElementCount === 1 && (heading as HTMLTableCellElement).colSpan > 1
      return !isBar && (closest(row, 'thead') !== null || !row.querySelector(':scope > th ~ td'))
    }),
  )

/**
 * Whether a row belongs to a form, where its heading names the field after it. A row that can be clicked as a whole is
 * a record.
 */
export function isFormRow(row: Element): boolean {
  const table = closest(row, 'table')
  return (
    row.matches('tr:not([role], [onclick], [tabindex])') &&
    safeQuery(row, ':scope > th + td').some(cell => safeQuery(cell, VALUES).some(isRendered)) &&
    getComputedStyle(row).cursor !== 'pointer' &&
    table !== null &&
    !hasColumns(table)
  )
}

/** Whether a row stands in a table that can as well be there for the layout, or be a form. */
export const isDoubtfulRow = (row: Element, profile: AppProfile): boolean => {
  const table = closest(row, TABLE)
  return !profile.recordRows.some(selector => row.matches(selector)) && table !== null && !hasColumns(table)
}

const isHeadingRow = (row: Element): boolean =>
  row.querySelector(':scope > th[scope="col"], :scope > [role="columnheader"]') !== null ||
  closest(row, 'thead') !== null

/**
 * Whether an element can belong to a record that `rowOf` does not see: in a box that is there for the look, in a table
 * inside a record, or in a grid with its headings in a table of their own.
 */
function mayBeInRecord(element: Element): boolean {
  let isInRow = false
  let isOwn = true
  for (const outer of ancestors(element, true)) {
    if (outer.matches(ROW)) isInRow = !isHeadingRow(outer)
    if (!outer.matches(TABLE) || outer.matches(PRESENTATION)) continue
    if (isInRow && (hasColumns(outer) || ((isOwn || outer.matches(GRID)) && hasHeader(outer)))) return true
    isOwn = false
  }
  return false
}

/** Whether a row surely is one of a list. Its headings can stand in another table of the same grid. */
function isListRow(row: Element, profile: AppProfile): boolean {
  if (!isDoubtfulRow(row, profile)) return true
  const grid = closest(row, GRID)
  const cell = closest(row, CELL)
  return grid !== null && hasColumns(grid) && !(cell && contains(grid, cell))
}

const FOREIGN = /[^\u0000-\u024f]/

type Counts = Map<string, number>
const countWords = (texts: string[]): Counts => {
  const counts: Counts = new Map()
  for (const word of texts.flatMap(text => normalise(text).split(' ')))
    if (word.length > 1) counts.set(word, (counts.get(word) ?? 0) + 1)
  return counts
}

/** The words of a row, also those in its fields. A list in a table for the layout has records of its own. */
const wordsOfRow = (row: Element, isList: boolean): Counts =>
  remembered(shared?.words, row, () => {
    const isOther = (part: Element): boolean => !isList && part.matches(TABLE) && hasColumns(part)
    const fields = safeQuery(row, 'input, textarea, select').filter(field => {
      const table = closest(field, TABLE)
      return !table || !isOther(table)
    })
    return countWords([visibleText(row, { limit: 20_000, skip: isOther }), ...fields.map(shownIn)])
  })

const saysJust = (cell: Element, name: string): boolean =>
  remembered(shared?.said, cell, () => normalise(visibleText(cell, { limit: 200 }))) === name

/**
 * Whether the name of a control in a list shares a word with its record, as "Edit Jane Example" does. Where the table
 * can as well be a form, a name that says just what stands beside the control is its own.
 */
function saysRecord(element: Element, label: string, profile: AppProfile): boolean {
  const outer = [...ancestors(element, true)]
  if (!rowOf(element, profile) && !outer.some(table => table.matches(TABLE) && hasHeader(table))) return false
  const name = normalise(label)
  const own = countWords([visibleText(element), shownIn(element)])
  const isShared = (words: Counts): boolean => {
    const isElsewhere = (word: string): boolean => (words.get(word) ?? 0) > (own.get(word) ?? 0)
    // Some languages write without spaces between words.
    return (
      name.split(' ').some(isElsewhere) ||
      (FOREIGN.test(name) &&
        [...words.keys()].some(word => name.includes(word) && FOREIGN.test(word) && isElsewhere(word)))
    )
  }
  let isItsOwn = false
  let isInList = false
  for (const row of outer) {
    if (!row.matches([ROW, ...profile.recordRows].join()) || isHeadingRow(row)) continue
    const isList = isListRow(row, profile)
    // Around a list, only the record that it belongs to counts, and not the layout.
    if (isInList && !isList) continue
    isInList = isList
    isItsOwn ||= !isList && [...row.children].some(cell => saysJust(cell, name))
    if ((isList || !isItsOwn) && isShared(wordsOfRow(row, isList))) return true
  }
  return false
}

/** The list row an element sits in, when that row is a record rather than a heading. */
export function rowOf(element: Element, profile: AppProfile): Element | null {
  for (const selector of profile.recordRows) {
    const row = closest(element, selector)
    if (row) return row
  }
  const row = closest(element, ROW)
  if (!row || row.querySelector(':scope > th[scope="col"], :scope > [role="columnheader"]')) return null
  if (closest(row, 'thead')) return null
  const table = closest(row, 'table, [role="grid"], [role="treegrid"], [role="table"]')
  if (!table) return null
  return hasHeader(table) && !closest(row, '[role="presentation"]') ? row : null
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
  const headers = remembered(shared?.columns, table, () =>
    safeQuery(table, 'thead tr:last-child > *, [role="columnheader"]'),
  )
  const header =
    headers.find(item => Number(item.getAttribute('aria-colindex')) === index) ?? headers[index - 1]
  return header ? (withValues ? visibleText(header, { limit: 80 }) : nameIn(header, 80)) : ''
}

const VALUES = `${FIELDS}, [role="combobox"], [role="listbox"], [role="spinbutton"], [role="searchbox"]`
/** Shows what was chosen or typed as its own text. That is a value, and never a name. */
const showsValue = (element: Element): boolean => element.matches(VALUES)

const LIST_OPENER = '[aria-haspopup="listbox"]'
/** A button that opens a list shows a value or says what it is for. Nothing else is named by it, to be safe. */
const MAYBE_VALUES = `${VALUES}, ${LIST_OPENER}`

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

function nearbyText(element: Element): string {
  const cell = closest(element, 'td')
  const before = cell?.previousElementSibling
  if (before && !before.querySelector(MAYBE_VALUES)) {
    const text = visibleText(before, { limit: 80 })
    if (text) return text
  }
  let current: Element | null = element
  for (let level = 0; current && level < 4; level++) {
    for (let sibling = current.previousElementSibling; sibling; sibling = sibling.previousElementSibling) {
      if (sibling.querySelector(MAYBE_VALUES) || sibling.matches(MAYBE_VALUES)) return ''
      const text = isRendered(sibling) ? visibleText(sibling, { limit: 80 }) : ''
      if (text) return text
    }
    current = parentOf(current)
  }
  return ''
}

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

const HOST_LABELS = ['aria-label', 'label', 'data-label', 'field-label', 'title', 'alt']

export function labelOf(element: Element, profile: AppProfile): { label: string; source: string } {
  let holdsValue = element.matches(LIST_OPENER)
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
                holdsValue ||= inner.matches(MAYBE_VALUES) && isRendered(inner)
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
    ['column', () => columnOf(element)],
    [CHOSEN_VALUE, () => (showsValue(element) ? columnOf(element, true) : '')],
    [
      'nearby text',
      () => {
        const text = showsValue(element) && !rowOf(element, profile) ? nearbyText(element) : ''
        return text.endsWith(':') || !canBeInList(element) ? text : ''
      },
    ],
    [MAYBE_RECORD, () => (showsValue(element) ? nearbyText(element) : '')],
  ]
  for (const [source, read] of answers) {
    const label = squash(read()).replace(/[\s*:]+$/, '')
    if (legible(label).trim())
      return { label, source: source === 'text' && holdsValue ? CHOSEN_VALUE : source }
  }
  return { label: '', source: 'none' }
}

const LOOKUP = /zoom|look-?up|search|browse|find|magnif/i
const NAMES = ['id', 'class', 'title', 'aria-label', 'name', 'src', 'href', 'data-icon']
/** Whether a part of the page calls itself a lookup. A button's picture often is the only one to say so. */
const saysLookup = (part: Element): boolean =>
  !isField(part) && NAMES.some(name => LOOKUP.test(part.getAttribute(name) ?? ''))

const holdsLookup = (holder: Element): boolean =>
  remembered(shared?.lookups, holder, () => [...holder.querySelectorAll('*')].some(saysLookup))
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
          besideIsWithheld: name.source === MAYBE_RECORD || saysRecord(field, name.label, profile),
        }
      : none
  }
  return none
}

const SECTION =
  'fieldset, [role="group"], [role="region"], [role="dialog"], [role="alertdialog"], [role="tabpanel"], [role="toolbar"], [role="navigation"], nav, section, form, article, aside, dialog, table, [role="grid"], .panel, .card, .group-box, .GroupBox, .WindowBase'

interface SectionName {
  text: string
  /** Whether it is the title of the page. */
  isTitle: boolean
}

/** The named groups around an element, for telling equal labels apart. */
function sectionsOf(element: Element): SectionName[] {
  const names: SectionName[] = []
  for (const outer of ancestors(element)) {
    if (!outer.matches(SECTION)) continue
    const name = remembered(shared?.names, outer, () => nameOfSection(outer))
    if (name.text && !names.some(({ text }) => text === name.text)) names.push(name)
    if (names.length === 2) break
  }
  return names
}

const inWords = (names: readonly SectionName[]): string => names.map(({ text }) => text).join(' in ')

const TITLE = 'h1, [role="heading"][aria-level="1"]'

function nameOfSection(outer: Element): SectionName {
  const legend = outer.querySelector(':scope > legend, :scope > caption')
  const heading =
    outer.querySelector(':scope > h1, :scope > h2, :scope > h3, :scope > h4, :scope > h5, :scope > header') ??
    outer.querySelector(':scope > * > h1, :scope > * > h2, :scope > * > h3, :scope > * > h4, :scope > .title')
  const isTitle = (named: Element) => named.matches(TITLE) || named.querySelector(TITLE) !== null
  const byOthers = squash(byIds(outer, 'aria-labelledby'))
  if (byOthers) return { text: byOthers, isTitle: namedBy(outer, 'aria-labelledby').some(isTitle) }
  const own = outer.getAttribute('aria-label') || (legend ? nameIn(legend, 80) : '')
  if (squash(own)) return { text: squash(own), isTitle: false }
  return heading
    ? { text: squash(nameIn(heading, 80)), isTitle: isTitle(heading) }
    : { text: '', isTitle: false }
}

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

const isEnabled = (element: Element): boolean =>
  !element.matches(':disabled') &&
  closest(element, '[aria-disabled="true"], [inert], fieldset:disabled') === null

/** Stops at the second one: a large form is asked this for each of its fields, and a long table for each of its buttons. */
const fieldsIn = (holder: Element): number =>
  remembered(shared?.fields, holder, () => {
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
  const { label, source } = labelOf(element, profile)
  const row = rowOf(element, profile)
  if (row) {
    const isCell = kind === 'cell' || (kind === 'other' && element.localName === 'td')
    if ((element === row || isCell) && !isDoubtfulRow(row, profile)) {
      // Record text such as "Pay Systems Ltd" is not an act. A cell that says only "Delete", or shows an icon, may be.
      if (
        consequenceOf(
          { kind, label: '', labelSource: '', code, inNavigation: false, expanded: null },
          profile,
        ) === 'final'
      )
        return 'final'
      if (element === row) return 'none'
      const text = element.textContent ?? ''
      const onlyIcon = !normalise(text) && (/[^\s\p{P}]/u.test(text) || element.querySelector(ICON) !== null)
      return (source !== 'column' && isFinalWord(label)) || onlyIcon ? 'unclear' : 'none'
    }
    // Clickable text or an icon in a record: judged like a link, whose words can also be a name.
    if (kind === 'other' || element === row || isCell) kind = 'link'
  }
  // A bare picture or sign is no less a button without a name. Only one that says that it looks something up is harmless.
  if (kind === 'other' && !normalise(label) && !hasLookup(element)) return 'unclear'
  return consequenceOf(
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

const shownIn = (field: Element): string =>
  field instanceof HTMLSelectElement ? (field.selectedOptions[0]?.label ?? '') : valueOf(field)

const textOf = (node: Node): string => (node instanceof Text ? node.data.trim() : valueOf(node))

/** What stands in a field, for comparing it in the page. A password is never read. */
export function valueOf(node: Node): string {
  if (node instanceof HTMLInputElement)
    return ['checkbox', 'radio', 'password'].includes(node.type) ? '' : node.value
  return node instanceof HTMLTextAreaElement || node instanceof HTMLSelectElement ? node.value : ''
}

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
  const isWithheld =
    !isRecordData &&
    !BORROWED.has(found.source) &&
    !WITHHELD.has(found.source) &&
    (wouldHoldRecord ? mayBeInRecord(element) : saysRecord(element, found.label, profile))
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
    labelSource: isRecordData ? 'list column (contents withheld)' : isWithheld ? IN_A_RECORD : found.source,
    ...(isRecordData ? { beside: '', besideIsWithheld: false } : besideOf(element, { kind, label }, profile)),
    section: inWords(sections),
    sectionForAi: inWords(sections.filter(({ isTitle }) => !isTitle)),
    menuPath: menuPathOf(element, profile),
    code: codeOf(element, profile),
    rendered: isRendered(element),
    inViewport: rect.bottom > 0 && rect.right > 0 && rect.top < innerHeight && rect.left < innerWidth,
    enabled: isEnabled(element),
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
