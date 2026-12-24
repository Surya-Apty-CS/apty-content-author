import type { Box } from '../core/live.js'

export interface Option {
  id: string
  label: string
  /** Where it is on the application's window, for telling two equal ones apart on the live picture. */
  box?: Box
}

export interface HumanQuestion {
  stepId: string | null
  title: string
  detail: string
  options: Option[]
  /** Asks for a text along with the choice, such as a sample value. */
  input?: { label: string; value: string }
}

export interface HumanAnswer {
  option: string
  text: string
}

/** The consultant, whether they sit at the panel or at the terminal. */
export interface Human {
  ask(question: HumanQuestion, signal: AbortSignal): Promise<string | HumanAnswer>
  tell(text: string): void
}

/** For runs nobody watches: every question ends the run instead of being guessed at. */
export const nobody: Human = {
  ask: async ({ options }) => options.find(({ id }) => id === 'stop')?.id ?? options.at(-1)!.id,
  tell: () => undefined,
}
