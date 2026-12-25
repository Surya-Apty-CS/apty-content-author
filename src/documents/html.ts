import { parse, type DefaultTreeAdapterMap } from 'parse5'
import { tableLines } from './lines.js'

type Node = DefaultTreeAdapterMap['node']
type Element = DefaultTreeAdapterMap['element']

const LEFT_OUT = new Set(['head', 'script', 'style', 'template', 'noscript', 'svg', 'object', 'iframe'])
const BLOCKS = new Set(
  'address article aside blockquote body caption dd details div dl dt fieldset figure footer form h1 h2 h3 h4 h5 h6 header hr li main nav ol p pre section summary table ul'.split(
    ' ',
  ),
)
const HEADING = /^h([1-6])$/

const isElement = (node: Node): node is Element => 'tagName' in node
const childrenOf = (node: Node): Node[] => ('childNodes' in node ? node.childNodes : [])
const attribute = ({ attrs }: Element, name: string): string | undefined =>
  attrs.find(({ name: other }) => other === name)?.value

/** Whoever reads the document in a browser does not see it, so it must not steer anything here either. */
const isHidden = (element: Element): boolean =>
  attribute(element, 'hidden') !== undefined ||
  /display\s*:\s*none|visibility\s*:\s*hidden/i.test(attribute(element, 'style') ?? '')

/** All parts with one of these names, without going into tables inside of them. */
function within(node: Node, names: readonly string[]): Element[] {
  return childrenOf(node).flatMap(child => {
    if (!isElement(child) || isHidden(child)) return []
    if (names.includes(child.tagName)) return [child]
    return child.tagName === 'table' ? [] : within(child, names)
  })
}

interface List {
  /** Null for a list with dots. */
  number: number | null
}

/** The text of a page the way a person reads it: numbered steps keep their numbers, and a row stays one line. */
export function textOfHtml(html: string): string {
  let text = ''
  /** The last sign of the text. To look for it in the text itself takes longer the longer the text is. */
  let last = ''
  const write = (more: string): void => {
    text += more
    last = more.at(-1) ?? last
  }
  const lists: List[] = []
  /** Where the sign of a list entry ends. Its text belongs on the same line, even in a paragraph of its own. */
  let markEnd = -1
  const newLine = (): void => {
    if (text && last !== '\n' && text.length !== markEnd) write('\n')
  }

  const read = (node: Node): void => {
    if (node.nodeName === '#text') {
      const { value } = node as DefaultTreeAdapterMap['textNode']
      const words = value.replace(/\s+/g, ' ')
      return write(last === '\n' || last === ' ' ? words.trimStart() : words)
    }
    if (!isElement(node)) return childrenOf(node).forEach(read)
    const { tagName } = node
    if (LEFT_OUT.has(tagName) || isHidden(node)) return
    if (tagName === 'br') return write('\n')
    if (tagName === 'table') {
      newLine()
      const rows = within(node, ['tr']).map(row => within(row, ['td', 'th']).map(textOfPart))
      return write(`${tableLines(rows).join('\n')}\n`)
    }
    const isBlock = BLOCKS.has(tagName)
    if (isBlock) newLine()
    if (tagName === 'ol' || tagName === 'ul') {
      const start = Number(attribute(node, 'start') ?? 1)
      lists.push({ number: tagName === 'ol' ? start : null })
      childrenOf(node).forEach(read)
      lists.pop()
      return newLine()
    }
    const [, level] = HEADING.exec(tagName) ?? []
    if (level) write(`${'#'.repeat(Number(level))} `)
    if (tagName === 'li') {
      const list = lists.at(-1)
      write('  '.repeat(Math.max(0, lists.length - 1)))
      write(list?.number ? `${list.number++}. ` : '- ')
      markEnd = text.length
    }
    childrenOf(node).forEach(read)
    if (isBlock) newLine()
  }

  const textOfPart = (part: Element): string => {
    const before = { text, last }
    const outside = lists.splice(0)
    text = last = ''
    childrenOf(part).forEach(read)
    const inside = text
    ;({ text, last } = before)
    lists.push(...outside)
    return inside
  }

  read(parse(html))
  return text
}
