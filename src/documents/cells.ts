import { allOf, attribute, childrenOf, firstOf, nameOf, type Element } from './xml.js'

const DAY = 86_400_000
const MOST_COLUMNS = 200

export interface SheetStyle {
  /** What kind of date or time a cell's style shows, if any. */
  dates: Array<'date' | 'time' | 'both' | null>
  /** Files from old Macs count the days from another year. */
  epoch: number
}

/** The formats Excel has built in for dates and times. All others are written out in the file. */
function builtIn(id: number): 'date' | 'time' | 'both' | null {
  if ((id >= 14 && id <= 17) || (id >= 27 && id <= 36) || (id >= 50 && id <= 58)) return 'date'
  if (id === 22) return 'both'
  return (id >= 18 && id <= 21) || (id >= 45 && id <= 47) ? 'time' : null
}

function kindOfFormat(code: string): 'date' | 'time' | 'both' | null {
  // Text in quotes, colours and currencies in brackets say nothing about the number.
  const bare = code.replace(/"[^"]*"|\\.|\[[^\]]*\]/g, '').split(';')[0]!
  const hasDate = /[yd]/i.test(bare)
  const hasTime = /[hs]/i.test(bare)
  if (hasDate) return hasTime ? 'both' : 'date'
  return hasTime ? 'time' : /m{3,}/i.test(bare) ? 'date' : null
}

export function styleOf(styles: Element | null, workbook: Element): SheetStyle {
  const formats = new Map(
    (styles ? allOf(styles, 'numFmt') : []).map(format => [
      Number(attribute(format, 'numFmtId')),
      kindOfFormat(attribute(format, 'formatCode') ?? ''),
    ]),
  )
  const cells = styles && firstOf(styles, 'cellXfs')
  const dates = (cells ? childrenOf(cells) : []).map(format => {
    const id = Number(attribute(format, 'numFmtId') ?? 0)
    return formats.has(id) ? formats.get(id)! : builtIn(id)
  })
  const properties = firstOf(workbook, 'workbookPr')
  const isOldMac = ['1', 'true'].includes((properties && attribute(properties, 'date1904')) ?? '')
  return { dates, epoch: isOldMac ? Date.UTC(1904, 0, 1) : Date.UTC(1899, 11, 30) }
}

/** A date as `2026-03-31`, which reads the same everywhere. */
function showDate(value: number, kind: 'date' | 'time' | 'both', epoch: number): string {
  const iso = new Date(epoch + Math.round(value * DAY)).toISOString()
  const [date, time] = [iso.slice(0, 10), iso.slice(11, 16)]
  return kind === 'date' ? date : kind === 'time' ? time : `${date} ${time}`
}

const columnOf = (reference: string): number =>
  [...(/^[A-Z]+/i.exec(reference)?.[0] ?? '')].reduce(
    (column, letter) => column * 26 + letter.toUpperCase().charCodeAt(0) - 64,
    0,
  ) - 1

function valueOf(cell: Element, shared: readonly string[], { dates, epoch }: SheetStyle): string {
  const type = attribute(cell, 't') ?? 'n'
  if (type === 'inlineStr')
    return allOf(cell, 't')
      .map(({ textContent }) => textContent ?? '')
      .join('')
  const raw = childrenOf(cell).find(child => nameOf(child) === 'v')?.textContent ?? ''
  if (type === 's') return shared[Number(raw)] ?? ''
  if (type === 'b') return raw === '1' ? 'TRUE' : 'FALSE'
  if (type !== 'n' || raw === '') return raw
  const kind = dates[Number(attribute(cell, 's') ?? 0)]
  const value = Number(raw)
  if (kind && value >= 0 && value < 2_958_466) return showDate(value, kind, epoch)
  // 0.1 + 0.2 is stored with all its digits, and nobody sees those in Excel.
  return Number.isFinite(value) ? String(Number(value.toPrecision(15))) : raw
}

const isHidden = (element: Element): boolean => ['1', 'true'].includes(attribute(element, 'hidden') ?? '')

/** The rows of a sheet as they can be seen in Excel: hidden rows and columns are left out. */
export function readSheet(sheet: Element, shared: readonly string[], style: SheetStyle): string[][] {
  const hidden = allOf(sheet, 'col')
    .filter(isHidden)
    .map(column => [Number(attribute(column, 'min')) - 1, Number(attribute(column, 'max')) - 1] as const)
  const isShown = (at: number) => at < MOST_COLUMNS && !hidden.some(([from, to]) => at >= from && at <= to)
  return allOf(sheet, 'row')
    .filter(row => !isHidden(row))
    .map(row => {
      const cells: string[] = []
      for (const [index, cell] of childrenOf(row).entries()) {
        const reference = attribute(cell, 'r')
        const at = reference ? columnOf(reference) : index
        if (isShown(at)) cells[at] = valueOf(cell, shared, style)
      }
      return Array.from(cells, cell => cell ?? '')
    })
}
