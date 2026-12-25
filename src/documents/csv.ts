import { tableLines } from './lines.js'

/** Excel separates the values by the sign that is usual in its country. */
const SEPARATORS = [',', ';', '\t', '|']

export function textOfCsv(text: string): string {
  const [first = ''] = text.replace(/"[^"]*"/g, '').split(/\r?\n/)
  const count = (sign: string) => first.split(sign).length
  const separator = SEPARATORS.reduce((best, sign) => (count(sign) > count(best) ? sign : best))
  const rows: string[][] = [[]]
  let cell = ''
  let isQuoted = false
  const endCell = (): void => {
    rows.at(-1)!.push(cell)
    cell = ''
  }
  for (let at = 0; at < text.length; at++) {
    const sign = text[at]!
    if (isQuoted) {
      if (sign !== '"') cell += sign
      else if (text[at + 1] === '"') cell += text[++at]!
      else isQuoted = false
    } else if (sign === '"' && cell.trim() === '') {
      isQuoted = true
      cell = ''
    } else if (sign === separator) endCell()
    else if (sign === '\n') {
      endCell()
      rows.push([])
    } else if (sign !== '\r') cell += sign
  }
  endCell()
  return tableLines(rows).join('\n')
}
