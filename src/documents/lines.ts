import { squash } from '../core/text.js'
import { AuthoringError } from '../core/types.js'

/** Several times what a procedure may have. A small file can repeat one cell until the memory is full. */
const MOST_TEXT = 300_000

/** Adds up the length of what it is given, and stops a document that goes beyond every measure. */
export function counter(): (text: string) => string {
  let length = 0
  return text => {
    if ((length += text.length) > MOST_TEXT)
      throw new AuthoringError('This file is too large.', 'Copy the part you need into a new file.')
    return text
  }
}

/** A row of a table as one line, so that it can be quoted. Empty cells stay, or the columns would shift. */
export function rowLine(cells: readonly string[]): string {
  const shown = cells.map(cell => cell.split('\n').map(squash).filter(Boolean).join(' / '))
  const last = shown.findLastIndex(Boolean)
  return shown.slice(0, last + 1).join(' | ')
}

/** Takes away the columns and rows that are empty from top to bottom, and what is left becomes lines. */
export function tableLines(rows: ReadonlyArray<readonly string[]>): string[] {
  const filled = rows.filter(row => row.some(cell => cell.trim()))
  const count = counter()
  for (const cell of filled.flat()) count(cell)
  const width = filled.reduce((most, row) => Math.max(most, row.length), 0)
  const columns = Array.from({ length: width }, (_, at) => at).filter(at =>
    filled.some(row => row[at]?.trim()),
  )
  return filled.map(row => rowLine(columns.map(at => row[at] ?? '')))
}
