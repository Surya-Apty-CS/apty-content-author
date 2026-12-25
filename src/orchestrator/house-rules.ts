import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { z } from 'zod'
import type { Assistant } from '../ai/assistant.js'
import type { Config } from '../core/config.js'
import { visibleOnly } from '../core/procedure.js'
import {
  HouseRulesSchema,
  LONGEST_RULE,
  MOST_RULES,
  NO_RULES,
  ruleLines,
  type HouseRules,
} from '../core/rules.js'
import { AuthoringError } from '../core/types.js'
import { refusalFor } from './corrections.js'

/** Where a person writes down what counts for every step, and sees how it was understood. */
export interface RulesDesk {
  /** The person's own words. */
  text(): string
  /** What they mean, or null as long as nobody has asked. */
  known(): HouseRules | null
  /** What they mean. The AI is asked only when the words are new. */
  read(): Promise<HouseRules>
  /** Keeps other words, for this run and all later ones. */
  save(text: string): Promise<HouseRules>
}

/** Goes up when rules are read in another way, so that an old answer is not used. */
const READING = 1
const KeptSchema = z.object({
  reading: z.literal(READING),
  lines: z.array(z.string()),
  rules: HouseRulesSchema,
})

const tooMuch = (line: string, at: number): string | null => {
  if (at >= MOST_RULES) return `Only the first ${MOST_RULES} rules count.`
  return line.length > LONGEST_RULE ? `A rule can have up to ${LONGEST_RULE} characters.` : null
}

export function openRules(
  { rulesFile, runsDir }: Pick<Config, 'rulesFile' | 'runsDir'>,
  assistant: Pick<Assistant, 'readRules'>,
): RulesDesk {
  const answers = join(runsDir, 'rules.json')
  let words = existsSync(rulesFile) ? visibleOnly(readFileSync(rulesFile, 'utf8')) : ''
  const lines = () => ruleLines(words)

  const known = (): HouseRules | null => {
    if (lines().length === 0) return NO_RULES
    try {
      const kept = KeptSchema.parse(JSON.parse(readFileSync(answers, 'utf8')))
      return JSON.stringify(kept.lines) === JSON.stringify(lines()) ? kept.rules : null
    } catch {
      return null
    }
  }

  const read = async (): Promise<HouseRules> => {
    const before = known()
    if (before) return before
    const all = lines()
    // The same limits as for what is typed during a run, and before any AI sees it.
    const judged = all.map((line, at) => ({ line, why: tooMuch(line, at) ?? refusalFor(line) }))
    const refused = judged.flatMap(({ line, why }) => (why ? [{ line, why }] : []))
    const open = judged.filter(({ why }) => !why).map(({ line }) => line)
    const understood =
      open.length === 0
        ? NO_RULES
        : await assistant.readRules?.(open).catch((error: unknown) => {
            if (!(error instanceof AuthoringError)) throw error
            throw new AuthoringError(`Your rules are kept, but the AI could not read them. ${error.message}`)
          })
    if (!understood) throw new AuthoringError('This AI cannot read rules.')
    const rules = { ...understood, unused: [...refused, ...understood.unused] }
    mkdirSync(runsDir, { recursive: true })
    writeFileSync(answers, `${JSON.stringify({ reading: READING, lines: all, rules }, null, 2)}\n`)
    return rules
  }

  return {
    text: () => words,
    known,
    read,
    save: text => {
      words = visibleOnly(text).trim()
      writeFileSync(rulesFile, words ? `${words}\n` : '')
      return read()
    },
  }
}
