import type { RunMode } from './live.js'
import { StoppedError } from './types.js'

/** A person had the application in their hands. Nothing read before that may be relied on. */
export class HandedBack extends Error {
  constructor(why = 'You had the application in the meantime.') {
    super(why)
    this.name = 'HandedBack'
  }
}

export interface PersonInput {
  /** When the page saw it, in milliseconds since 1970. */
  at: number
  what: 'press' | 'key'
}

/** How many presses and keys a piece of work sends to the application. */
export type Sends = Record<PersonInput['what'], number>
export const ONE_PRESS: Partial<Sends> = { press: 1 }
/** Keys come in rows, and which of them the page sees depends on the field. */
export const KEYS: Partial<Sends> = { key: Number.POSITIVE_INFINITY }

/** The tool's own input is reported by the page a moment after it was sent. */
const SLACK = 40
const REMEMBERED = 200

/**
 * Who may act on the application: the tool or the person. Everything that acts asks `checkpoint` first, so a
 * pause counts from the moment it is asked for, whatever the tool is waiting for just then.
 */
export class RunControl {
  private current: RunMode = 'running'
  private depth = 0
  /** What `pausing` becomes when the work that must not be cut in half is done. */
  private next: 'paused' | 'person-in-control' = 'paused'
  private handedOver = false
  private invited = 0
  private skipping = false
  private waiters: Array<() => void> = []
  private own: Array<{ from: number; to: number; press: number; key: number }> = []
  private breaks = 0

  constructor(
    private readonly stopper: AbortController,
    private readonly onMode: (mode: RunMode, reason: string) => void = () => undefined,
  ) {
    this.signal.addEventListener('abort', () => this.become('stopping', 'Stopping.'), { once: true })
  }

  get mode(): RunMode {
    return this.current
  }

  /** Whether a person is at work in the application now: they have it, or they were asked to do something. */
  get isWithPerson(): boolean {
    return this.invited > 0 || this.current === 'paused' || this.current === 'person-in-control'
  }

  /** How often work was held up. A wait that ran out meanwhile has not really run out. */
  get interruptions(): number {
    return this.breaks
  }

  get signal(): AbortSignal {
    return this.stopper.signal
  }

  private become(mode: RunMode, reason: string): void {
    if (this.current === mode) return
    this.current = mode
    if (mode === 'paused' || mode === 'person-in-control') this.breaks++
    this.onMode(mode, reason)
    if (mode === 'running' || mode === 'stopping') {
      for (const wake of this.waiters.splice(0)) wake()
    }
  }

  static from(signal: AbortSignal): RunControl {
    const stopper = new AbortController()
    if (signal.aborted) stopper.abort()
    else signal.addEventListener('abort', () => stopper.abort(), { once: true })
    return new RunControl(stopper)
  }

  /** Waits while paused. Enough where nothing that was read of the application is used. */
  async hold(): Promise<void> {
    if (this.signal.aborted) throw new StoppedError()
    // Half a pick is worse than a late pause.
    if (this.depth > 0) return
    while (this.current !== 'running') {
      await new Promise<void>(resolve => this.waiters.push(resolve))
      if (this.signal.aborted) throw new StoppedError()
    }
  }

  /** Called before every action on the application. Throws when stopped, or when a person had it meanwhile. */
  async checkpoint(): Promise<void> {
    await this.hold()
    if (this.depth === 0 && this.takeHandedOver()) throw new HandedBack()
  }

  /** For whoever is about to read the screen from the start anyway. */
  takeHandedOver(): boolean {
    const was = this.handedOver
    this.handedOver = false
    return was
  }

  /** Work that must not be cut in half, such as a pick in Studio until its step is counted. */
  async whole<T>(work: () => Promise<T>): Promise<T> {
    do await this.checkpoint()
    while (this.depth === 0 && this.current !== 'running')
    this.depth++
    try {
      return await work()
    } finally {
      this.depth--
      if (this.depth === 0 && this.current === 'pausing') {
        this.become(
          this.next,
          this.next === 'paused' ? 'Paused.' : 'You have taken over. Press Continue when I should go on.',
        )
      }
    }
  }

  pause(reason = 'Paused.'): void {
    if (this.current !== 'running') return
    this.next = 'paused'
    this.become(
      this.depth > 0 ? 'pausing' : 'paused',
      this.depth > 0 ? 'Finishing this one action first.' : reason,
    )
  }

  takeOver(reason = 'You have taken over. Press Continue when I should go on.'): void {
    if (this.invited > 0 || this.current === 'stopping' || this.current === 'person-in-control') return
    this.handedOver = true
    this.next = 'person-in-control'
    // A pause that is already on stays one, but what the person does in it counts.
    if (this.current !== 'running') return
    this.become(
      this.depth > 0 ? 'pausing' : 'person-in-control',
      this.depth > 0 ? 'Finishing this one action first.' : reason,
    )
  }

  resume(): void {
    if (this.current === 'stopping') return
    this.become('running', 'Going on.')
  }

  stop(): void {
    this.stopper.abort()
  }

  /** While a person was asked to do something, what they do is not taking over. */
  async invite<T>(work: () => Promise<T>): Promise<T> {
    this.invited++
    try {
      return await work()
    } finally {
      this.invited--
    }
  }

  /**
   * Marks input as the tool's own, so that it is not taken for the person's. It is counted, because a person
   * can press at the very same moment: one press more than the tool sends is theirs.
   */
  async acting<T>(work: () => Promise<T>, { press = 0, key = 0 }: Partial<Sends> = {}): Promise<T> {
    const span = { from: Date.now(), to: Number.POSITIVE_INFINITY, press, key }
    this.own.push(span)
    if (this.own.length > REMEMBERED) this.own.shift()
    try {
      return await work()
    } finally {
      span.to = Date.now()
    }
  }

  /** Input the page saw. Only what the tool did not send itself means that a person took over. */
  heard({ at, what }: PersonInput): void {
    const own = this.own.find(span => span[what] > 0 && at >= span.from - SLACK && at <= span.to + SLACK)
    if (own) own[what]--
    else this.takeOver()
  }

  requestSkip(): void {
    this.skipping = true
    this.resume()
  }

  takeSkip(): boolean {
    const asked = this.skipping
    this.skipping = false
    return asked
  }
}
