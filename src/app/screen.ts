import type { Dialog, Download, Frame, Page, Request } from 'playwright'
import { inTime } from '../browser/answers.js'
import { RunControl } from '../core/control.js'
import type { LiveEvent, Speed } from '../core/live.js'
import { normalise, similarity } from '../core/text.js'
import type { ElementInfo, FrameSummary, LookupResult, StoredSelection } from '../core/types.js'
import { AuthoringError } from '../core/types.js'
import { poll, sleep } from '../core/wait.js'
import type { ElementState, HitTest, Settings } from '../page/agent.js'
import { frameDepth, frameLabel, FrameSet, isAway, isGone } from './frames.js'

export interface Target {
  frame: Frame
  info: ElementInfo
}

/** A record that says something, or what may as well be the row of a form or a part of the layout. */
export interface FoundRecord extends Target {
  isDoubtful: boolean
}

export interface Screen {
  frames: Array<{ frame: Frame; summary: FrameSummary }>
  /** The deepest shown frame with the most on it: where the application's own content is. */
  main: { frame: Frame; summary: FrameSummary }
}

export interface Surprise {
  kind: 'message' | 'download' | 'new-window' | 'closed'
  detail: string
}

export interface Search {
  scroll?: boolean
  timeout?: number
  isEnough?: (items: Target[]) => Promise<boolean>
  /** Told when the time was up before the end of the lists. */
  onCut?: () => void
}

export interface StoredLookup {
  frames: number
  hits: Array<{ frame: Frame; result: LookupResult }>
}

export interface Timing {
  /** How long a screen may take to finish loading. */
  settle: number
  /** How long nothing may change before the screen counts as ready. */
  quiet: number
  action: number
}

export const DEFAULT_TIMING: Timing = { settle: 30_000, quiet: 400, action: 15_000 }

/** A screen on which nothing has moved for this long is not about to show something new. */
const STILL = 5_000
/** After this long, a person wants to know what the tool waits for. */
const WORTH_TELLING = 4_000
/** What the application asks its server for within this time of an action is because of it. */
const BECAUSE_OF_IT = 1_000
/** A question to the server that is open for longer may be one that waits for news all day. */
const LONGEST_ANSWER = 5_000
const NO_ANSWER = 'A part of the page does not answer.'
/** How long a page and its lists may be scrolled through for one thing. */
const SCROLLING = 40_000
/** How long the search for a control goes on without one that was not there before, as in a long list of records. */
const NOTHING_NEW = 8_000
const ROWS: ReadonlySet<string> = new Set(['row', 'cell'])

export interface LiveOptions {
  control: RunControl
  /** `panel` leaves the page alone and draws the pointer on the panel's picture only. */
  pointer: 'page' | 'panel'
  speed: () => Speed
  tell: (event: LiveEvent) => void
}

/** The application as it is on the screen: reads it, waits for it, and finds things on it. Presses nothing. */
export class AppScreen {
  readonly frames: FrameSet
  private surprises: Surprise[] = []
  private readonly expectedPages = new WeakSet<Page>()
  protected readonly live: LiveOptions
  /** Goes up whenever a frame says it changed. An answer made for an older number has to be checked again. */
  private changes = 0
  private wake: Array<() => void> = []
  /** Asked for by the application right after an action, with the time it was asked. */
  private readonly loading = new Map<Request, number>()
  private loadedAt = -Infinity
  protected actedAt = -Infinity

  constructor(
    readonly page: Page,
    protected settings: Settings,
    protected readonly timing: Timing,
    protected readonly signal: AbortSignal,
    live: Partial<LiveOptions> = {},
  ) {
    this.live = {
      control: RunControl.from(signal),
      pointer: 'panel',
      speed: () => 'fast',
      tell: () => undefined,
      ...live,
    }
    this.frames = new FrameSet(page, settings, (frame, message) => {
      // What goes wrong here goes wrong again, and is told, when something is asked of the page.
      if (message === 'pressed') void this.look(frame).catch(() => undefined)
      else {
        this.changes++
        for (const wake of this.wake.splice(0)) wake()
      }
    })
  }

  get version(): number {
    return this.changes
  }

  /** Reads one frame's pulse, and passes on what a person did in it. */
  private async look(frame: Frame): Promise<{ quietFor: number; busy: boolean } | null> {
    try {
      const { presses, ...pulse } = await this.frames.call(frame, 'pulse')
      for (const press of presses) this.live.control.heard(press)
      return pulse
    } catch (error) {
      if (!isAway(error)) throw error
      return null
    }
  }

  /** Sleeps, but not longer than until a frame says that it changed. */
  private async nextChange(timeout: number): Promise<void> {
    let done: () => void = () => undefined
    const changed = new Promise<void>(resolve => (done = resolve))
    this.wake.push(done)
    const early = new AbortController()
    const onStop = () => early.abort()
    this.signal.addEventListener('abort', onStop, { once: true })
    try {
      await Promise.race([sleep(timeout, early.signal), changed])
    } finally {
      this.signal.removeEventListener('abort', onStop)
      this.wake = this.wake.filter(other => other !== done)
    }
  }

  async start(): Promise<void> {
    this.page.on('dialog', dialog => void this.onDialog(dialog))
    this.page.on('download', download => void this.onDownload(download))
    this.page.on('popup', popup => {
      if (!this.expectedPages.has(popup)) {
        this.surprises.push({ kind: 'new-window', detail: 'The application opened a second window.' })
      }
    })
    this.page.on('close', () =>
      this.surprises.push({ kind: 'closed', detail: 'The application tab was closed.' }),
    )
    this.page.on('request', request => {
      const now = Date.now()
      if (['xhr', 'fetch'].includes(request.resourceType()) && now - this.actedAt < BECAUSE_OF_IT)
        this.loading.set(request, now)
    })
    const onAnswer = (request: Request): void => {
      if (this.loading.delete(request)) this.loadedAt = Date.now()
    }
    this.page.on('requestfinished', onAnswer)
    this.page.on('requestfailed', onAnswer)
    await this.frames.install()
  }

  /** What was typed or will be, so that no selector is built from it. */
  setSamples(samples: string[]): void {
    this.settings = { ...this.settings, samples }
    // Frames answer in the order they are asked, so whatever comes next goes by the new values.
    void this.frames.configure(this.settings)
  }

  private async onDialog(dialog: Dialog): Promise<void> {
    if (dialog.type() === 'beforeunload') {
      await dialog.accept().catch(() => undefined)
      return
    }
    // While a person has the application, its questions are theirs to answer.
    if (this.live.control.isWithPerson) return
    this.surprises.push({ kind: 'message', detail: `The application showed a ${dialog.type()} message.` })
    await dialog.dismiss().catch(() => undefined)
  }

  private async onDownload(download: Download): Promise<void> {
    this.surprises.push({ kind: 'download', detail: 'The step started a download, which was cancelled.' })
    await download.cancel().catch(() => undefined)
  }

  takeSurprises(): Surprise[] {
    const taken = this.surprises
    this.surprises = []
    return taken
  }

  async goto(url: string): Promise<void> {
    await this.page.goto(url, { waitUntil: 'domcontentloaded', timeout: this.timing.settle })
    await this.settle()
  }

  /** For how long the application has waited for no answer to what was last done. */
  private answeredFor(): number {
    const now = Date.now()
    for (const [request, since] of this.loading)
      if (now - since > LONGEST_ANSWER) this.loading.delete(request)
    return this.loading.size > 0 ? 0 : now - this.loadedAt
  }

  /** Asks every shown frame at once. Those that are replaced meanwhile are left out. */
  private async inShown<T>(ask: (frame: Frame) => Promise<T>): Promise<Array<{ frame: Frame; answer: T }>> {
    const answers = await Promise.all(
      this.frames.all().map(async frame => {
        try {
          return (await this.frames.isShown(frame)) ? { frame, answer: await ask(frame) } : null
        } catch (error) {
          if (!isAway(error)) throw error
          return null
        }
      }),
    )
    return answers.filter(answer => answer !== null)
  }

  async screen(): Promise<Screen> {
    const shown = await this.inShown(frame => this.frames.call(frame, 'summary'))
    const frames = shown.map(({ frame, answer }) => ({ frame, summary: answer }))
    if (frames.length === 0) throw new AuthoringError('The application page is empty or was closed.')
    const weight = ({ frame, summary }: Screen['main']) =>
      summary.distinctControls + (summary.profileId === 'generic' ? 0 : 5) + frameDepth(frame)
    return { frames, main: frames.reduce((best, next) => (weight(next) > weight(best) ? next : best)) }
  }

  /**
   * Waits until every shown frame has stopped changing and shows no loading sign. Pages that never fall
   * silent (clocks, live feeds) are accepted at the end of the wait, unless a loading sign is still up.
   */
  async settle(timeout = this.timing.settle): Promise<{ ready: boolean; busy: boolean }> {
    const waiting = { why: NO_ANSWER }
    const telling = setTimeout(() => this.live.tell({ type: 'waiting', why: waiting.why }), WORTH_TELLING)
    try {
      return await this.untilStill(timeout, waiting)
    } finally {
      clearTimeout(telling)
    }
  }

  private async untilStill(
    timeout: number,
    waiting: { why: string },
  ): Promise<{ ready: boolean; busy: boolean }> {
    const deadline = Date.now() + timeout
    const noisyAfter = Date.now() + Math.min(timeout, Math.max(6_000, this.timing.quiet * 8))
    let busy = false
    while (Date.now() < deadline) {
      if (this.signal.aborted) await sleep(0, this.signal)
      const pulses = await Promise.all(
        this.frames.all().map(async frame => {
          try {
            return (await this.frames.isShown(frame)) ? await this.look(frame) : undefined
          } catch (error) {
            // Silence is not the end of a wait: the page is still busy.
            if (!isAway(error)) throw error
            return null
          }
        }),
      )
      const isLoading = pulses.includes(null)
      const seen = pulses.filter(pulse => pulse !== null && pulse !== undefined)
      busy = seen.some(pulse => pulse.busy)
      // A form can be filled in from the server without a change that shows in the page's structure.
      const missing =
        this.timing.quiet - Math.min(this.answeredFor(), ...seen.map(({ quietFor }) => quietFor))
      if (!busy && !isLoading && (missing <= 0 || Date.now() > noisyAfter))
        return { ready: true, busy: false }
      waiting.why = busy ? 'It shows a loading sign.' : isLoading ? NO_ANSWER : 'The page keeps changing.'
      // A loading sign goes with a change, which wakes this at once. The rest is for messages that got lost.
      if (busy) await this.nextChange(250)
      else await sleep(isLoading ? 60 : Math.max(10, Math.min(missing, this.timing.quiet)), this.signal)
    }
    return { ready: false, busy }
  }

  async inventory(): Promise<Target[]> {
    const shown = await this.inShown(frame => this.frames.call(frame, 'inventory'))
    return shown.flatMap(({ frame, answer }) => answer.map(info => ({ frame, info })))
  }

  /**
   * Looks for something with this label, scrolling lists that only draw the rows in view. Everything seen on
   * the way is returned, so that the caller chooses from the whole list and not from its last page.
   * `isEnough` ends the search in place of the label, because a record never carries one of its own.
   */
  async inventoryWith(
    label: string,
    { scroll = true, timeout = 0, isEnough, onCut }: Search = {},
  ): Promise<Target[]> {
    const looksRight = async (items: Target[]): Promise<boolean> =>
      isEnough
        ? isEnough(items)
        : items.some(
            ({ info }) =>
              similarity(label, info.label) >= 0.6 || normalise(info.code ?? '') === normalise(label),
          )
    // Whoever allows more time for a slow application means this wait, too.
    const still = Math.max(STILL, timeout / 3)
    let seenAt = { version: -1, time: 0 }
    let changedAt = Date.now()
    const inPlace = await poll(
      async () => {
        const isChanged = seenAt.version !== this.version
        if (isChanged) changedAt = Date.now()
        // Reading a large page again and again slows it down while it loads. Not every change is told, though.
        else if (Date.now() - seenAt.time < 1_000) return null
        seenAt = { version: this.version, time: Date.now() }
        const items = await this.inventory()
        if (await looksRight(items)) return items
        if (Date.now() - changedAt <= still) return null
        if (!(await this.isLoading())) return items
        changedAt = Date.now()
        return null
      },
      { timeout, interval: 250, signal: this.signal },
    )
    if (inPlace && (await looksRight(inPlace))) return inPlace
    const seen = inPlace ?? (await this.inventory())
    if (!scroll) return seen
    const deadline = Date.now() + SCROLLING
    const known = new Set<string>()
    let newAt = Date.now()
    let isAtEnd = !(await this.scrollToStart())
    for (;;) {
      const items = await this.inventory()
      if (await looksRight(items)) return items
      const fresh = items.filter(({ info: { id, kind, label, section, isRecordData } }) => {
        if (isRecordData || ROWS.has(kind)) return false
        // One that counts the seconds, or is drawn again, is not new.
        const names = [`${id} ${label.replace(/\d+/g, '#')}`, JSON.stringify([kind, section, label])]
        const isKnown = names.some(name => known.has(name))
        for (const name of names) known.add(name)
        return !isKnown
      })
      if (isEnough || fresh.length > 0) newAt = Date.now()
      const hasMoved = await this.scrollLists('next')
      if (!hasMoved && isAtEnd) break
      isAtEnd = !hasMoved
      if (hasMoved && Date.now() > Math.min(deadline, newAt + NOTHING_NEW)) {
        onCut?.()
        break
      }
      // Some lists fetch their next rows only now, and more of them only at their end.
      await this.nextChange(isAtEnd ? 1_500 : this.timing.quiet)
      await this.settle(2_000)
    }
    await this.scrollToStart()
    return seen
  }

  /** Waits for the first rows, because many a list draws them only once it has been scrolled there. */
  private async scrollToStart(): Promise<boolean> {
    const hasMoved = await this.scrollLists('start')
    if (hasMoved) {
      await this.nextChange(this.timing.quiet)
      await this.settle(2_000)
    }
    return hasMoved
  }

  private async scrollLists(direction: 'start' | 'next'): Promise<boolean> {
    const moved = await this.inShown(frame => this.frames.call(frame, 'scrollList', direction))
    return moved.some(({ answer }) => answer)
  }

  /** Whether a frame shows a loading sign, or is too busy to answer. */
  private async isLoading(): Promise<boolean> {
    const pulses = await this.inShown(frame => this.look(frame))
    return pulses.some(({ answer }) => !answer || answer.busy)
  }

  state(target: Target): Promise<ElementState> {
    return this.frames.call(target.frame, 'state', target.info.id)
  }

  async refresh(target: Target): Promise<Target | null> {
    if (target.frame.isDetached()) return null
    const info = await this.frames.call(target.frame, 'describe', target.info.id)
    return info ? { frame: target.frame, info } : null
  }

  /** Those that no window of the application lies in front of. */
  async inFront(targets: readonly Target[]): Promise<Target[]> {
    const behind = await Promise.all(
      targets.map(({ frame, info }) => info.inViewport && this.frames.call(frame, 'isBehindWindow', info.id)),
    )
    return targets.filter((_, index) => !behind[index])
  }

  /** What gives a record that was chosen in a window back to the form behind it, when `target` waits there. */
  async returnArrow({ frame }: Target): Promise<Target | null> {
    const id = await this.frames.call(frame, 'returnArrow')
    const info = id === null ? null : await this.frames.call(frame, 'describe', id)
    return info && { frame, info }
  }

  /** What the application itself says in a message in front of the screen. It can name a record, so only the person gets it. */
  async message(): Promise<string> {
    const shown = await this.inShown(frame => this.frames.call(frame, 'message'))
    return shown.map(({ answer }) => answer).find(Boolean) ?? ''
  }

  proposals(target: Target) {
    return this.frames.call(target.frame, 'propose', target.info.id)
  }

  /** The rows or cells that say this. Those that say nothing else come alone, if there are any or `exactly` is set. */
  async recordsWith(targets: readonly Target[], expected: string, exactly = false): Promise<FoundRecord[]> {
    const frames = [...new Set(targets.map(({ frame }) => frame))]
    const found = await Promise.all(
      frames.map(async frame => {
        const ids = targets.filter(target => target.frame === frame).map(({ info }) => info.id)
        const records = await this.frames.call(frame, 'recordsWith', ids, expected)
        return records.map(({ id, whole, isDoubtful }) => ({
          target: {
            ...targets.find(target => target.frame === frame && target.info.id === id)!,
            isDoubtful,
          },
          whole,
        }))
      }),
    )
    const all = found.flat()
    const best = exactly || all.some(({ whole }) => whole) ? all.filter(({ whole }) => whole) : all
    return best.map(({ target }) => target)
  }

  problems(target: { frame: Frame }, selector: string) {
    return this.frames.call(target.frame, 'problems', selector)
  }

  /** The element in the form Studio stores it, with our own steadiest selector. */
  async selectionFor(target: Target, selector: string): Promise<StoredSelection> {
    const { screenToken } = await this.frames.call(target.frame, 'identity')
    return {
      method: 'ELEMENT_PICKER',
      selector,
      framePath: await this.frames.path(target.frame),
      shadowHosts: await this.frames.call(target.frame, 'hostPath', target.info.id),
      screenToken: target.info.kind === 'menu-item' ? null : screenToken,
    }
  }

  /** Finds a stored element as Apty would: in every shown frame its path leads to. */
  async lookUp(selection: StoredSelection): Promise<StoredLookup> {
    const frames = await this.frames.matching(selection.framePath)
    const hits: StoredLookup['hits'] = []
    let shown = 0
    for (const frame of frames) {
      try {
        if (!(await this.frames.isShown(frame))) continue
        shown++
        hits.push({ frame, result: await this.frames.call(frame, 'lookUp', selection) })
      } catch (error) {
        if (!isGone(error)) throw error
      }
    }
    return { frames: shown, hits }
  }

  /**
   * The same element after the page redrew it, or null. Only a single twin with the same label, kind, place
   * and code counts as the same.
   */
  async renew(target: Target): Promise<Target | null> {
    if (!target.frame.isDetached()) {
      const state = await this.state(target).catch((error: unknown) => {
        if (isAway(error)) return null
        throw error
      })
      if (state?.connected) return target
    }
    const key = ({ info }: Target) =>
      JSON.stringify([info.label, info.kind, info.section, info.menuPath, info.code])
    const twins = (await this.inventory()).filter(other => key(other) === key(target))
    return twins.length === 1 ? twins[0]! : null
  }

  /** Scrolls an element into view and waits for lists that redraw their rows on the way. */
  async show(target: Target): Promise<Target> {
    let current = target
    for (let attempt = 0; attempt < 3; attempt++) {
      if (await this.frames.call(current.frame, 'scrollIntoView', current.info.id))
        await sleep(80, this.signal)
      const renewed = await this.renew(current)
      if (!renewed) throw new AuthoringError(`"${target.info.label}" is no longer on the page.`)
      if (renewed.info.id === current.info.id && renewed.frame === current.frame) return current
      current = renewed
    }
    return current
  }

  /** Brings an element into view and finds a point that really reaches it, through every frame around it. */
  async aim(target: Target): Promise<HitTest & { x: number; y: number }> {
    const { frame, info } = target
    await this.frames.call(frame, 'scrollIntoView', info.id)
    for (let outer: Frame | null = frame; outer?.parentFrame(); outer = outer.parentFrame()) {
      const element = await inTime(outer.frameElement())
      await element.scrollIntoViewIfNeeded({ timeout: this.timing.action }).catch(() => undefined)
    }
    const handle = await this.frames.handle(frame, info.id)
    let previous = handle && (await inTime(handle.boundingBox()))
    const steady = await poll(
      async () => {
        await sleep(60, this.signal)
        const box = handle && (await inTime(handle.boundingBox()))
        const same = box && previous && Math.abs(box.x - previous.x) < 1 && Math.abs(box.y - previous.y) < 1
        previous = box
        return same ? box : null
      },
      { timeout: 3_000, interval: 60, signal: this.signal },
    )
    if (!steady) throw new AuthoringError(`"${info.label}" has no steady place on the screen.`)
    const hit = await this.frames.call(frame, 'hit', info.id)
    if (!hit.point) {
      throw new AuthoringError(
        `"${info.label}" is covered by ${hit.coveredBy ?? 'something else'}.`,
        'Close what covers it, then try again.',
      )
    }
    const x = steady.x + steady.width * hit.point.x
    const y = steady.y + steady.height * hit.point.y
    await this.assertFramesReach(frame, x, y, info.label)
    return { ...hit, x, y }
  }

  /** Something in an outer frame can cover the whole inner frame, which the inner frame cannot see. */
  private async assertFramesReach(frame: Frame, x: number, y: number, label: string): Promise<void> {
    for (let current: Frame | null = frame; current?.parentFrame(); current = current.parentFrame()) {
      const element = await inTime(current.frameElement())
      const box = await inTime(element.boundingBox())
      const parentBox = current.parentFrame()!.parentFrame()
        ? await inTime((await inTime(current.parentFrame()!.frameElement())).boundingBox())
        : { x: 0, y: 0 }
      if (!box || !parentBox) continue
      const covered = await inTime(
        element.evaluate(
          (node, point) => {
            let found = document.elementFromPoint(point.x, point.y)
            while (found?.shadowRoot) {
              const inner: Element | null = found.shadowRoot.elementFromPoint(point.x, point.y)
              if (!inner || inner === found) break
              found = inner
            }
            return found === null || found === node ? null : found.localName
          },
          { x: x - parentBox.x, y: y - parentBox.y },
        ),
      )
      if (covered) throw new AuthoringError(`"${label}" is behind a ${covered} on the page around it.`)
    }
  }

  /** What tells one screen of the application from another, as far as anything does. */
  async screenKey(): Promise<string> {
    const { main } = await this.screen()
    const { origin, pathname, hash } = new URL(this.page.url())
    const { heading, title, screenToken } = main.summary
    return JSON.stringify([origin, pathname, hash, main.frame.url(), heading, title, screenToken])
  }

  label(frame: Frame): string {
    return frameLabel(frame)
  }
}
