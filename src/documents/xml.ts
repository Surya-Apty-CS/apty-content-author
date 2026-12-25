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

/** What Office programs of today know, so that they show it and not the copy for older ones. */
const KNOWN = /^(?:http:\/\/schemas\.(?:microsoft\.com|openxmlformats\.org)\/|urn:schemas-microsoft-com:)/

/** Some content is there twice, the second time for older programs. Only what a person sees today is kept. */
export function keepWhatIsShown(root: Element): void {
  for (const both of everyOf(root, 'AlternateContent')) {
    const isKnown = (choice: Element) =>
      (attribute(choice, 'Requires') ?? '')
        .split(/\s+/)
        .filter(Boolean)
        .every(prefix => KNOWN.test(choice.lookupNamespaceURI(prefix) ?? ''))
    const ways = childrenOf(both)
    const shown =
      ways.find(way => nameOf(way) === 'Choice' && isKnown(way)) ??
      ways.find(way => nameOf(way) === 'Fallback')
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
