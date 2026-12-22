import { readFile } from 'node:fs/promises'
import { extname } from 'node:path'
import { AuthoringError } from './types.js'

const MAX_LENGTH = 60_000

async function readPdf(data: Uint8Array): Promise<string> {
  const { getDocument } = await import('pdfjs-dist/legacy/build/pdf.mjs')
  const task = getDocument({ data, useSystemFonts: true, verbosity: 0 })
  const document = await task.promise
  const pages: string[] = []
  for (let number = 1; number <= document.numPages; number++) {
    const content = await (await document.getPage(number)).getTextContent()
    pages.push(
      content.items.map(item => ('str' in item ? item.str + (item.hasEOL ? '\n' : '') : '')).join(''),
    )
  }
  await task.destroy()
  return pages.join('\n')
}

export async function readProcedure(path: string): Promise<string> {
  const data = await readFile(path).catch(() => {
    throw new AuthoringError(`The procedure cannot be read: ${path}`)
  })
  switch (extname(path).toLowerCase()) {
    case '.txt':
    case '.md':
      return cleanProcedure(data.toString('utf8'))
    case '.docx': {
      const { default: mammoth } = await import('mammoth')
      return cleanProcedure((await mammoth.extractRawText({ buffer: data })).value)
    }
    case '.pdf':
      return cleanProcedure(await readPdf(new Uint8Array(data)))
    default:
      throw new AuthoringError('This kind of file cannot be read.', 'Use .txt, .md, .docx or .pdf.')
  }
}

export function cleanProcedure(text: string): string {
  const clean = text
    // Invisible characters can carry instructions a person reviewing the text would never see.
    .replace(/[\u200b-\u200f\u202a-\u202e\u2060-\u2064\ufeff\u{e0000}-\u{e007f}]/gu, '')
    .replace(/\r\n?/g, '\n')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
  if (clean.length < 10) {
    throw new AuthoringError(
      'The procedure has no text.',
      'A scanned PDF holds pictures only. Paste the text instead.',
    )
  }
  if (clean.length > MAX_LENGTH) {
    throw new AuthoringError('The procedure is too long for one workflow.', 'Give one task at a time.')
  }
  return clean
}
