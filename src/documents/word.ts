import { strFromU8, strToU8, zipSync } from 'fflate'
import { textOfHtml } from './html.js'
import type { Parts } from './office.js'
import { allOf, attribute, childrenOf, nameOf, parseXml, writeXml, type Element } from './xml.js'

const child = (element: Element | undefined, name: string): Element | undefined =>
  element && childrenOf(element).find(part => nameOf(part) === name)

const isOn = (element: Element | undefined): boolean =>
  Boolean(element) && !['0', 'false', 'off'].includes(attribute(element!, 'val') ?? '')

/** Takes out the words that Word does not show, so that nobody is steered by what they cannot see. */
function withoutHidden(xml: string, hiddenStyles: ReadonlySet<string>): string {
  const root = parseXml(xml)
  for (const run of allOf(root, 'r')) {
    const properties = child(run, 'rPr')
    const vanish = child(properties, 'vanish')
    const style = child(properties, 'rStyle')
    const isHidden = vanish ? isOn(vanish) : hiddenStyles.has((style && attribute(style, 'val')) ?? '')
    if (isHidden) run.parentNode?.removeChild(run)
  }
  return writeXml(root)
}

function hiddenStylesIn(xml: Uint8Array | undefined): Set<string> {
  const styles = xml ? allOf(parseXml(strFromU8(xml)), 'style') : []
  const hidden = styles.filter(style => isOn(child(child(style, 'rPr'), 'vanish')))
  return new Set(hidden.map(style => attribute(style, 'styleId') ?? ''))
}

/** Word: numbered steps keep their numbers, and a row of a table stays on one line. */
export async function textOfWord(parts: Parts): Promise<string> {
  const { default: mammoth } = await import('mammoth')
  const hidden = hiddenStylesIn(parts['word/styles.xml'])
  const seen = Object.entries(parts).map(([path, data]): [string, Uint8Array] =>
    /^word\/(?:document|footnotes|endnotes)\.xml$/.test(path)
      ? [path, strToU8(withoutHidden(strFromU8(data), hidden))]
      : [path, data],
  )
  // Only what was unpacked within the limit goes on, never the file itself.
  const buffer = Buffer.from(zipSync(Object.fromEntries(seen), { level: 0 }))
  const convertImage = mammoth.images.imgElement(() => Promise.resolve({ src: '' }))
  const { value } = await mammoth.convertToHtml({ buffer }, { convertImage })
  return textOfHtml(value)
}
