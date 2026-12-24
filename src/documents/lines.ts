import { squash } from '../core/text.js'

/** A row of a table as one line, so that it can be quoted. Empty cells stay, or the columns would shift. */
export function rowLine(cells: readonly string[]): string {
  const shown = cells.map(cell => cell.split('\n').map(squash).filter(Boolean).join(' / '))
  const last = shown.findLastIndex(Boolean)
  return shown.slice(0, last + 1).join(' | ')
}

/** Takes away the columns and rows that are empty from top to bottom, and what is left becomes lines. */
export function tableLines(rows: ReadonlyArray<readonly string[]>): string[] {
  const filled = rows.filter(row => row.some(cell => cell.trim()))
  const width = Math.max(0, ...filled.map(row => row.length))
  const columns = Array.from({ length: width }, (_, at) => at).filter(at =>
    filled.some(row => row[at]?.trim()),
  )
  return filled.map(row => rowLine(columns.map(at => row[at] ?? '')))
}
