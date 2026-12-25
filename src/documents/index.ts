import { extname } from 'node:path'
import { strFromU8 } from 'fflate'
import { clip, squash } from '../core/text.js'
import { AuthoringError } from '../core/types.js'
import { textOfCsv } from './csv.js'
import { textOfHtml } from './html.js'
import { mainPartOf, textOfOpenDocument, textOfSlides, textOfWorkbook, unpack } from './office.js'
import { readPdf } from './pdf.js'
import { textOfRtf } from './rtf.js'
import { textOfWord } from './word.js'

/** What the panel's file dialog offers. Any other file is tried, too. */
export const DOCUMENTS = [
  '.docx',
  '.docm',
  '.pdf',
  '.xlsx',
  '.xlsm',
  '.csv',
  '.tsv',
  '.pptx',
  '.odt',
  '.ods',
  '.odp',
  '.rtf',
  '.html',
  '.htm',
  '.md',
  '.txt',
]

const TEXT_FORMS: Array<[mark: number[], name: string]> = [
  [[0xff, 0xfe], 'utf-16le'],
  [[0xfe, 0xff], 'utf-16be'],
]

/** Older programs save letters such as "é" in their own way. Read wrongly, no label with one would be found. */
function readText(data: Uint8Array): string {
  const form = TEXT_FORMS.find(([mark]) => mark.every((byte, index) => data[index] === byte))?.[1] ?? 'utf-8'
  try {
    const text = new TextDecoder(form, { fatal: true }).decode(data)
    // Half of another kind of file can pass for text by chance, but not without such signs.
    if (!text.includes('\0')) return text
  } catch {
    // Said below.
  }
  throw new AuthoringError(
    'Some letters in this file cannot be read.',
    'If it is a text file, save it again with the encoding "UTF-8". If not, save it as .docx, .xlsx or .pdf, or paste the text.',
  )
}

async function readZip(data: Uint8Array): Promise<string> {
  const parts = unpack(data)
  const main = mainPartOf(parts)
  if (main && parts[main]) {
    if (main.startsWith('word/')) return textOfWord(parts)
    if (main.startsWith('xl/')) return textOfWorkbook(parts, main)
    if (main.startsWith('ppt/')) return textOfSlides(parts, main)
  }
  if (parts['content.xml'] && /opendocument/.test(parts.mimetype ? strFromU8(parts.mimetype) : ''))
    return textOfOpenDocument(parts)
  throw new AuthoringError(
    'There is no document in this file that can be read.',
    'Give a Word, PDF, Excel, PowerPoint or text file. An Excel file of the kind .xlsb has to be saved as .xlsx.',
  )
}

const startsWith = (data: Uint8Array, ...bytes: number[]): boolean =>
  bytes.every((byte, index) => data[index] === byte)
const isPicture = (data: Uint8Array): boolean =>
  startsWith(data, 0x89, 0x50, 0x4e, 0x47) ||
  startsWith(data, 0xff, 0xd8, 0xff) ||
  startsWith(data, 0x47, 0x49, 0x46, 0x38)

/** The kind of a file is told by how it begins. Its name can be wrong. */
async function read(name: string, data: Uint8Array): Promise<string> {
  if (startsWith(data, 0x50, 0x4b, 0x03, 0x04)) return readZip(data)
  if (startsWith(data, 0x25, 0x50, 0x44, 0x46)) return readPdf(data)
  if (startsWith(data, 0x7b, 0x5c, 0x72, 0x74, 0x66)) return textOfRtf(data)
  if (startsWith(data, 0xd0, 0xcf, 0x11, 0xe0))
    throw new AuthoringError(
      'This file has a password, or it was made by an old version of Office.',
      'Open it and save it without a password as .docx, .xlsx or .pptx.',
    )
  if (isPicture(data))
    throw new AuthoringError(
      'This is a picture, and text in pictures cannot be read.',
      'Paste the text instead.',
    )
  const text = readText(data)
  const kind = extname(name).toLowerCase()
  if (kind === '.csv' || kind === '.tsv') return textOfCsv(text)
  if (/^\s*(?:<!doctype html|<html)\b/i.test(text) || kind === '.html' || kind === '.htm')
    return textOfHtml(text)
  if (['.docx', '.xlsx', '.pptx', '.pdf'].includes(kind)) throw new Error('This is not what its name says.')
  return text
}

/** The text of a document as a person reads it. Tables become one line per row. */
export async function documentText(name: string, data: Uint8Array): Promise<string> {
  try {
    return await read(name, data)
  } catch (error) {
    if (error instanceof AuthoringError) throw error
    // The reason is told, too. Without it, a fault of this tool would pass for a damaged file.
    const reason = clip(squash(error instanceof Error ? error.message : String(error)), 160)
    throw new AuthoringError(
      'This file cannot be opened.',
      `It may be damaged or have a password. Open it yourself and paste the text. (${reason})`,
    )
  }
}
