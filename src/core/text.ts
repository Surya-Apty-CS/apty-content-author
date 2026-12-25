export const squash = (text: string): string => text.replace(/[\s\u00a0]+/g, ' ').trim()

/** Without the characters that show nothing, such as a soft hyphen, or with something else in their place. */
export const legible = (text: string, instead = ''): string =>
  text.replace(/[\p{Default_Ignorable_Code_Point}\p{Cf}]/gu, instead)

/** Lower case, no accents, no punctuation: for comparing labels, never for showing them. */
export const normalise = (text: string): string =>
  squash(
    // A space without a width stands between two words, the others inside one.
    legible(text.replaceAll('\u200b', ' '))
      .normalize('NFKD')
      .replace(/[\u0300-\u036f]/g, '')
      .toLowerCase()
      .replace(/[^\p{L}\p{N}]+/gu, ' '),
  )

const words = (text: string): string[] => normalise(text).split(' ').filter(Boolean)

/** 1 for the same label, 0 for nothing in common. */
export function similarity(wanted: string, found: string): number {
  const a = normalise(wanted)
  const b = normalise(found)
  if (!a || !b) return 0
  if (a === b) return 1
  const left = new Set(words(a))
  const right = new Set(words(b))
  const shared = [...left].filter(word => right.has(word)).length
  if (shared === 0) return a.length > 3 && b.length > 3 && (a.includes(b) || b.includes(a)) ? 0.4 : 0
  const score = (0.9 * 2 * shared) / (left.size + right.size)
  // "Item 6" and "Item 60" share their words and are still different things.
  const numbers = (from: Set<string>) => [...from].filter(word => /\d/.test(word)).join(' ')
  return numbers(left) === numbers(right) ? score : score * 0.4
}

export const escapeRegExp = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

export const clip = (text: string, max: number): string =>
  text.length <= max ? text : `${text.slice(0, max - 1).trimEnd()}…`
