import { counter } from './lines.js'

export async function readPdf(data: Uint8Array): Promise<string> {
  const { getDocument } = await import('pdfjs-dist/legacy/build/pdf.mjs')
  // A copy, because the library refuses Node's own Buffer and may give the memory away.
  const task = getDocument({ data: new Uint8Array(data), useSystemFonts: true, verbosity: 0 })
  try {
    const document = await task.promise
    const count = counter()
    const pages: string[] = []
    for (let number = 1; number <= document.numPages; number++) {
      const content = await (await document.getPage(number)).getTextContent()
      pages.push(
        count(
          content.items.map(item => ('str' in item ? item.str + (item.hasEOL ? '\n' : '') : '')).join(''),
        ),
      )
    }
    return pages.join('\n')
  } finally {
    await task.destroy()
  }
}
