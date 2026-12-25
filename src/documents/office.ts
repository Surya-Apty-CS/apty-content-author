import { unzipSync, strFromU8 } from 'fflate'
import { posix } from 'node:path'
import { AuthoringError } from '../core/types.js'
import { readSheet, styleOf } from './cells.js'
import { counter, tableLines } from './lines.js'
import {
  addStyle,
  allOf,
  attribute,
  childOf,
  childrenOf,
  firstOf,
  isHiddenBy,
  isMarkedHidden,
  keepWhatIsShown,
  nameOf,
  parseXml,
  type Element,
  type Styles,
} from './xml.js'

/** Only text is unpacked, never pictures, and never without a limit: a small file can hold a huge one. */
const MOST_UNPACKED = 40_000_000
/** Memory goes by the number of tags and attributes, some 2 KB for a tag. A long procedure has less than 100,000. */
const MOST_MARKS = { '<': 500_000, '=': 1_500_000 }

/** Parts without any text that is read here. They can be far larger than the text itself. Word files are read whole. */
const UNREAD =
  /^(?:customXml|xl\/(?:pivot\w+|charts\w*|drawings|externalLinks|queryTables|calcChain)|ppt\/(?:slide(?:Layout|Master)s|notes\w+|charts\w*|diagrams))\b/i

/** The parts of an Office file, by their path. */
export type Parts = Record<string, Uint8Array>

export function unpack(data: Uint8Array): Parts {
  const tooLarge = () =>
    new AuthoringError('This file is too large.', 'Copy the part you need into a new file.')
  let size = 0
  const parts = unzipSync(data, {
    filter: ({ name, originalSize }) => {
      if (!/\.(?:xml|rels)$|^mimetype$/i.test(name) || UNREAD.test(name)) return false
      size += originalSize
      if (size > MOST_UNPACKED) throw tooLarge()
      return true
    },
  })
  for (const [mark, most] of Object.entries(MOST_MARKS)) {
    const byte = mark.charCodeAt(0)
    let count = 0
    for (const part of Object.values(parts))
      for (let at = part.indexOf(byte); at >= 0; at = part.indexOf(byte, at + 1))
        if (++count > most) throw tooLarge()
  }
  return parts
}

const partOf = (parts: Parts, path: string): Element | null =>
  parts[path] ? parseXml(strFromU8(parts[path])) : null

/** The two names under which Office writes what a link leads to. */
const KIND =
  /^http:\/\/(?:schemas\.openxmlformats\.org\/officeDocument\/2006|purl\.oclc\.org\/ooxml\/officeDocument)\/relationships\/(\w+)$/

interface Links {
  byId: Map<string, string>
  byKind: Map<string, string>
}

/** Where the parts are that a part refers to, by the ID it uses for them and by what they are. */
function linksOf(parts: Parts, path: string): Links {
  const rels = partOf(parts, posix.join(posix.dirname(path), '_rels', `${posix.basename(path)}.rels`))
  const links: Links = { byId: new Map(), byKind: new Map() }
  for (const link of rels ? childrenOf(rels) : []) {
    if (attribute(link, 'TargetMode') === 'External') continue
    const target = attribute(link, 'Target') ?? ''
    const at = target.startsWith('/') ? target.slice(1) : posix.join(posix.dirname(path), target)
    const kind = KIND.exec(attribute(link, 'Type') ?? '')?.[1] ?? ''
    if (kind === 'officeDocument' && links.byKind.has(kind)) throw new Error('This file has two beginnings.')
    links.byId.set(attribute(link, 'Id') ?? '', at)
    links.byKind.set(kind, at)
  }
  return links
}

const USUAL = ['word/document.xml', 'xl/workbook.xml', 'ppt/presentation.xml']

/** The part that Office opens first. A file can hold another one in the usual place, which nobody sees. */
export const mainPartOf = (parts: Parts): string | undefined =>
  linksOf(parts, '').byKind.get('officeDocument') ?? USUAL.find(path => parts[path])

/** The ID of a relation, and not the element's own ID beside it. */
const linkId = (element: Element): string => {
  for (const { nodeName, value } of element.attributes) if (/^\w+:id$/i.test(nodeName)) return value
  return ''
}

/** Excel: each sheet that can be seen, one line per row. */
export function textOfWorkbook(parts: Parts, path: string): string {
  const workbook = partOf(parts, path)!
  const links = linksOf(parts, path)
  const linked = (kind: string) => partOf(parts, links.byKind.get(kind) ?? `xl/${kind}.xml`)
  const strings = linked('sharedStrings')
  const shared = strings
    ? childrenOf(strings).map(item =>
        allOf(item, 't')
          .filter(({ parentNode }) => (parentNode ? nameOf(parentNode as Element) : '') !== 'rPh')
          .map(({ textContent }) => textContent ?? '')
          .join(''),
      )
    : []
  const style = styleOf(linked('styles'), workbook)
  const sheets = allOf(workbook, 'sheet').filter(
    sheet => (attribute(sheet, 'state') ?? 'visible') === 'visible',
  )
  const count = counter()
  const texts = sheets.flatMap(sheet => {
    const content = partOf(parts, links.byId.get(linkId(sheet)) ?? '')
    const lines = content ? tableLines(readSheet(content, shared, style)).map(count) : []
    return lines.length > 0 ? [`# ${attribute(sheet, 'name') ?? 'Sheet'}\n${lines.join('\n')}`] : []
  })
  return texts.join('\n\n')
}

/** The text of one paragraph. Line breaks inside it count. */
const paragraph = (element: Element): string =>
  childrenOf(element)
    .map(child => {
      const name = nameOf(child)
      if (name === 't') return child.textContent ?? ''
      if (name === 'br') return '\n'
      return name === 'pPr' ? '' : paragraph(child)
    })
    .join('')

/** Hidden by the eye in PowerPoint's list of objects. */
const isHiddenShape = (shape: Element): boolean =>
  childrenOf(shape)
    .filter(child => /^nv\w*Pr$/.test(nameOf(child)))
    .some(properties => isMarkedHidden(childOf(properties, 'cNvPr')))

function slideLines(element: Element): string[] {
  return childrenOf(element).flatMap(child => {
    if (isHiddenShape(child)) return []
    switch (nameOf(child)) {
      case 'p':
        return [paragraph(child)]
      case 'tbl':
        return tableLines(
          allOf(child, 'tr').map(row => allOf(row, 'tc').map(cell => slideLines(cell).join('\n'))),
        )
      default:
        return slideLines(child)
    }
  })
}

/** PowerPoint: the slides in their order, without the ones that are not shown. */
export function textOfSlides(parts: Parts, path: string): string {
  const links = linksOf(parts, path)
  const slides = allOf(partOf(parts, path)!, 'sldId').map(slide =>
    partOf(parts, links.byId.get(linkId(slide)) ?? ''),
  )
  const count = counter()
  return slides
    .flatMap((slide, index) => {
      if (!slide || attribute(slide, 'show') === '0') return []
      keepWhatIsShown(slide, 'powerpoint')
      const lines = slideLines(slide)
        .filter(line => line.trim())
        .map(count)
      return lines.length > 0 ? [`# Slide ${index + 1}\n${lines.join('\n')}`] : []
    })
    .join('\n\n')
}

const MOST_REPEATS = 200
const repeats = (element: Element, of: 'columns' | 'rows'): number =>
  Number(attribute(element, `number-${of}-repeated`) ?? 1)

type Hides = (element: Element) => boolean

const openText = (element: Element, isHidden: Hides): string => {
  let text = ''
  for (let node = element.firstChild; node; node = node.nextSibling) {
    if (node.nodeType === 3) text += (node.nodeValue ?? '').replace(/\s+/g, ' ')
    if (node.nodeType !== 1) continue
    const child = node as Element
    const name = nameOf(child)
    if (isHidden(child)) continue
    if (name === 's') text += ' '
    else if (name === 'tab') text += ' '
    else if (name === 'line-break') text += '\n'
    else if (!['annotation', 'note'].includes(name)) text += openText(child, isHidden)
  }
  return text
}

/** Where a style says whether something is shown, and with which word it hides it. */
const SHOWN_BY: ReadonlyArray<[properties: string, attribute: string, hides: string]> = [
  ['table-properties', 'display', 'false'],
  ['drawing-page-properties', 'visibility', 'hidden'],
  ['text-properties', 'display', 'none'],
]

/** Tells which sheets, slides and words are not shown, by themselves or by their style. */
function whatIsHidden(roots: Array<Element | null>): Hides {
  const styles: Styles = new Map()
  const addAll = (root: Element, name: string) => {
    for (const style of allOf(root, name)) {
      const said = SHOWN_BY.flatMap(([properties, property, hides]) => {
        const value = childOf(style, properties)
        const word = value && attribute(value, property)
        return word ? [word === hides] : []
      })
      const isHidden = said.length > 0 ? said.includes(true) : null
      addStyle(styles, attribute(style, 'name'), attribute(style, 'parent-style-name'), isHidden)
    }
  }
  for (const root of roots.filter(root => root !== null)) {
    addAll(root, 'style')
    addAll(root, 'default-style')
  }
  const isMarked = (element: Element | undefined) => element && attribute(element, 'is-hidden') === 'true'
  return element =>
    attribute(element, 'display') === 'none' ||
    isMarked(element) ||
    isMarked(childOf(element, 'hidden-paragraph')) ||
    isHiddenBy(styles, attribute(element, 'style-name'))
}

const isFolded = (element: Element): boolean =>
  ['collapse', 'filter'].includes(attribute(element, 'visibility') ?? '')

function openTable(table: Element, lines: (cell: Element) => string[]): string[] {
  const columns = allOf(table, 'table-column').flatMap(column =>
    Array<boolean>(Math.min(repeats(column, 'columns'), MOST_REPEATS)).fill(!isFolded(column)),
  )
  const rows = allOf(table, 'table-row')
    .filter(row => !isFolded(row))
    .map(row =>
      childrenOf(row)
        .filter(cell => /^(?:covered-)?table-cell$/.test(nameOf(cell)))
        // The empty rest of a sheet is one cell that is repeated thousands of times.
        .flatMap(cell =>
          Array<string>(Math.min(repeats(cell, 'columns'), MOST_REPEATS)).fill(lines(cell).join('\n')),
        )
        .filter((_, at) => columns[at] ?? true),
    )
  return tableLines(rows)
}

/** Text, sheets and slides of LibreOffice and others. */
export function textOfOpenDocument(parts: Parts): string {
  const content = partOf(parts, 'content.xml')!
  const isHidden = whatIsHidden([partOf(parts, 'styles.xml'), content])
  const count = counter()
  const isSheet = Boolean(firstOf(content, 'spreadsheet'))

  const linesOf = (element: Element, level = 0): string[] =>
    childrenOf(element).flatMap(child => {
      if (isHidden(child)) return []
      switch (nameOf(child)) {
        case 'h':
          return [`# ${openText(child, isHidden)}`]
        case 'p':
          return [openText(child, isHidden)]
        case 'list-item': {
          const [first = '', ...rest] = linesOf(child, level)
          return [`${'  '.repeat(level - 1)}- ${first}`, ...rest]
        }
        case 'list':
          return linesOf(child, level + 1)
        case 'table': {
          const lines = openTable(child, cell => linesOf(cell)).map(count)
          return lines.length > 0 && isSheet ? [`# ${attribute(child, 'name') ?? 'Sheet'}`, ...lines] : lines
        }
        case 'tracked-changes':
        case 'annotation':
        case 'notes':
          return []
        default:
          return linesOf(child, level)
      }
    })

  const body = firstOf(content, 'body')
  return body ? linesOf(body).join('\n') : ''
}
