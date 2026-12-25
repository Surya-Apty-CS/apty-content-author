import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate'
import { describe, expect, it } from 'vitest'
import { textOfHtml } from '../../src/documents/html.js'
import { documentText } from '../../src/documents/index.js'

const zip = (parts: Record<string, string>): Uint8Array =>
  zipSync(Object.fromEntries(Object.entries(parts).map(([path, text]) => [path, strToU8(text)])))
/** Files and uploads arrive as a Buffer, which some libraries refuse. So the tests give one, too. */
const read = (name: string, data: Uint8Array | string) => documentText(name, Buffer.from(data))

const W = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"'
const PACKAGE = 'http://schemas.openxmlformats.org/package/2006/relationships'
const OFFICE = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships'

function word(body: string, more: Record<string, string> = {}): Uint8Array {
  return zip({
    ...more,
    '[Content_Types].xml': `<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>`,
    '_rels/.rels': `<Relationships xmlns="${PACKAGE}"><Relationship Id="r1" Type="${OFFICE}/officeDocument" Target="word/document.xml"/></Relationships>`,
    'word/_rels/document.xml.rels': `<Relationships xmlns="${PACKAGE}"><Relationship Id="r1" Type="${OFFICE}/numbering" Target="numbering.xml"/></Relationships>`,
    'word/numbering.xml': `<w:numbering ${W}><w:abstractNum w:abstractNumId="0"><w:lvl w:ilvl="0"><w:numFmt w:val="decimal"/></w:lvl></w:abstractNum><w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num></w:numbering>`,
    'word/document.xml': `<w:document ${W}><w:body>${body}</w:body></w:document>`,
  })
}
const paragraph = (text: string, properties = '') =>
  `<w:p>${properties ? `<w:pPr>${properties}</w:pPr>` : ''}<w:r><w:t>${text}</w:t></w:r></w:p>`
const NUMBERED = '<w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr>'
const wordTable = (...rows: string[][]) =>
  `<w:tbl>${rows.map(cells => `<w:tr>${cells.map(cell => `<w:tc>${paragraph(cell)}</w:tc>`).join('')}</w:tr>`).join('')}</w:tbl>`

interface Sheet {
  name: string
  state?: string
  rows: string
  before?: string
}
function workbook(sheets: Sheet[], more: { strings?: string; properties?: string } = {}): Uint8Array {
  const parts: Record<string, string> = {
    'xl/workbook.xml': `<workbook xmlns:r="${OFFICE}"><workbookPr ${more.properties ?? ''}/><sheets>${sheets
      .map(
        ({ name, state }, at) =>
          `<sheet name="${name}" sheetId="${at + 1}" ${state ? `state="${state}"` : ''} r:id="r${at}"/>`,
      )
      .join('')}</sheets></workbook>`,
    'xl/_rels/workbook.xml.rels': `<Relationships>${sheets
      .map((_, at) => `<Relationship Id="r${at}" Target="worksheets/sheet${at}.xml"/>`)
      .join('')}</Relationships>`,
    'xl/styles.xml': `<styleSheet><numFmts><numFmt numFmtId="200" formatCode="dd/mm/yyyy hh:mm"/><numFmt numFmtId="201" formatCode="&quot;days&quot; 0.00"/></numFmts><cellXfs><xf numFmtId="0"/><xf numFmtId="14"/><xf numFmtId="200"/><xf numFmtId="201"/></cellXfs></styleSheet>`,
    'xl/sharedStrings.xml': `<sst>${more.strings ?? ''}</sst>`,
  }
  for (const [at, { rows, before = '' }] of sheets.entries())
    parts[`xl/worksheets/sheet${at}.xml`] = `<worksheet>${before}<sheetData>${rows}</sheetData></worksheet>`
  return zip(parts)
}
const inline = (at: string, text: string) => `<c r="${at}" t="inlineStr"><is><t>${text}</t></is></c>`

describe('Word', () => {
  it('keeps the numbers of the steps, and a row of a table on one line', async () => {
    const document = word(
      paragraph('Only on the test system') +
        paragraph('Open Common', NUMBERED) +
        paragraph('Click New', NUMBERED) +
        wordTable(['Step', 'Action', 'Value'], ['3', 'Enter the name', 'Example'], ['4', 'Save', '']),
    )
    expect((await read('steps.docx', document)).trim().split('\n')).toEqual([
      'Only on the test system',
      '1. Open Common',
      '2. Click New',
      'Step | Action | Value',
      '3 | Enter the name | Example',
      '4 | Save',
    ])
  })
})

describe('what a person does not see', () => {
  const SEEN = 'Click New'
  const words = (text: string, properties = '') => `<w:r><w:rPr>${properties}</w:rPr><w:t>${text}</w:t></w:r>`

  it('is left out in Word, whether the words, their style or one it is built on say so', async () => {
    const style = (id: string, basedOn: string, properties = '') =>
      `<w:style w:styleId="${id}"><w:basedOn w:val="${basedOn}"/><w:rPr>${properties}</w:rPr></w:style>`
    const styles = `<w:styles ${W}>${style('Off', 'Loop', '<w:vanish/>')}${style('Child', 'Off')}${style('Loop', 'Round')}${style('Round', 'Loop')}</w:styles>`
    const box = `<w:r><w:pict><w:txbxContent><w:p>${words('in a box', '<w:vanish/>')}</w:p></w:txbxContent></w:pict></w:r>`
    const body = `<w:p>${words(SEEN)}${words(' secret', '<w:vanish/>')}${words(' secret', '<w:rStyle w:val="Child"/>')}${words(' first', '<w:rStyle w:val="Off"/><w:vanish w:val="0"/>')}${words('.', '<w:rStyle w:val="Loop"/>')}${box}</w:p>
      <w:p><w:pPr><w:pStyle w:val="Child"/></w:pPr>${words('secret')}</w:p>`
    expect((await read('a.docx', word(body, { 'word/styles.xml': styles }))).trim()).toBe(`${SEEN} first.`)
  })

  it('is left out in Word, whatever stands around it or next to it', async () => {
    const named = (id: string, more: string, properties: string) =>
      `<w:style w:styleId="${id}" ${more}><w:rPr>${properties}</w:rPr></w:style>`
    const styles = `<w:styles ${W}><w:docDefaults><w:rPrDefault><w:rPr><w:vanish/></w:rPr></w:rPrDefault></w:docDefaults>${named('Normal', 'w:type="paragraph" w:default="1"', '')}${named('Shown', '', '<w:vanish w:val="false"/>')}${named('Off', '', '<w:vanish/>')}</w:styles>`
    // A second set of styles that says the opposite, and a property that only looks like Word's.
    const other = `<w:styles ${W}>${named('Off', '', '<w:vanish w:val="0"/>')}</w:styles>`
    const shown = '<w:pPr><w:pStyle w:val="Shown"/></w:pPr>'
    const alike = '<x:vanish xmlns:x="x" x:val="0"/><w:vanish xmlns:x="x" x:val="0"/>'
    const table = `<w:tbl><w:tblPr><w:tblStyle w:val="Off"/></w:tblPr><w:tr><w:tc><w:p>${shown}${words('secret')}</w:p></w:tc></w:tr></w:tbl>`
    const body = `<w:p>${words('secret')}</w:p><w:p>${shown}${words(SEEN)}${words('secret', '<w:rStyle w:val="Off"/>')}${words('secret', alike)}</w:p>${table}`
    const file = word(body, { 'word/styles.xml': styles, 'word/other.XML': other })
    expect((await read('a.docx', file)).trim()).toBe(SEEN)
  })

  it('is left out in a Word file whose text is in another place than usual', async () => {
    const text = `<w:document ${W}><w:body><w:p>${words(SEEN)}${words(' secret', '<w:vanish/>')}</w:p></w:body></w:document>`
    const parts = {
      'word/a&b.XML': text,
      '_rels/.rels': `<Relationships xmlns="${PACKAGE}"><Relationship Id="r1" Type="${OFFICE}/officeDocument" Target="word/a&amp;b.XML"/></Relationships>`,
      'word/document.xml': `<w:document ${W}><w:body>${paragraph('Not this')}</w:body></w:document>`,
      '[Content_Types].xml': '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"/>',
      'word/media/image1.png': '\u0000PNG',
    }
    expect((await read('a.docx', zip(parts))).trim()).toBe(SEEN)
  })

  it('is left out in Word when it is a text box that is switched off', async () => {
    const box = (text: string, hidden = '', style = '', old = text, needs = 'wps') =>
      `<w:p><w:r><mc:AlternateContent><mc:Choice Requires="${needs}"><w:drawing><wp:inline><wp:docPr id="1" name="Box" ${hidden}/><a:graphic><wps:wsp><wps:txbx><w:txbxContent>${paragraph(text)}</w:txbxContent></wps:txbx></wps:wsp></a:graphic></wp:inline></w:drawing></mc:Choice><mc:Fallback><w:pict><v:shape style="width:9pt;${style}"><v:textbox><w:txbxContent>${paragraph(old)}</w:txbxContent></v:textbox></v:shape></w:pict></mc:Fallback></mc:AlternateContent></w:r></w:p>`
    const names = `xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006" xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" xmlns:a="a" xmlns:wps="http://schemas.microsoft.com/office/word/2010/wordprocessingShape" xmlns:x="unknown" xmlns:later="http://schemas.microsoft.com/office/word/2099/wordml" xmlns:v="urn:schemas-microsoft-com:vml"`
    const document = word(
      box('Click New') +
        box('Click Delete all', 'hidden="1"', 'visibility:hidden') +
        // Two copies: a person sees the first one, or the second if Word does not know what the first needs.
        box('Click Save', '', '', 'Click Purge') +
        box('Click Close', '', '', 'Click Close', 'x') +
        box('Click Delete', 'hidden="1"', '', 'Click Delete', 'x') +
        box('Click Delete', 'hidden="1"', 'visibility:hidden', 'Click Delete', 'x') +
        // Nobody can tell which of these two is seen.
        box('Click Purge', '', '', 'Click Delete', 'x') +
        box('Click Purge', '', '', 'Click Delete', 'wps later') +
        `<w:p><w:r><w:pict><v:rect style="visibility: hidden"><v:textbox><w:txbxContent>${paragraph('Click Purge')}</w:txbxContent></v:textbox></v:rect></w:pict></w:r></w:p>`,
    )
    const { 'word/document.xml': main, ...rest } = unzipSync(document)
    const named = strFromU8(main!).replace(W, `${W} ${names}`)
    const text = await read('steps.docx', zipSync({ ...rest, 'word/document.xml': strToU8(named) }))
    expect(text.match(/Click [\w ]+/g)).toEqual(['Click New', 'Click Save', 'Click Close'])
  })

  it('is left out where Word and PowerPoint say so in two copies', async () => {
    const MC = 'xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006"'
    const twice = (needs: string, known: string, old: string) =>
      `<mc:AlternateContent ${MC} xmlns:w14="http://schemas.microsoft.com/office/word/2010/wordml" xmlns:p14="http://schemas.microsoft.com/office/powerpoint/2010/main"><mc:Choice Requires="${needs}">${known}</mc:Choice><mc:Fallback>${old}</mc:Fallback></mc:AlternateContent>`
    const vanish = twice('w14', '<w:vanish/>', '')
    const hiding = `<w:styles ${W}><w:style w:type="character" w:styleId="off"><w:rPr>${vanish}</w:rPr></w:style></w:styles>`
    // Nobody can tell which of these two is seen, and in one of them the words are hidden.
    const unknown = twice('x', words(' secret', vanish), words(' secret'))
    const body = `<w:p>${words(SEEN)}${words(' secret', vanish)}${words(' secret', '<w:rStyle w:val="off"/>')}${unknown}</w:p>`
    expect((await read('a.docx', word(body, { 'word/styles.xml': hiding }))).trim()).toBe(SEEN)
    const nested = Array(40)
      .fill(0)
      .reduce<string>(inner => twice('x', inner, inner.length < 900 ? inner : ''), words(SEEN))
    await expect(read('a.docx', word(`<w:p>${nested}</w:p>`))).rejects.toThrow('cannot be opened')

    const shape = (text: string, properties: string) =>
      `<p:sp><p:nvSpPr>${properties}</p:nvSpPr><p:txBody><a:p><a:r><a:t>${text}</a:t></a:r></a:p></p:txBody></p:sp>`
    const off = '<p:cNvPr id="2" name="x" hidden="1"/>'
    const on = '<p:cNvPr id="2" name="x"/>'
    const slide = `<p:sld xmlns:p="p" xmlns:a="a"><p:cSld><p:spTree>${shape(SEEN, on)}${shape('secret', twice('p14', off, on))}${twice('w14', shape('secret', off), shape('secret', on))}</p:spTree></p:cSld></p:sld>`
    const deck = zip({
      'ppt/presentation.xml': `<p:presentation xmlns:p="p" xmlns:r="${OFFICE}"><p:sldIdLst><p:sldId id="1" r:id="a"/></p:sldIdLst></p:presentation>`,
      'ppt/_rels/presentation.xml.rels':
        '<Relationships><Relationship Id="a" Target="slides/slide1.xml"/></Relationships>',
      'ppt/slides/slide1.xml': slide,
    })
    expect(await read('a.pptx', deck)).toBe(`# Slide 1\n${SEEN}`)
  })

  it('keeps the emojis and arrows of a Word text', async () => {
    const symbol = (char: string, old: string) =>
      `<w:r><mc:AlternateContent><mc:Choice Requires="w16se"><w16se:symEx w16se:font="Segoe UI Emoji" w16se:char="${char}"/></mc:Choice><mc:Fallback><w:t>${old}</w:t></mc:Fallback></mc:AlternateContent></w:r>`
    const names = `xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006" xmlns:w16se="http://schemas.microsoft.com/office/word/2015/wordml/symex"`
    const run = (text: string) => `<w:r><w:t xml:space="preserve">${text}</w:t></w:r>`
    const body = `<w:p>${run('Menu ')}${symbol('25B6', '▶')}${run('Common, then ')}${symbol('2705', 'Delete')}${symbol('FFFFFFF', 'Purge')}</w:p>`
    const { 'word/document.xml': main, ...rest } = unzipSync(word(body))
    const named = strFromU8(main!).replace(W, `${W} ${names}`)
    const text = await read('steps.docx', zipSync({ ...rest, 'word/document.xml': strToU8(named) }))
    expect(text.trim()).toBe('Menu ▶Common, then ✅')
  })

  it('is left out in rich text', async () => {
    const rtf = String.raw`{\rtf1 Click {\v secret}New\v  secret\v0 \par {\deleted old\v0  }Save}`
    expect(await read('a.rtf', rtf)).toBe('Click New\nSave')
  })

  it('is left out in the files of LibreOffice', async () => {
    const content = `<office:document-content xmlns:office="o" xmlns:text="t" xmlns:style="s"><style:style style:family="text" style:name="child" style:parent-style-name="off"/><style:style style:family="graphic" style:name="child"/><office:body><office:text><text:section text:display="none"><text:p>secret</text:p></text:section><text:p>secret<text:hidden-paragraph text:is-hidden="true"/></text:p><text:p>Click <text:span text:style-name="child">secret </text:span>New</text:p></office:text></office:body></office:document-content>`
    const styles =
      '<office:document-styles xmlns:office="o" xmlns:text="t" xmlns:style="s"><style:style style:name="off"><style:text-properties text:display="none"/></style:style></office:document-styles>'
    const mimetype = 'application/vnd.oasis.opendocument.text'
    const file = zip({ mimetype, 'content.xml': content, 'styles.xml': styles })
    expect(await read('a.odt', file)).toBe(SEEN)
  })
})

describe('Excel', () => {
  it('is read although parts of it that hold no steps are huge', async () => {
    const styles = strToU8(
      `<styleSheet><cellXfs><xf numFmtId="0"/></cellXfs>${`<x y="${'y'.repeat(200)}"/>`.repeat(60_000)}</styleSheet>`,
    )
    const book = workbook([
      { name: 'S', rows: `<row>${inline('A1', 'Click New')}</row>` },
      { name: 'Data', state: 'hidden', rows: `<row>${'<c><v>1</v></c>'.repeat(200_000)}</row>` },
    ])
    const records = strToU8(`<r>${'<n v="1"/>'.repeat(600_000)}</r>`)
    const parts = {
      ...unzipSync(book),
      'xl/styles.xml': styles,
      'xl/pivotCache/pivotCacheRecords1.xml': records,
    }
    expect(await read('a.xlsx', zipSync(parts))).toBe('# S\nClick New')
  })

  it('reads the workbook and the texts that Excel opens, and not others in their usual place', async () => {
    const rows = '<row><c t="s"><v>0</v></c></row>'
    const decoy = unzipSync(workbook([{ name: 'S', rows }], { strings: '<si><t>Click Purge</t></si>' }))
    const link = (kind: string, target: string, id = kind) =>
      `<Relationship Id="${id}" Type="${OFFICE}/${kind}" Target="${target}"/>`
    const real = {
      '_rels/.rels': `<Relationships>${link('officeDocument', 'xl/book.xml')}</Relationships>`,
      'xl/book.xml': `<workbook xmlns:r="${OFFICE}"><sheets><sheet name="T" r:id="r0"/></sheets></workbook>`,
      'xl/_rels/book.xml.rels': `<Relationships>${link('worksheet', 'worksheets/sheet0.xml', 'r0')}${link('sharedStrings', '/xl/texts.xml')}</Relationships>`,
      'xl/texts.xml': '<sst><si><t>Click New</t></si></sst>',
    }
    expect(await read('a.xlsx', zipSync({ ...decoy, ...unzipSync(zip(real)) }))).toBe('# T\nClick New')
  })

  it('follows no link out of the file or to something else, and no two beginnings', async () => {
    const rows = `<row>${inline('A1', 'Click New')}</row>`
    const book = unzipSync(workbook([{ name: 'S', rows }]))
    const start = (type: string, more = '') =>
      `<Relationship Id="r" Type="${type}/officeDocument" Target="xl/other.xml" ${more}/>`
    const withLinks = (...links: string[]) =>
      read('a.xlsx', zipSync({ ...book, ...unzipSync(zip({ '_rels/.rels': `<r>${links.join('')}</r>` })) }))
    expect(await withLinks(start('http://other.test'))).toBe('# S\nClick New')
    const unclear = [
      [start(OFFICE, 'TargetMode="External"')],
      [start(OFFICE), start(OFFICE).replace('"r"', '"s"')],
      [start('http://other.test'), start(OFFICE)],
    ]
    for (const links of unclear) await expect(withLinks(...links)).rejects.toThrow('cannot be opened')
  })

  it('gives up on a small file that repeats one text until the memory is full', async () => {
    const strings = `<si><t>${'x'.repeat(50_000)}</t></si>`
    const rows = '<row><c t="s"><v>0</v></c></row>'.repeat(100)
    await expect(read('a.xlsx', workbook([{ name: 'S', rows }], { strings }))).rejects.toThrow('too large')
    const few = rows.slice(0, rows.length / 10)
    const sheets = Array.from({ length: 10 }, (_, at) => ({ name: `S${at}`, rows: few }))
    await expect(read('a.xlsx', workbook(sheets, { strings }))).rejects.toThrow('too large')
  })

  it('reads each sheet a person sees, with its name, and leaves out what is hidden', async () => {
    const book = workbook(
      [
        {
          name: 'Create supplier',
          before: '<cols><col min="4" max="4" hidden="1"/></cols>',
          rows: `<row r="1">${inline('B1', 'Action')}${inline('C1', 'Value')}${inline('D1', 'secret')}</row>
            <row r="2" hidden="1">${inline('B2', 'hidden row')}</row>
            <row r="4"><c r="B4" t="s"><v>0</v></c><c r="C4"><v>0.30000000000000004</v></c></row>`,
        },
        { name: 'Notes', state: 'hidden', rows: `<row>${inline('A1', 'hidden sheet')}</row>` },
        { name: 'Empty', rows: '' },
        { name: 'Second', rows: `<row>${inline('A1', 'Click Save')}</row>` },
      ],
      { strings: '<si><r><t>Enter </t></r><r><t>the rate</t></r><rPh><t>phonetic</t></rPh></si>' },
    )
    expect(await read('steps.xlsx', book)).toBe(
      '# Create supplier\nAction | Value\nEnter the rate | 0.3\n\n# Second\nClick Save',
    )
  })

  it('shows dates as dates, and a number with a unit as a number', async () => {
    const rows = `<row r="1"><c r="A1" s="1"><v>46112</v></c><c r="B1" s="2"><v>46112.5</v></c><c r="C1" s="3"><v>46112</v></c><c r="D1" t="b"><v>1</v></c></row>`
    expect(await read('a.xlsx', workbook([{ name: 'S', rows }]))).toBe(
      '# S\n2026-03-31 | 2026-03-31 12:00 | 46112 | TRUE',
    )
    const old = workbook([{ name: 'S', rows: '<row><c s="1"><v>0</v></c></row>' }], {
      properties: 'date1904="1"',
    })
    expect(await read('a.xlsx', old)).toBe('# S\n1904-01-01')
  })
})

describe('other kinds', () => {
  it('reads slides in the order they are shown in', async () => {
    const slide = (text: string, more = '') =>
      `<p:sld xmlns:p="p" xmlns:a="a" ${more}><a:p><a:r><a:t>${text}</a:t></a:r></a:p></p:sld>`
    const deck = zip({
      'ppt/presentation.xml': `<p:presentation xmlns:p="p" xmlns:r="${OFFICE}"><p:sldIdLst><p:sldId id="1" r:id="b"/><p:sldId id="2" r:id="c"/><p:sldId id="3" r:id="a"/></p:sldIdLst></p:presentation>`,
      'ppt/_rels/presentation.xml.rels':
        '<Relationships><Relationship Id="a" Target="slides/slide1.xml"/><Relationship Id="b" Target="/ppt/slides/slide2.xml"/><Relationship Id="c" Target="slides/slide3.xml"/></Relationships>',
      'ppt/slides/slide1.xml': slide(
        'Click Save</a:t></a:r></a:p><p:sp><p:nvSpPr><p:cNvPr id="4" name="Old" hidden="1"/></p:nvSpPr><p:txBody><a:p><a:r><a:t>Click Delete all</a:t></a:r></a:p></p:txBody></p:sp><a:p><a:r><a:t>',
      ),
      'ppt/slides/slide2.xml': slide('Open Common'),
      'ppt/slides/slide3.xml': slide('not shown', 'show="0"'),
    })
    expect(await read('a.pptx', deck)).toBe('# Slide 1\nOpen Common\n\n# Slide 3\nClick Save')
  })

  it('reads the files of LibreOffice, without sheets that are hidden', async () => {
    const names = 'xmlns:office="o" xmlns:text="t" xmlns:table="b" xmlns:style="s"'
    const text = zip({
      mimetype: 'application/vnd.oasis.opendocument.text',
      'content.xml': `<office:document-content ${names}><office:body><office:text><text:h text:outline-level="2">Create</text:h><text:list><text:list-item><text:p>Click <text:s text:c="2"/>New</text:p></text:list-item></text:list></office:text></office:body></office:document-content>`,
    })
    expect(await read('a.odt', text)).toBe('# Create\n- Click  New')
    const row = (words: string) =>
      `<table:table-row><table:table-cell><text:p>${words}</text:p></table:table-cell><table:table-cell table:number-columns-repeated="16000"/></table:table-row>`
    const sheet = zip({
      mimetype: 'application/vnd.oasis.opendocument.spreadsheet',
      'content.xml': `<office:document-content ${names}><style:style style:name="off"><style:table-properties table:display="false"/></style:style><office:body><office:spreadsheet><table:table table:name="One">${row('Click New')}</table:table><table:table table:name="Two" table:style-name="off">${row('hidden')}</table:table></office:spreadsheet></office:body></office:document-content>`,
    })
    expect(await read('a.ods', sheet)).toBe('# One\nClick New')
  })

  it('reads rich text with its letters, and nothing that is only for programs', async () => {
    const rtf = String.raw`{\rtf1\ansi\ansicpg1252{\fonttbl{\f0 Helvetica;}}{\*\expandedcolortbl;;}\f0 1. Click \'dcbernehmen\
2. Enter \u8222 ?Name\u8220 ?\par {\b Save} \{it\}}`
    expect(await read('steps.rtf', rtf)).toBe('1. Click Übernehmen\n2. Enter „Name“\nSave {it}')
  })

  it('reads lists of values with either separator, and quotes with commas and line ends', async () => {
    expect(await read('a.csv', 'Step;Action\r\n1;"Click New; then\nwait"\r\n;\r\n2;Say ""hi""')).toBe(
      'Step | Action\n1 | Click New; then / wait\n2 | Say ""hi""',
    )
    expect(await read('a.csv', 'Step,Action\n1,"Click ""New"""')).toBe('Step | Action\n1 | Click "New"')
  })

  it('reads a web page as it is seen', async () => {
    const page =
      '<!doctype html><title>x</title><script>no()</script><h1>Create</h1><p hidden>secret</p><ol start="4"><li><p>Click New</p><ul><li>Wait</li></ul></li><li>Save</li></ol><p>a<br>b</p>'
    expect((await read('page.txt', page)).trim()).toBe('# Create\n4. Click New\n  - Wait\n5. Save\na\nb')
  })
})

describe('files that cannot be read', () => {
  const office = Uint8Array.of(0xd0, 0xcf, 0x11, 0xe0, 0xa1)
  it.each([
    ['old.xls', office, 'old version of Office'],
    ['scan.png', Uint8Array.of(0x89, 0x50, 0x4e, 0x47), 'picture'],
    ['steps.docx', strToU8('plain text'), 'cannot be opened'],
    ['steps.pdf', strToU8('%PDF-broken'), 'cannot be opened'],
    ['photos.zip', zip({ 'a.xml': '<a/>' }), 'no document'],
    ['steps.xlsx', zip({ 'xl/workbook.xml': '<broken' }), 'cannot be opened'],
    ['tool.exe', Uint8Array.of(0x4d, 0x5a, 0x90, 0x00), 'cannot be read'],
  ])('says what is wrong with %s', async (name, data, message) => {
    await expect(documentText(name, data)).rejects.toThrow(message)
  })

  it('gives up at once on a small file that holds a huge one', async () => {
    const empty = '<w:p/>'.repeat(600_000)
    const wordy = `<w:p ${'a="" '.repeat(1_600_000)}/>`
    const plain = [paragraph('>'.repeat(38_000_000)), `<w:p><![CDATA[${'a '.repeat(3_000_000)}]]></w:p>`]
    for (const body of [paragraph('a').repeat(300_000), empty, wordy, ...plain]) {
      const document = word(body)
      expect(document.length).toBeLessThan(200_000)
      await expect(read('steps.docx', document)).rejects.toThrow('too large')
    }
  })

  it('does not read a PDF to its end that shows one page thousands of times', async () => {
    const text = `BT /F 9 Tf (${'Click New. '.repeat(100)}) Tj ET`
    const pages = 2_000
    const objects = [
      '<</Type /Catalog /Pages 2 0 R>>',
      `<</Type /Pages /Count ${pages} /Kids [${'3 0 R '.repeat(pages)}]>>`,
      '<</Type /Page /Parent 2 0 R /MediaBox [0 0 900 900] /Contents 4 0 R /Resources <</Font <</F <</Type /Font /Subtype /Type1 /BaseFont /Helvetica>>>>>>>>',
      `<</Length ${text.length}>> stream\n${text}\nendstream`,
    ]
    let document = '%PDF-1.4\n'
    let places = '0000000000 65535 f \n'
    for (const [index, object] of objects.entries()) {
      places += `${String(document.length).padStart(10, '0')} 00000 n \n`
      document += `${index + 1} 0 obj ${object} endobj\n`
    }
    document += `xref\n0 5\n${places}trailer <</Root 1 0 R /Size 5>>\nstartxref\n${document.length}\n%%EOF`
    await expect(read('steps.pdf', document)).rejects.toThrow('too large')
  })

  it('takes no longer for each step of a long page than for one of a short page', () => {
    const page = '<ol>' + '<li>Click New</li>'.repeat(40_000) + '</ol>'
    const started = performance.now()
    expect(textOfHtml(page).split('\n')).toHaveLength(40_001)
    expect(performance.now() - started).toBeLessThan(2_000)
  })

  it('goes by what is in a file, not by its name', async () => {
    const book = workbook([{ name: 'S', rows: `<row>${inline('A1', 'Click New')}</row>` }])
    expect(await read('steps.pdf', book)).toBe('# S\nClick New')
  })
})
