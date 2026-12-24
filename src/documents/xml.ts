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

export const firstOf = (element: Element, name: string): Element | undefined => allOf(element, name)[0]
