/** Where things stand on the screen: what is seen as one name, and whether a list has all of its rows. */
import { isField } from './describe.js'
import { ancestors, contains, holderOf, isRendered, parentOf, textsIn, walk } from './tree.js'

/** Words of one name stand closer together than this, and columns do not. */
const COLUMN_GAP = 16
/** No list leaves this much room between two of its rows. */
const EMPTY = 150

function rangeOf(text: Text): Range {
  const range = document.createRange()
  range.selectNodeContents(text)
  return range
}

/** The box that an element is laid out in. */
function frameOf(element: Element): Element | null {
  for (const outer of ancestors(element)) if (getComputedStyle(outer).display !== 'contents') return outer
  return null
}

/** Whether an element begins and ends a line. In a flexible box or when it floats, its neighbours stand beside it. */
function hasOwnLine(element: Element): boolean {
  const { display, float, position } = getComputedStyle(element)
  if (/^(?:inline|ruby|contents|none)/.test(display)) return false
  if (position === 'absolute' || position === 'fixed') return true
  const outer = frameOf(element)
  const around = outer && getComputedStyle(outer)
  if (around && /flex$/.test(around.display)) return around.flexDirection.startsWith('column')
  return float === 'none' && !(around && /grid$/.test(around.display))
}

/** Whether two pieces of text that follow one another are seen as two things: on two lines, or in two columns. */
function areApart(before: Text, after: Text): boolean {
  const [one, other] = [before, after].map(text => [...ancestors(holderOf(text), true)]) as [
    Element[],
    Element[],
  ]
  const shared = one.find(element => other.includes(element))
  if (!shared) return true
  const boxes = [...one.slice(0, one.indexOf(shared)), ...other.slice(0, other.indexOf(shared))]
  if (boxes.some(hasOwnLine)) return true
  const isBetween = (node: Element) =>
    (before.compareDocumentPosition(node) & Node.DOCUMENT_POSITION_FOLLOWING) > 0 &&
    (after.compareDocumentPosition(node) & Node.DOCUMENT_POSITION_PRECEDING) > 0
  if ([...shared.querySelectorAll('br')].some(node => isBetween(node) && isRendered(node))) return true
  const [left, right] = [[...rangeOf(before).getClientRects()].at(-1), rangeOf(after).getClientRects()[0]]
  if (!left || !right) return false
  const isBeside = left.top < right.bottom && right.top < left.bottom
  // A long name goes on in the next line. Only a grid puts something else there.
  if (!isBeside) return /grid$/.test(getComputedStyle(shared).display)
  return Math.max(right.left - left.right, left.left - right.right) >= COLUMN_GAP
}

/** Whether a part of a row is a column or a line by itself. A word that is marked in a longer name is not. */
export function standsAlone(part: Element, row: Element): boolean {
  const texts = [...textsIn(row)].filter(text => /[\p{L}\p{N}]/u.test(text.data))
  const isOwn = (text: Text) => contains(part, holderOf(text))
  const [first, last] = [texts.findIndex(isOwn), texts.findLastIndex(isOwn)]
  if (first < 0) return false
  const [before, after] = [texts[first - 1], texts[last + 1]]
  return (!before || areApart(before, texts[first]!)) && (!after || areApart(texts[last]!, after))
}

/** Those of some scrolled parts that have text or fields everywhere. A list that draws only some rows leaves gaps. */
export function allDrawn(scrollers: readonly Element[]): Set<Element> {
  const drawn = new Map(scrollers.map(scroller => [scroller, [] as Array<{ from: number; to: number }>]))
  const add = (element: Element, { top, bottom }: DOMRect): void => {
    for (let around: Element | null = element; around && bottom > top; around = parentOf(around)) {
      const stretches = drawn.get(around)
      if (!stretches) continue
      const isPage = around === document.scrollingElement
      const edge = isPage ? 0 : around.getBoundingClientRect().top
      const start = edge - around.scrollTop
      stretches.push({ from: top - start, to: bottom - start })
      // What is scrolled away in here takes no room in the part around it.
      top = Math.max(top, edge)
      bottom = Math.min(bottom, edge + around.clientHeight)
    }
  }
  const { truncated } = walk(document, element => {
    if (isField(element)) add(element, element.getBoundingClientRect())
    else
      for (const node of element.childNodes)
        if (node instanceof Text && node.data.trim()) add(element, rangeOf(node).getBoundingClientRect())
  })
  const isFull = ([scroller, stretches]: [Element, Array<{ from: number; to: number }>]): boolean => {
    let drawnTo = 0
    for (const { from, to } of stretches.toSorted((a, b) => a.from - b.from)) {
      if (from - drawnTo > EMPTY) return false
      drawnTo = Math.max(drawnTo, to)
    }
    return scroller.scrollHeight - drawnTo <= EMPTY
  }
  return new Set(truncated ? scrollers : [...drawn].filter(isFull).map(([scroller]) => scroller))
}
