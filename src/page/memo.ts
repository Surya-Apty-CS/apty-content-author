const caches: Array<Map<Element, unknown>> = []
let isInOneGo = false
export const isReadInOneGo = (): boolean => isInOneGo

/** Reads the page in one go, without a pause in which it could change, so that what was found once still holds. */
export const inOneGo =
  <A extends unknown[], T>(read: (...given: A) => T) =>
  (...given: A): T => {
    if (isInOneGo) return read(...given)
    isInOneGo = true
    try {
      return read(...given)
    } finally {
      isInOneGo = false
      for (const cache of caches) cache.clear()
    }
  }

/** Finds something once for all controls that have it in common. Again for each of them, a large page takes seconds. */
export function remembering<T>(find: (element: Element) => T): (element: Element) => T {
  const known = new Map<Element, T>()
  caches.push(known)
  return element => {
    if (!isInOneGo) return find(element)
    if (!known.has(element)) known.set(element, find(element))
    return known.get(element)!
  }
}
