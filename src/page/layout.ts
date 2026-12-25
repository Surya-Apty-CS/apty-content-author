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

/** Whether a part takes a line for itself with words that do not fill it, as a column over the full width does. */
function takesLine(part: Element | undefined, around: Element, words: Text): boolean {
  if (!part || getComputedStyle(part).display === 'inline') return false
  const lines = rangeOf(words).getClientRects()
  const { paddingLeft, paddingRight } = getComputedStyle(around)
  const room = around.clientWidth - parseFloat(paddingLeft) - parseFloat(paddingRight)
  const { width } = part.getBoundingClientRect()
  // Words in more than one line fill any part that they stand in.
  return lines.length === 1 && width >= room - 1 && width - lines[0]!.width >= COLUMN_GAP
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
  // A long name goes on in the next line. Something else is there in a grid, or when one of the two takes the line.
  if (!isBeside)
    return (
      /grid$/.test(getComputedStyle(shared).display) ||
      takesLine(one[one.indexOf(shared) - 1], shared, before) ||
      takesLine(other[other.indexOf(shared) - 1], shared, after)
    )
  const icons = [...shared.querySelectorAll('svg, img, i')].filter(
    node => isBetween(node) && isRendered(node),
  )
  const inOrder = [left, ...icons.map(icon => icon.getBoundingClientRect()), right].toSorted(
    (a, b) => a.left - b.left,
  )
  return inOrder.some((box, at) => at > 0 && box.left - inOrder[at - 1]!.right >= COLUMN_GAP)
}

/** Whether something is an icon, or a badge or picture with letters in it. It stands beside a name and is no part of it. */
function isOrnament(element: Element): boolean {
  if (element.getAttribute('aria-hidden') === 'true') return true
  const { display, borderTopLeftRadius, borderTopWidth, backgroundColor } = getComputedStyle(element)
  const isSetOff = parseFloat(borderTopWidth) > 0 || !/^(?:transparent|rgba\(.*, 0\))$/.test(backgroundColor)
  return display !== 'inline' && parseFloat(borderTopLeftRadius) > 0 && isSetOff
}

/** Whether a part of a row is a column or a line by itself. A word that is marked in a longer name is not. */
export function standsAlone(part: Element, row: Element): boolean {
  const texts = [...textsIn(row)].filter(text => text.data.trim())
  const isOwn = (text: Text) => contains(part, holderOf(text))
  const isWord = (text: Text): boolean => {
    if (!/[\p{L}\p{N}]/u.test(text.data)) return false
    const around = [...ancestors(holderOf(text), true)]
    return !around
      .slice(
        0,
        around.findIndex(element => contains(element, part)),
      )
      .some(isOrnament)
  }
  const [first, last] = [texts.findIndex(isOwn), texts.findLastIndex(isOwn)]
  if (first < 0) return false
  const before = texts.findLastIndex((text, at) => at < first && isWord(text))
  const after = texts.findIndex((text, at) => at > last && isWord(text))
  // A sign between two names, as in "Smith & Jones", holds them together and is no gap.
  const isParted = (from: number, to: number): boolean =>
    texts.slice(from, to).some((text, at) => areApart(text, texts[from + at + 1]!))
  return (before < 0 || isParted(before, first)) && (after < 0 || isParted(last, after))
}

/** The words that come into view next: those in the height of a view below what each scrolled part shows. */
export function wordsAhead(scrollers: readonly Element[]): Map<Text, string> {
  const found = new Map<Text, string>()
  const views = new Map(
    scrollers.map(scroller => {
      const isPage = scroller === document.scrollingElement
      const from = isPage ? innerHeight : scroller.getBoundingClientRect().bottom
      return [scroller, { from, to: from + scroller.clientHeight }]
    }),
  )
  walk(document, element => {
    for (const node of element.childNodes) {
      if (!(node instanceof Text) || !node.data.trim()) continue
      const { top, height } = rangeOf(node).getBoundingClientRect()
      const isAhead = (around: Element): boolean => {
        const view = views.get(around)
        return view !== undefined && top >= view.from && top < view.to
      }
      if (height > 0 && [...ancestors(element, true)].some(isAhead)) found.set(node, node.data)
    }
  })
  return found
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
