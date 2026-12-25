import { createInterface } from 'node:readline/promises'
import type { Readable, Writable } from 'node:stream'
import { StoppedError } from './core/types.js'
import type { HumanQuestion } from './orchestrator/human.js'

const TYPED_IN_VAIN = 'Nothing was asked, so what you typed did nothing. To end this program, press Ctrl+C.'
/** A pasted text arrives as many lines at once, and one answer to all of them is enough. */
const ONE_PASTE = 1_000

export interface Terminal {
  signal: AbortSignal
  /** `until` takes the question back when the answer has come some other way. */
  ask(text: string, until?: AbortSignal): Promise<string>
}

/** Puts a question with numbered answers, and puts it again when something else is typed. */
export async function choose(
  { ask }: Terminal,
  { title, detail, options }: HumanQuestion,
  until?: AbortSignal,
): Promise<string> {
  const list = options.map(({ label }, index) => `  ${index + 1}  ${label}`).join('\n')
  let answer = await ask(`${title}\n${detail}\n${list}\n> `, until)
  for (;;) {
    // Whoever copies the line takes the sign in front of the cursor along.
    const chosen = options[Number(answer.replace(/^[>\s]+/, '')) - 1]
    if (chosen) return chosen.id
    answer = await ask(`Type one number from 1 to ${options.length}, and press Enter.\n> `, until)
  }
}

/**
 * Lends the terminal to `work`. Ctrl+C ends it, whether something is being asked or not, and once more ends the
 * program at once.
 */
export async function withTerminal<Result>(
  work: (terminal: Terminal) => Promise<Result>,
  input: Readable = process.stdin,
  output: Writable = process.stdout,
): Promise<Result> {
  const stopper = new AbortController()
  const { signal } = stopper
  const stop = (): void => {
    if (signal.aborted) process.exit(130)
    output.write('Stopping. Press Ctrl+C once more to end at once.\n')
    stopper.abort(new StoppedError())
  }
  const reader = createInterface({ input, output })
  // An open reader keeps Ctrl+C to itself, and the program never hears of it. Without a terminal it is the reverse.
  reader.on('SIGINT', stop)
  process.on('SIGINT', stop)
  let answeredAt = -Infinity
  reader.on('line', () => {
    if (performance.now() - answeredAt < ONE_PASTE) return
    answeredAt = performance.now()
    output.write(`${TYPED_IN_VAIN}\n`)
  })
  const ask: Terminal['ask'] = async (text, until) => {
    try {
      return await reader.question(text, { signal: until ? AbortSignal.any([signal, until]) : signal })
    } catch (error) {
      if (!signal.aborted) output.write('\n')
      throw error
    }
  }
  try {
    return await work({ signal, ask })
  } catch (error) {
    throw signal.aborted ? new StoppedError() : error
  } finally {
    process.off('SIGINT', stop)
    reader.close()
  }
}
