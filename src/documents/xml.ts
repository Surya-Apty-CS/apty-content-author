import { DOMParser, XMLSerializer, type Element } from '@xmldom/xmldom'

export type { Element }

export function parseXml(text: string): Element {
  // A broken document throws by itself. Warnings are for whoever wrote the program that made it.
  const root = new DOMParser({
    onError: level => {
      if (level === 'fatalError') throw new Error('This is not a readable document.')
    },
  }).parseFromString(text, 'text/xml').documentElement
  if (!root) throw new Error('This is not a readable document.')
  return root
}

export const writeXml = (root: Element): string => new XMLSerializer().serializeToString(root)

/** Office programs choose the prefixes themselves, so only the name behind it counts. */
export const nameOf = (element: Element): string => element.localName ?? element.nodeName

/** How an Office file says that a picture, a text box or another object is switched off. */
export const isMarkedHidden = (properties: Element | undefined): boolean =>
  ['1', 'true'].includes((properties && attribute(properties, 'hidden')) ?? '')

export function childrenOf(element: Element): Element[] {
  const children: Element[] = []
  for (let node = element.firstChild; node; node = node.nextSibling)
    if (node.nodeType === 1) children.push(node as Element)
  return children
}

export function attribute(element: Element, name: string): string | null {
  for (const { localName, nodeName, value } of element.attributes)
    if ((localName ?? nodeName) === name) return value
  return null
}

/** Every part with this name, at any depth, from top to bottom. */
export const allOf = (element: Element, name: string): Element[] =>
  childrenOf(element).flatMap(child => (nameOf(child) === name ? [child] : allOf(child, name)))

/** The same, and also the ones inside of one another. */
export const everyOf = (element: Element, name: string): Element[] =>
  childrenOf(element).flatMap(child => [...(nameOf(child) === name ? [child] : []), ...everyOf(child, name)])

export const childOf = (element: Element | undefined, name: string): Element | undefined =>
  element && childrenOf(element).find(child => nameOf(child) === name)

/** What Word and PowerPoint know. For anything else, they show the copy for older programs. */
const KNOWN = new Set([
  ...['Shape', 'Group', 'Canvas', 'Ink', 'Drawing'].map(
    part => `http://schemas.microsoft.com/office/word/2010/wordprocessing${part}`,
  ),
  ...[
    'word/2006/wordml',
    'word/2010/wordml',
    'word/2012/wordml',
    'word/2015/wordml/symex',
    'word/2016/wordml/cid',
    'word/2018/wordml',
    'word/2018/wordml/cex',
    'word/2020/wordml/sdtdatahash',
    'word/2023/wordml/word16du',
    'word/2024/wordml/sdtformatlock',
    'drawing/2010/main',
    'drawing/2014/chartex',
    'drawing/2015/9/8/chartex',
    'drawing/2015/10/21/chartex',
    ...[9, 10, 11, 12, 13, 14].map(day => `drawing/2016/5/${day}/chartex`),
    'drawing/2016/ink',
    'drawing/2017/model3d',
    'powerpoint/2010/main',
    'powerpoint/2012/main',
    'powerpoint/2015/09/main',
  ].map(part => `http://schemas.microsoft.com/office/${part}`),
  'urn:schemas-microsoft-com:vml',
])
type Program = 'word' | 'powerpoint'

/** Neither program knows what only the other one has. */
function isKnownTo(program: Program, namespace: string | null): boolean {
  const only = /office\/(word|powerpoint)\//.exec(namespace ?? '')?.[1]
  return KNOWN.has(namespace ?? '') && (only === undefined || only === program)
}

const TWICE = 'AlternateContent'
/** Word writes one of them inside of another at most a few times. Each one more doubles what has to be compared. */
const MOST_NESTED = 8

function nestingOf(element: Element): number {
  let count = 0
  for (let node = element.parentNode; node; node = node.parentNode)
    if (nameOf(node as Element) === TWICE) count++
  return count
}

/**
 * Some content is there twice, the second time for older programs. Only what a person sees today is kept. If the
 * first needs something that is not known here, and the words differ that can be seen, nobody can tell which of
 * them are. Then none is kept. `takeOutHidden` takes out what cannot be seen.
 */
export function keepWhatIsShown(
  root: Element,
  program: Program,
  takeOutHidden: (copy: Element) => void,
): void {
  const seenOf = (way: Element): Element => {
    const copy = way.cloneNode(true) as Element
    takeOutHidden(copy)
    return copy
  }
  const wordsOf = (way: Element | undefined): string => (way?.textContent ?? '').replace(/\s+/g, '')
  // From the innermost one outwards, so that nothing is there twice any more in what is compared.
  for (const both of everyOf(root, TWICE).toReversed()) {
    if (nestingOf(both) > MOST_NESTED) throw new Error('This is not a readable document.')
    const isKnown = (choice: Element) => {
      const needs = (attribute(choice, 'Requires') ?? '').split(/\s+/).filter(Boolean)
      return needs.length > 0 && needs.every(prefix => isKnownTo(program, choice.lookupNamespaceURI(prefix)))
    }
    const choices = childrenOf(both).filter(way => nameOf(way) === 'Choice')
    let shown = choices.find(isKnown)
    if (!shown) {
      const fallback = childOf(both, 'Fallback')
      const older = fallback && seenOf(fallback)
      if (choices.every(choice => wordsOf(seenOf(choice)) === wordsOf(older))) shown = older
    }
    for (const part of shown ? childrenOf(shown) : []) both.parentNode?.insertBefore(part, both)
    both.parentNode?.removeChild(both)
  }
}

/** What styles say about hiding, by name. A name can be there more than once, and then each of them counts. */
export type Styles = Map<string, Array<{ parent: string | null; isHidden: boolean | null }>>

/** The name for what counts where no style is named, and where a style is built on no other. */
export const DEFAULT_STYLE = ''

export function addStyle(
  styles: Styles,
  name: string | null,
  parent: string | null,
  isHidden: boolean | null,
): void {
  const key = name ?? DEFAULT_STYLE
  styles.set(key, [...(styles.get(key) ?? []), { parent, isHidden }])
}

/** Whether a style hides its words, or one it is built on does. In doubt it does. */
export function isHiddenBy(styles: Styles, name: string | null, seen = new Set<string>()): boolean {
  const key = name !== null && styles.has(name) ? name : DEFAULT_STYLE
  if (seen.has(key)) return false
  seen.add(key)
  return (styles.get(key) ?? []).some(({ parent, isHidden }) => isHidden ?? isHiddenBy(styles, parent, seen))
}

export const firstOf = (element: Element, name: string): Element | undefined => allOf(element, name)[0]
