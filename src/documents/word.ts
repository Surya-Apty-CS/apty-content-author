import { strToU8, zipSync } from 'fflate'
import { textOfHtml } from './html.js'
import type { Parts } from './office.js'
import {
  addStyle,
  allOf,
  attribute,
  childrenOf,
  DEFAULT_STYLE,
  everyOf,
  isHiddenBy,
  isMarkedHidden,
  keepWhatIsShown,
  nameOf,
  writeXml,
  type Element,
  type Styles,
} from './xml.js'

/** The two names under which Word's own parts and properties are written. Others only look the same. */
const WORD = new Set([
  'http://schemas.openxmlformats.org/wordprocessingml/2006/main',
  'http://purl.oclc.org/ooxml/wordprocessingml/main',
])
const isWord = ({ namespaceURI }: { namespaceURI: string | null }) => WORD.has(namespaceURI ?? '')

const every = (root: Element, name: string) => everyOf(root, name).filter(isWord)
const within = (parents: Element[], name: string) =>
  parents.flatMap(childrenOf).filter(child => isWord(child) && nameOf(child) === name)

const wordOf = (element: Element | undefined, name: string): string | null =>
  [...(element?.attributes ?? [])].find(found => isWord(found) && found.localName === name)?.value ?? null

const isOn = (value: string | null): boolean => !['0', 'false', 'off'].includes(value ?? '')

/** Whether these properties hide the words they are for, or null when they do not say. */
function hides(properties: Element[]): boolean | null {
  const said = within(properties, 'vanish').map(vanish => isOn(wordOf(vanish, 'val')))
  return said.length > 0 ? said.includes(true) : null
}

function addStyles(root: Element, styles: Styles): void {
  const defaults = within(every(root, 'docDefaults'), 'rPrDefault')
  addStyle(styles, DEFAULT_STYLE, DEFAULT_STYLE, hides(within(defaults, 'rPr')))
  for (const style of every(root, 'style')) {
    const parent = wordOf(within([style], 'basedOn')[0], 'val')
    const isHidden = hides(within([style], 'rPr'))
    addStyle(styles, wordOf(style, 'styleId'), parent, isHidden)
    const isUsual = wordOf(style, 'type') === 'paragraph' && isOn(wordOf(style, 'default') ?? '0')
    if (isUsual) addStyle(styles, DEFAULT_STYLE, parent, isHidden)
  }
}

/** Where a style for all words inside is named. */
const AROUND: ReadonlyArray<[element: string, properties: string, style: string]> = [
  ['p', 'pPr', 'pStyle'],
  ['tbl', 'tblPr', 'tblStyle'],
]

const takeOut = (element: Element): void => void element.parentNode?.removeChild(element)

const SHAPES = ['shape', 'rect', 'roundrect', 'oval', 'group']

/** Text boxes and other objects that are switched off. */
function takeOutHiddenShapes(root: Element): void {
  for (const properties of ['docPr', 'cNvPr'].flatMap(name => everyOf(root, name)))
    if (isMarkedHidden(properties)) takeOut(properties.parentNode as Element)
  for (const shape of SHAPES.flatMap(name => everyOf(root, name)))
    if (/visibility\s*:\s*hidden/i.test(attribute(shape, 'style') ?? '')) takeOut(shape)
}

/** The converter knows the text of a box only where older versions of Word have it. */
function unwrapTextBoxes(root: Element): void {
  for (const drawing of everyOf(root, 'drawing').filter(isWord)) {
    const texts = allOf(drawing, 'txbxContent')
    if (texts.length === 0) continue
    const box = drawing.ownerDocument!.createElementNS(drawing.namespaceURI, 'w:pict')
    for (const text of texts) box.appendChild(text)
    drawing.parentNode?.replaceChild(box, drawing)
  }
}

/** Emojis and arrows, which Word keeps as numbers beside a copy for older versions. */
function writeOutSymbols(root: Element): void {
  for (const symbol of everyOf(root, 'symEx')) {
    const code = Number.parseInt(attribute(symbol, 'char') ?? '', 16)
    const text = symbol.ownerDocument!.createElementNS((symbol.parentNode as Element).namespaceURI, 'w:t')
    text.textContent = code <= 0x10ffff ? String.fromCodePoint(code) : ''
    symbol.parentNode!.replaceChild(text, symbol)
  }
}

/** Takes out the words that Word does not show, so that nobody is steered by what they cannot see. */
function takeOutHidden(root: Element, styles: Styles): void {
  const around = new Map<unknown, string | null>()
  for (const [element, properties, style] of AROUND)
    for (const found of every(root, element))
      around.set(found, wordOf(within(within([found], properties), style)[0], 'val'))

  const isHiddenAround = (run: Element): boolean => {
    for (let node = run.parentNode; node; node = node.parentNode)
      if (around.has(node) && isHiddenBy(styles, around.get(node) ?? null)) return true
    return false
  }
  for (const run of every(root, 'r')) {
    const properties = within([run], 'rPr')
    const style = wordOf(within(properties, 'rStyle')[0], 'val')
    const isHidden =
      hides(properties) ?? ((style !== null && isHiddenBy(styles, style)) || isHiddenAround(run))
    if (isHidden) takeOut(run)
  }
}

/** Leads the converter to the text that Word opens, and to no other. */
function startAt(path: string): string {
  const target = path.replace(/[&<"]/g, sign => `&#${sign.charCodeAt(0)};`)
  return `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="r" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="/${target}"/></Relationships>`
}

function stylesIn(roots: Element[]): Styles {
  const styles: Styles = new Map()
  for (const root of roots) addStyles(root, styles)
  return styles
}

/** Word: numbered steps keep their numbers, and a row of a table stays on one line. */
export async function textOfWord(parts: Parts, path: string): Promise<string> {
  const { default: mammoth } = await import('mammoth')
  // Where the words are is for the file to say. So all parts are cleaned, and nothing else goes on.
  const roots = parts.paths
    .filter(name => /^\s*</.test(parts.text(name)))
    .map(name => [name, parts.parse(name)!] as const)
  const all = roots.map(([, root]) => root)
  const inBoth = stylesIn(all)
  for (const root of all)
    keepWhatIsShown(root, 'word', copy => {
      takeOutHiddenShapes(copy)
      takeOutHidden(copy, inBoth)
    })
  const styles = stylesIn(all)
  const cleaned = roots.map(([name, root]) => {
    takeOutHiddenShapes(root)
    unwrapTextBoxes(root)
    writeOutSymbols(root)
    takeOutHidden(root, styles)
    return [name, strToU8(writeXml(root))] as const
  })
  const files = { ...Object.fromEntries(cleaned), '_rels/.rels': strToU8(startAt(path)) }
  const buffer = Buffer.from(zipSync(files, { level: 0 }))
  const convertImage = mammoth.images.imgElement(() => Promise.resolve({ src: '' }))
  const { value } = await mammoth.convertToHtml({ buffer }, { convertImage })
  return textOfHtml(value)
}
