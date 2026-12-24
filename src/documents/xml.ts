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

/**
 * Follows a style to the ones it is built on until one says something. Styles that are built on
 * each other in a circle say nothing.
 */
export function inherited<Said>(
  styles: ReadonlyMap<string, { parent: string | null; said: Said | null }>,
  name: string | null,
): Said | null {
  const seen = new Set<string>()
  for (let at = name; at !== null && !seen.has(at); at = styles.get(at)?.parent ?? null) {
    seen.add(at)
    const said = styles.get(at)?.said ?? null
    if (said !== null) return said
  }
  return null
}

export const firstOf = (element: Element, name: string): Element | undefined => allOf(element, name)[0]
