import { normalise } from '../core/text.js'
import type { AppProfile } from '../profiles/types.js'
import { BUTTON_INPUTS, isField, labelsOf, showsValue, shownIn, takesText, VALUES } from './fields.js'
import { remembering } from './memo.js'
import {
  ancestors,
  closest,
  contains,
  drawnIn,
  holderOf,
  isRendered,
  isSeen,
  safeQuery,
  textsIn,
} from './tree.js'

const ROW = '[role="row"], tr'
const PRESENTATION = '[role="presentation"], [role="none"]'
const WORK_GRID = '[role="grid"], [role="treegrid"]'
const GRID = `${WORK_GRID}, [role="table"]`
const TABLE = `table, ${GRID}`
const CELL = 'td, [role="gridcell"], [role="cell"]'

export const isRowLike = (element: Element, profile: AppProfile): boolean =>
  element.matches(ROW) || profile.recordRows.some(selector => element.matches(selector))

// Asked of the cells one by one: a selector would search all that is inside the row, and in a layout that is the page.
const isHeadingRow = (row: Element): boolean =>
  [...row.children].some(cell => cell.matches('th[scope="col"], [role="columnheader"]')) ||
  closest(row, 'thead') !== null

const hasHeader = remembering(
  table => table.querySelector('thead th, tr > th, [role="columnheader"]') !== null,
)

const isEmpty = (cell: Element): boolean => cell.childElementCount === 0 && !cell.textContent?.trim()

/** Whether the headings in a row name what stands beside them. One empty cell after several is just a column without a name. */
function namesItsRow(row: Element): boolean {
  const cells = [...row.children]
  const after = cells.slice(cells.findIndex(cell => cell.localName === 'th') + 1)
  const plain = after.filter(cell => cell.localName === 'td')
  return plain.some(cell => !isEmpty(cell)) || (plain.length > 0 && cells.length - plain.length < 2)
}

/** Whether a table surely is a list: it has headings of its own above its columns, and not just titles or a list in it. */
const hasColumns = remembering(table =>
  safeQuery(table, 'thead tr > *, tr > th, [role="columnheader"]').some(heading => {
    const row = heading.parentElement!
    const cell = closest(row, CELL)
    if (cell && contains(table, cell)) return false
    const isBar = [...row.children].every(part => (part as HTMLTableCellElement).colSpan > 1)
    return !isBar && (closest(row, 'thead') !== null || !namesItsRow(row))
  }),
)

const tableIn = (part: Element): Element | null =>
  part.matches('table') ? part : part.querySelector('table')

/** What stands above a part of the page. A sign that shows while a list loads stays there, empty. */
function partAbove(part: Element): Element | null {
  let above = part.previousElementSibling
  while (above && !tableIn(above) && !above.textContent?.trim()) above = above.previousElementSibling
  return above
}

/** The table right above another one, when it has nothing but headings, which stay while the rows below them move. */
const headAbove = remembering((table): Element | null => {
  let part: Element | null = table
  for (let level = 0; part && level < 3; level++, part = part.parentElement) {
    const above = partAbove(part)
    if (!above) continue
    const head = tableIn(above)
    return head && hasColumns(head) && !head.querySelector(':not(thead) > tr > td') ? head : null
  }
  return null
})

/** Whether the columns of a table have their headings above it. A single one over several columns can be the title of a form. */
const isHeadedAbove = remembering(table => {
  const head = headAbove(table)
  const hasSeveral = (part: Element): boolean => safeQuery(part, 'tr').some(row => row.childElementCount > 1)
  return head !== null && (hasSeveral(head) || !hasSeveral(table))
})

/** Whether what stands in the rows of a table has to be taken for records. */
const isList = (table: Element): boolean =>
  hasColumns(table) || table.matches(WORK_GRID) || isHeadedAbove(table)

/** Whether a row stands in a table that can as well be there for the layout, or be a form. */
export function isDoubtfulRow(row: Element, profile: AppProfile): boolean {
  const table = closest(row, TABLE)
  return !profile.recordRows.some(selector => row.matches(selector)) && table !== null && !hasColumns(table)
}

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

/** Whether a row surely is one of a list. Its headings can stand in another table of the same grid. */
function isListRow(row: Element, profile: AppProfile): boolean {
  const table = closest(row, TABLE)
  if (!table || isList(table) || !isDoubtfulRow(row, profile)) return true
  const grid = closest(row, GRID)
  const cell = closest(row, CELL)
  return grid !== null && isList(grid) && !(cell && contains(grid, cell))
}

/** The list row an element sits in, when that row is a record rather than a heading. */
export function rowOf(element: Element, profile: AppProfile): Element | null {
  for (const selector of profile.recordRows) {
    const row = closest(element, selector)
    if (row) return row
  }
  const row = closest(element, ROW)
  if (!row || isHeadingRow(row)) return null
  const table = closest(row, TABLE)
  return table && hasHeader(table) && !closest(row, '[role="presentation"]') ? row : null
}

/** Whether a part of a record is the row of another list. */
export const isInnerRow = (part: Element, row: Element | null, profile: AppProfile): boolean =>
  part.matches(ROW) && rowOf(part, profile) !== row

/**
 * Whether an element can belong to a record that `rowOf` does not see: in a box that is there for the look, in a table
 * inside a record, or in a list with its headings in a table of their own.
 */
export function mayBeInRecord(element: Element): boolean {
  let isInRow = false
  let isOwn = true
  for (const outer of ancestors(element, true)) {
    if (outer.matches(ROW)) isInRow = !isHeadingRow(outer)
    if (!outer.matches(TABLE) || outer.matches(PRESENTATION)) continue
    if (isInRow && (isList(outer) || ((isOwn || outer.matches(GRID)) && hasHeader(outer)))) return true
    isOwn = false
  }
  return false
}

/** Whether an element surely stands in a record of a list. */
export const isInList = (element: Element, profile: AppProfile): boolean =>
  [...ancestors(element, true)].some(
    row => isRowLike(row, profile) && !isHeadingRow(row) && isListRow(row, profile),
  )

const ROW_NUMBERS = ['aria-rowindex', 'row-index', 'data-row-index', 'data-rowindex', 'data-index']
const numberOf = (row: Element): string | null => {
  const name = ROW_NUMBERS.find(attribute => row.hasAttribute(attribute))
  return name ? `${name} ${row.getAttribute(name)}` : null
}

const rowsByNumber = remembering(grid => {
  const rows = new Map<string, Element[]>()
  for (const row of safeQuery(grid, ROW)) {
    const number = numberOf(row)
    if (number) rows.set(number, [...(rows.get(number) ?? []), row])
  }
  return rows
})

const placesIn = remembering(
  table => new Map([...(table as HTMLTableElement).rows].map((row, at): [Element, number] => [row, at])),
)

/** Tables with as many rows next to this one: a list whose first columns stay in place is often built from two. */
const tablesBeside = remembering(table => {
  const rows = (own: Element) => (own as HTMLTableElement).rows
  let holder = table.parentElement
  for (let level = 0; holder && level < 3; level++, holder = holder.parentElement) {
    const others = safeQuery(holder, 'table').filter(
      other => other !== table && !contains(table, other) && !closest(other.parentElement!, 'td, th'),
    )
    if (others.length > 0)
      return others.filter(other => rows(other).length === rows(table).length).map(other => [...rows(other)])
  }
  return []
})

/** Cells of the rows above that reach down into a row. */
const spansInto = remembering(table => {
  const rows = [...(table as HTMLTableElement).rows]
  const spans = new Map<Element, Element[]>()
  for (const [at, row] of rows.entries())
    for (const cell of row.cells)
      for (const below of cell.rowSpan > 1 ? rows.slice(at + 1, at + cell.rowSpan) : [])
        spans.set(below, [...(spans.get(below) ?? []), cell])
  return spans
})

/** All cells of a record, also those in other parts of the page when its first columns stay in place. */
const cellsOfRecord = remembering((row): Element[] => {
  const parts = [row]
  const spans: Element[] = []
  // A row with one thing in it often shows more of the record above it.
  const isAlone = [...row.children].filter(cell => !isEmpty(cell)).length === 1
  const above = isAlone ? row.previousElementSibling : null
  if (above?.matches(ROW) && !isHeadingRow(above)) parts.push(above)
  const grid = closest(row, GRID)
  const number = numberOf(row)
  if (grid && number) parts.push(...(rowsByNumber(grid).get(number) ?? []))
  const table = closest(row, 'table')
  if (table) {
    const place = placesIn(table).get(row)
    if (place !== undefined) parts.push(...tablesBeside(table).map(rows => rows[place]!))
    spans.push(...(spansInto(table).get(row) ?? []))
  }
  return [...new Set([...parts.flatMap(part => [...part.children]), ...spans])]
})

/** A piece of text in a cell, or what stands in a field there. */
interface Said {
  text: string
  field: Element | null
  /** Whether it is the label of a field to fill in. The label of a tick box often is the record. */
  isLabel: boolean
}

const isFilledIn = (element: Element): boolean =>
  showsValue(element) && (!(element instanceof HTMLInputElement) || takesText(element))

/** What an element says, piece by piece, and what stands in its fields. */
function readPieces(element: Element, isLeftOut: (part: Element) => boolean): Said[] {
  const found: Said[] = []
  // A column can be hidden, and a tooltip still say what stands in it.
  const isHidden = !isRendered(element)
  const read = (part: Element, isInLabel: boolean): void => {
    if (part.matches('script, style, template') || isLeftOut(part)) return
    if (part.localName !== 'slot' && !isHidden && !isSeen(part)) return
    const field = part instanceof HTMLLabelElement ? part.control : null
    const isLabel = isInLabel || (field !== null && isFilledIn(field))
    if (part instanceof HTMLImageElement) found.push({ text: part.alt, field: null, isLabel })
    const isButton = part instanceof HTMLInputElement && BUTTON_INPUTS.has(part.type)
    if (isField(part)) found.push({ text: shownIn(part), field: isButton ? null : part, isLabel: false })
    else
      for (const node of drawnIn(part))
        if (node instanceof Element) read(node, isLabel)
        else if (node instanceof Text) found.push({ text: node.data, field: null, isLabel })
  }
  read(element, false)
  return found.map(said => ({ ...said, text: normalise(said.text) })).filter(({ text }) => text)
}

/** What is seen in a cell. */
const saidInCell = remembering(cell => readPieces(cell, () => false))
/** The same without the lists in it, which have records of their own. */
const saidInOwn = remembering(cell => readPieces(cell, part => part.matches(TABLE) && isList(part)))

const saysJust = (name: string, said: readonly Said[]): boolean =>
  said.flatMap(({ text, field }) => (field ? [] : [text])).join(' ') === name

const holdsSeveral = remembering(
  cell => safeQuery(cell, 'input:not([type="hidden"]), select, textarea').length > 1,
)

const SETTABLE =
  'input:not([type="hidden"]), select, textarea, [role="switch"], [role="checkbox"], [role="combobox"]'
const NO_NAME = `${SETTABLE}, button, [role="button"], i[class], [aria-hidden="true"]`

/** How many fields have words of their own before them. The box that takes a whole record stands before its name. */
function namedFields(cell: Element): number {
  const isName = (text: Text): boolean => {
    const other = holderOf(text).closest(NO_NAME)
    return normalise(text.data) !== '' && !(other && contains(cell, other))
  }
  const comesBefore = (one: Node, other: Node): boolean =>
    (one.compareDocumentPosition(other) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0
  const names = [...textsIn(cell)].filter(isName)
  const fields = safeQuery(cell, SETTABLE)
  return fields.filter((field, at) => {
    const last = fields[at - 1]
    return names.some(name => comesBefore(name, field) && (!last || comesBefore(last, name)))
  }).length
}

const spansColumns = (cell: Element): boolean =>
  (cell instanceof HTMLTableCellElement ? cell.colSpan : Number(cell.ariaColSpan)) > 1

/** Whether a row of a list has nothing but a form in it, as an opened record often shows one below itself. */
export function isOpenedForm(row: Element): boolean {
  const [cell, ...others] = [...row.children].filter(part => !isEmpty(part))
  // Some lists put all cells of a row into one box.
  if (!cell || others.length > 0 || safeQuery(cell, CELL).some(inner => closest(inner, ROW) === row))
    return false
  const named = namedFields(cell)
  if (named === 0 || spansColumns(cell)) return named > 0
  if (row.childElementCount > 1) return named > 1
  const list = closest(row, TABLE)
  if (!list) return named > 1
  const rows = safeQuery(list, ROW).filter(
    other => closest(other, TABLE) === list && !closest(other, 'tfoot'),
  )
  if (rows.some(other => other.childElementCount > 1)) return true
  // In a list with a single column, each record can have fields of its own.
  const records = rows.filter(
    other => !isHeadingRow(other) && !other.querySelector(':scope > th:not([scope="row"])'),
  )
  return named > 1 && records.some(record => safeQuery(record, SETTABLE).length === 0)
}

const FOREIGN = /[^\u0000-\u024f]/
const HAN_PAIR = /(?=(\p{sc=Han}{2}))/gu

/** Ways in which a piece of text can give away that a name speaks of it. */
function likenessTo(name: string) {
  const words = new Set(name.split(' ').filter(({ length }) => length > 1))
  const isShared = (word: string): boolean =>
    words.has(word) ||
    (word.length > 3 && ` ${name}`.includes(` ${word}`)) ||
    // Some languages write without spaces between words, or change their ends.
    (FOREIGN.test(word) && name.includes(word))
  const sharesPair = (text: string): boolean =>
    [...text.matchAll(HAN_PAIR)].some(([, pair]) => name.includes(pair!))
  const isAllIn = ({ text, field }: Said): boolean =>
    (field !== null || text !== name) && text.length > 1 && text.split(' ').every(isShared)
  return {
    inWords: ({ text }: Said): boolean => text.split(' ').some(isShared) || sharesPair(text),
    /** The labels of a form share words. A whole text of another one is seldom part of a label. */
    inTexts: isAllIn,
    /** What stands in another field is never a label. */
    inFields: (said: Said): boolean => said.field !== null && isAllIn(said),
  }
}

/** Whether the name of a control speaks of its record in a list, as "Edit Jane Example" does. */
function speaksOfRecord(element: Element, name: string, row: Element, isInInnerList: boolean): boolean {
  const like = likenessTo(name)
  return cellsOfRecord(row).some(cell => {
    // The other rows of a list inside the record are records of their own.
    const isAroundList = isInInnerList && contains(cell, element)
    const said = isAroundList ? saidInOwn(cell) : saidInCell(cell)
    // Several fields in one cell have labels that share words, as in a form.
    const isForm = holdsSeveral(cell)
    return said.some(
      piece =>
        piece.field !== element && (isForm && piece.isLabel ? like.inTexts(piece) : like.inWords(piece)),
    )
  })
}

/**
 * The same for a row that can as well be part of a form. There, a name that says just what stands beside the control,
 * or in a label of its own, is its own.
 */
function maySpeakOfRecord(element: Element, name: string, row: Element): boolean {
  const cells = [...row.children]
  // One cell alone around a table is there for the layout.
  if (cells.length < 2 && row.querySelector(TABLE) !== null) return false
  const like = likenessTo(name)
  const isOfForm = (cell: Element): boolean => holdsSeveral(cell) || cell.querySelector('label') !== null
  const isOwn = [...cells, ...labelsOf(element)].some(part => saysJust(name, saidInOwn(part)))
  const isInForm = cells.some(cell => contains(cell, element) && isOfForm(cell))
  const isLike = (cell: Element): ((said: Said) => boolean) => {
    if (isOwn || isOfForm(cell)) return isFilledIn(element) ? like.inFields : like.inTexts
    return isInForm ? like.inTexts : like.inWords
  }
  return cells.some(cell => {
    const isLikeIt = isLike(cell)
    return saidInOwn(cell).some(piece => piece.field !== element && isLikeIt(piece))
  })
}

/** Whether the name of a control, or of the section around it, speaks of the record it belongs to. */
export function saysRecord(element: Element, label: string, profile: AppProfile): boolean {
  const outer = [...ancestors(element, true)]
  const isInTable = outer.some(
    part => part.matches(TABLE) && (isList(part) || hasHeader(part) || headAbove(part) !== null),
  )
  if (!isInTable && !rowOf(element, profile)) return false
  const name = normalise(label)
  let isInList = false
  for (const row of outer) {
    if (!isRowLike(row, profile) || isHeadingRow(row)) continue
    if (isListRow(row, profile)) {
      if (speaksOfRecord(element, name, row, isInList)) return true
      isInList = true
    } else if (!isInList && maySpeakOfRecord(element, name, row)) return true
    // Around a list, only the record that it belongs to counts, and not the layout.
  }
  return false
}
