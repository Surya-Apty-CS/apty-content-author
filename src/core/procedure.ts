import { readFile } from 'node:fs/promises'
import { extname } from 'node:path'
import { squash } from './text.js'
import { AuthoringError } from './types.js'

const MAX_LENGTH = 60_000
const MAX_WISH = 600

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
  return procedureIn(path, data)
}

const TEXT_FORMS: Array<[mark: number[], name: string]> = [
  [[0xff, 0xfe], 'utf-16le'],
  [[0xfe, 0xff], 'utf-16be'],
]

/** Older programs save letters such as "é" in their own way. Read wrongly, no label with one would be found. */
function readText(data: Uint8Array): string {
  const form = TEXT_FORMS.find(([mark]) => mark.every((byte, index) => data[index] === byte))?.[1] ?? 'utf-8'
  try {
    return new TextDecoder(form, { fatal: true }).decode(data)
  } catch {
    throw new AuthoringError(
      'Some letters in this file cannot be read.',
      'Save it again with the encoding "UTF-8", or paste the text.',
    )
  }
}

async function readable(read: () => Promise<string>): Promise<string> {
  try {
    return await read()
  } catch {
    throw new AuthoringError(
      'This file cannot be opened.',
      'It may be damaged or have a password. Open it yourself and paste the text.',
    )
  }
}

/** The text of a procedure in a file. The name only says which kind of file it is. */
export async function procedureIn(name: string, data: Buffer): Promise<string> {
  switch (extname(name).toLowerCase()) {
    case '.txt':
    case '.md':
      return cleanProcedure(readText(data))
    case '.docx': {
      const { default: mammoth } = await import('mammoth')
      return cleanProcedure(
        await readable(async () => (await mammoth.extractRawText({ buffer: data })).value),
      )
    }
    case '.pdf':
      return cleanProcedure(await readable(() => readPdf(new Uint8Array(data))))
    default:
      throw new AuthoringError('This kind of file cannot be read.', 'Use .txt, .md, .docx or .pdf.')
  }
}

/** Invisible characters can carry instructions a person reviewing the text would never see. */
export const visibleOnly = (text: string): string =>
  text.replace(/[\u200b-\u200f\u202a-\u202e\u2060-\u2064\ufeff\u{e0000}-\u{e007f}]/gu, '')

/** What someone wants a workflow for, in a sentence or two. */
export function cleanWish(text: string): string {
  const clean = squash(visibleOnly(text))
  if (clean.split(' ').length < 2) {
    throw new AuthoringError('Say in a sentence what the workflow should show.')
  }
  if (clean.length > MAX_WISH) {
    throw new AuthoringError('That is long for a wish.', 'Give it as a procedure instead.')
  }
  return clean
}

export function cleanProcedure(text: string): string {
  const clean = visibleOnly(text)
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
