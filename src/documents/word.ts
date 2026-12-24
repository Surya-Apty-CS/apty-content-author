import { strFromU8, strToU8, zipSync } from 'fflate'
import { textOfHtml } from './html.js'
import type { Parts } from './office.js'
import { attribute, childOf, everyOf, inherited, nameOf, parseXml, writeXml, type Element } from './xml.js'

/** Parts with words of the document. Where they are in the file is for the file to say. */
const WITH_WORDS = new Set(['document', 'footnotes', 'endnotes', 'comments', 'hdr', 'ftr'])

/** Whether these properties hide the words they are for, or null when they do not say. */
function hides(properties: Element | undefined): boolean | null {
  const vanish = childOf(properties, 'vanish')
  return vanish ? !['0', 'false', 'off'].includes(attribute(vanish, 'val') ?? '') : null
}

const styleIn = (properties: Element | undefined, name: string): string | null => {
  const style = childOf(properties, name)
  return style ? attribute(style, 'val') : null
}

type Styles = Map<string, { parent: string | null; said: boolean | null }>

const stylesIn = (root: Element): Styles =>
  new Map(
    everyOf(root, 'style').map(style => [
      attribute(style, 'styleId') ?? '',
      { parent: styleIn(style, 'basedOn'), said: hides(childOf(style, 'rPr')) },
    ]),
  )

/** Takes out the words that Word does not show, so that nobody is steered by what they cannot see. */
function takeOutHidden(root: Element, styles: Styles): void {
  const paragraphs = new Map<Element, string | null>(
    everyOf(root, 'p').map(paragraph => [paragraph, styleIn(childOf(paragraph, 'pPr'), 'pStyle')]),
  )
  const paragraphStyle = (run: Element): string | null => {
    for (let around = run.parentNode; around; around = around.parentNode) {
      const style = paragraphs.get(around as Element)
      if (style !== undefined) return style
    }
    return null
  }
  for (const run of everyOf(root, 'r')) {
    const properties = childOf(run, 'rPr')
    const isHidden =
      hides(properties) ??
      inherited(styles, styleIn(properties, 'rStyle')) ??
      inherited(styles, paragraphStyle(run))
    if (isHidden) run.parentNode?.removeChild(run)
  }
}

/** Word: numbered steps keep their numbers, and a row of a table stays on one line. */
export async function textOfWord(parts: Parts): Promise<string> {
  const { default: mammoth } = await import('mammoth')
  const roots = Object.entries(parts)
    .filter(([path]) => path.endsWith('.xml'))
    .map(([path, data]) => [path, parseXml(strFromU8(data))] as const)
  const styles: Styles = new Map(
    roots.filter(([, root]) => nameOf(root) === 'styles').flatMap(([, root]) => [...stylesIn(root)]),
  )
  // Only what was unpacked within the limit goes on, never the file itself.
  const seen = { ...parts }
  for (const [path, root] of roots) {
    if (!WITH_WORDS.has(nameOf(root))) continue
    takeOutHidden(root, styles)
    seen[path] = strToU8(writeXml(root))
  }
  const buffer = Buffer.from(zipSync(seen, { level: 0 }))
  const convertImage = mammoth.images.imgElement(() => Promise.resolve({ src: '' }))
  const { value } = await mammoth.convertToHtml({ buffer }, { convertImage })
  return textOfHtml(value)
}
