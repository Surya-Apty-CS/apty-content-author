/** Reads across shadow boundaries: what the user sees, not what `querySelectorAll` sees. */

export type Root = Document | ShadowRoot

const closedRoots = new WeakMap<Element, ShadowRoot>()
const rootListeners = new Set<(root: ShadowRoot) => void>()

export const onShadowRoot = (listener: (root: ShadowRoot) => void): void => {
  rootListeners.add(listener)
}

/** Remembers closed roots as they are made. The application gets exactly what it asked for. */
export function rememberClosedRoots(): void {
  const original = Element.prototype.attachShadow
  Element.prototype.attachShadow = function attachShadow(this: Element, init: ShadowRootInit): ShadowRoot {
    const root = original.call(this, init)
    if (init.mode === 'closed') closedRoots.set(this, root)
    for (const listener of rootListeners) listener(root)
    return root
  }
}

export const shadowOf = (element: Element): ShadowRoot | null =>
  element.shadowRoot ?? closedRoots.get(element) ?? null

export const isClosedHost = (element: Element): boolean => !element.shadowRoot && closedRoots.has(element)

/** The element around this one on screen: its slot, its parent, or the host of its shadow root. */
export function parentOf(element: Element): Element | null {
  const slot = element.assignedSlot
  if (slot) return slot
  if (element.parentElement) return element.parentElement
  const root = element.getRootNode()
  return root instanceof ShadowRoot ? root.host : null
}

export function* ancestors(element: Element, includeSelf = false): Generator<Element> {
  let current: Element | null = includeSelf ? element : parentOf(element)
  while (current) {
    yield current
    current = parentOf(current)
  }
}

export function contains(outer: Element, inner: Element | null): boolean {
  for (let current = inner; current; current = parentOf(current)) if (current === outer) return true
  return false
}

export function closest(element: Element, selector: string): Element | null {
  for (const candidate of ancestors(element, true)) if (candidate.matches(selector)) return candidate
  return null
}

export const isOurs = (element: Element): boolean => element.localName.startsWith('apty-')

const NOT_CONTENT = new Set(['SCRIPT', 'STYLE', 'TEMPLATE', 'NOSCRIPT', 'HEAD', 'META', 'LINK'])

export interface WalkResult {
  visited: number
  shadowRoots: number
  closedRoots: number
  truncated: boolean
}

/** Every element of the page and of every shadow root, in document order. */
export function walk(root: Root, visit: (element: Element) => void, limit = 40_000): WalkResult {
  const result: WalkResult = { visited: 0, shadowRoots: 0, closedRoots: 0, truncated: false }
  const enter = (scope: Root): void => {
    const walker = document.createTreeWalker(scope, NodeFilter.SHOW_ELEMENT, node =>
      NOT_CONTENT.has((node as Element).tagName) || isOurs(node as Element)
        ? NodeFilter.FILTER_REJECT
        : NodeFilter.FILTER_ACCEPT,
    )
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      if (++result.visited > limit) {
        result.truncated = true
        return
      }
      const element = node as Element
      visit(element)
      const shadow = shadowOf(element)
      if (shadow) {
        result.shadowRoots++
        if (isClosedHost(element)) result.closedRoots++
        enter(shadow)
        if (result.truncated) return
      }
    }
  }
  enter(root)
  return result
}

/** The root itself and every shadow root in it, open or closed. */
export function* rootsOf(root: Root): Generator<Root> {
  yield root
  for (const host of root.querySelectorAll('*')) {
    const shadow = shadowOf(host)
    if (shadow && !isOurs(host)) yield* rootsOf(shadow)
  }
}

/** Searches every root. Pass `roots` to search for several things without looking for the roots each time. */
export function queryDeep(
  selectors: readonly string[],
  counts: (element: Element) => boolean = () => true,
  roots: Iterable<Root> = rootsOf(document),
): Element | null {
  if (selectors.length === 0) return null
  for (const root of roots) {
    for (const selector of selectors) {
      for (const found of safeQuery(root, selector)) {
        if (!isOurs(found) && counts(found)) return found
      }
    }
  }
  return null
}

export function safeQuery(root: Document | ShadowRoot | Element, selector: string): Element[] {
  try {
    return [...root.querySelectorAll(selector)]
  } catch {
    return []
  }
}

/** Apty's own test for "on screen": styles only, so a covered or scrolled-away element still counts. */
export const isRendered = (element: Element): boolean =>
  typeof element.checkVisibility === 'function'
    ? element.checkVisibility({
        visibilityProperty: true,
        checkVisibilityCSS: true,
      } as CheckVisibilityOptions)
    : element.getClientRects().length > 0

/** Some applications only make their loading sign transparent when they are done. */
export const isOpaque = (element: Element): boolean =>
  isRendered(element) &&
  (typeof element.checkVisibility !== 'function' ||
    element.checkVisibility({ opacityProperty: true } as CheckVisibilityOptions))

/** Whether the words in an element are seen. A box with `display: contents` is not drawn itself, but they are. */
export function isSeen(element: Element): boolean {
  if (isRendered(element)) return true
  const { display, visibility } = getComputedStyle(element)
  const outer = display === 'contents' && visibility === 'visible' ? parentOf(element) : null
  if (!outer || getComputedStyle(outer).contentVisibility === 'hidden') return false
  return (element.localName === 'summary' || !outer.matches('details:not([open])')) && isSeen(outer)
}

const FIELD = 'input, select, textarea, [contenteditable=""], [contenteditable="true"]'

export interface TextOptions {
  skip?: (element: Element) => boolean
  limit?: number
}

/** The text a user reads in an element, following slots. What people typed or chose is left out. */
export function visibleText(element: Element, { skip, limit = 400 }: TextOptions = {}): string {
  const parts: string[] = []
  let length = 0
  const read = (node: Node): void => {
    if (length > limit) return
    if (node instanceof Text) {
      parts.push(node.data)
      length += node.data.length
      return
    }
    if (!(node instanceof Element)) return
    if (NOT_CONTENT.has(node.tagName) || node.matches(FIELD) || (node !== element && skip?.(node))) return
    if (node !== element && !isSeen(node) && node.localName !== 'slot') return
    parts.push(' ')
    const shadow = shadowOf(node)
    if (shadow) shadow.childNodes.forEach(read)
    else if (node instanceof HTMLSlotElement) {
      const assigned = node.assignedNodes()
      ;(assigned.length > 0 ? assigned : [...node.childNodes]).forEach(read)
    } else node.childNodes.forEach(read)
    parts.push(' ')
  }
  read(element)
  return parts.join('').replace(/\s+/g, ' ').trim().slice(0, limit)
}

export const holderOf = (text: Text): Element =>
  text.assignedSlot ?? text.parentElement ?? (text.getRootNode() as ShadowRoot).host

/** Texts for screen readers stand in a box of one pixel. */
function isSqueezed(element: Element): boolean {
  const { width, height } = element.getBoundingClientRect()
  if (width > 1 && height > 1) return false
  const { display, overflow } = getComputedStyle(element)
  return display !== 'contents' && overflow !== 'visible'
}

/** What is drawn in an element: in its shadow root, or put into it as a slot. */
export function drawnIn(element: Element): Node[] {
  const assigned = element instanceof HTMLSlotElement ? element.assignedNodes() : []
  return assigned.length > 0 ? assigned : [...(shadowOf(element) ?? element).childNodes]
}

/** The pieces of text that are seen in an element, from first to last. */
export function* textsIn(element: Element): Generator<Text> {
  if (NOT_CONTENT.has(element.tagName) || element.matches(FIELD)) return
  if (element.localName !== 'slot' && (!isSeen(element) || isSqueezed(element))) return
  for (const node of drawnIn(element)) {
    if (node instanceof Text) yield node
    else if (node instanceof Element) yield* textsIn(node)
  }
}

/** What is at this point of the window, inside every component around it. */
export function deepestAt(x: number, y: number): Element | null {
  let found = document.elementFromPoint(x, y)
  for (;;) {
    const shadow = found ? shadowOf(found) : null
    const inner: Element | null = shadow ? shadow.elementFromPoint(x, y) : null
    if (!inner || inner === found) return found
    found = inner
  }
}
