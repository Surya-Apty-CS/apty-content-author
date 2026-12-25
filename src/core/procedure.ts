import { readFile } from 'node:fs/promises'
import { documentText } from '../documents/index.js'
import { squash } from './text.js'
import { AuthoringError } from './types.js'

const MAX_LENGTH = 60_000
const MAX_WISH = 600

export async function readProcedure(path: string): Promise<string> {
  const data = await readFile(path).catch(() => {
    throw new AuthoringError(`The procedure cannot be read: ${path}`)
  })
  return procedureIn(path, data)
}

/** The text of a procedure in a file. */
export const procedureIn = async (name: string, data: Uint8Array): Promise<string> =>
  cleanProcedure(await documentText(name, data))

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
      'A scanned page or a screenshot is a picture, and text in pictures cannot be read. Paste the text instead.',
    )
  }
  if (clean.length > MAX_LENGTH) {
    throw new AuthoringError('The procedure is too long for one workflow.', 'Give one task at a time.')
  }
  return clean
}
