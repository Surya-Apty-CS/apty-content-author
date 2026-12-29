/** What a run tells while it works. One stream feeds the panel, the run record and the tests. */
export type RunMode = 'running' | 'pausing' | 'paused' | 'person-in-control' | 'stopping'

export const SPEEDS = ['watch', 'normal', 'fast'] as const
export type Speed = (typeof SPEEDS)[number]

/** A place on the application's window, in fractions of its width and height. */
export interface Box {
  x: number
  y: number
  width: number
  height: number
}

export type LiveEvent =
  | { type: 'doing'; stepId: string | null; text: string; why?: string }
  | { type: 'waiting'; why: string }
  /** Where the pointer is, as a fraction of the application's window. */
  | { type: 'pointer'; x: number; y: number }
  | { type: 'target'; stepId: string; label: string; place: string; box?: Box }
  | { type: 'check'; stepId: string; name: string; status: string; detail: string }
  | { type: 'repair'; stepId: string; text: string }
  | { type: 'plan-changed'; stepId: string; origin: string; text: string }
  | { type: 'mode'; mode: RunMode; reason: string }
  | { type: 'question'; number: number; title: string }
  | { type: 'timing'; stepId: string; phase: string; milliseconds: number }

export type RecordedEvent = Exclude<LiveEvent, { type: 'pointer' }>
