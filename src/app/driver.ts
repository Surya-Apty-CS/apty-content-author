import type { Dialog, Download, Frame, Page } from 'playwright'
import { KEYS, ONE_PRESS, RunControl, type Sends } from '../core/control.js'
import type { Box, LiveEvent, Speed } from '../core/live.js'
import { normalise, similarity } from '../core/text.js'
import type {
  ActionKind,
  ElementInfo,
  FrameSummary,
  LookupResult,
  StoredSelection,
  WatchedEvents,
} from '../core/types.js'
import { AuthoringError } from '../core/types.js'
import { poll, sleep } from '../core/wait.js'
import type { ElementState, HitTest, PressResult, Settings } from '../page/agent.js'
import { consequenceOf, isWorse } from '../policy/consequence.js'
import { getProfile, type AppProfile } from '../profiles/index.js'
import { frameDepth, frameLabel, FrameSet, isAway, isGone } from './frames.js'

export interface Target {
  frame: Frame
  info: ElementInfo
}

export interface Marked {
  target: Target
  box: Box | null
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

export interface LiveOptions {
  control: RunControl
  /** `panel` leaves the page alone and draws the pointer on the panel's picture only. */
  pointer: 'page' | 'panel'
  speed: () => Speed
  tell: (event: LiveEvent) => void
}

/** How long the pointer travels, and how long it then rests on the control before the press. */
const TRAVEL: Record<Speed, { travel: number; rest: number; key: number }> = {
  watch: { travel: 700, rest: 500, key: 40 },
  normal: { travel: 220, rest: 80, key: 25 },
  fast: { travel: 0, rest: 0, key: 5 },
}

export class AppDriver {
  readonly frames: FrameSet
  private surprises: Surprise[] = []
  private readonly expectedPages = new WeakSet<Page>()
  private readonly live: LiveOptions
  /** Goes up whenever a frame says it changed. An answer made for an older number has to be checked again. */
  private changes = 0
  private wake: Array<() => void> = []

  constructor(
    readonly page: Page,
    private settings: Settings,
    private readonly timing: Timing,
    private readonly signal: AbortSignal,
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
      const missing = this.timing.quiet - Math.min(...seen.map(({ quietFor }) => quietFor))
      if (!busy && !isLoading && (missing <= 0 || Date.now() > noisyAfter))
        return { ready: true, busy: false }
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
   */
  async inventoryWith(label: string, { scroll = true, timeout = 0 } = {}): Promise<Target[]> {
    const looksRight = (target: Target) =>
      similarity(label, target.info.label) >= 0.6 || normalise(target.info.code ?? '') === normalise(label)
    let seenAt = { version: -1, time: 0 }
    const inPlace = await poll(
      async () => {
        // Reading a large page again and again slows it down while it loads. Not every change is told, though.
        if (seenAt.version === this.version && Date.now() - seenAt.time < 1_000) return null
        seenAt = { version: this.version, time: Date.now() }
        const items = await this.inventory()
        return items.some(looksRight) ? items : null
      },
      { timeout, interval: 250, signal: this.signal },
    )
    if (inPlace) return inPlace
    const seen = await this.inventory()
    if (!scroll) return seen
    await this.scrollLists('start')
    for (let page = 0; page < 25; page++) {
      await sleep(120, this.signal)
      const items = await this.inventory()
      if (items.some(looksRight)) return items
      if (!(await this.scrollLists('next'))) break
    }
    await this.scrollLists('start')
    return seen
  }

  private async scrollLists(direction: 'start' | 'next'): Promise<boolean> {
    const moved = await this.inShown(frame => this.frames.call(frame, 'scrollList', direction))
    return moved.some(({ answer }) => answer)
  }

  state(target: Target): Promise<ElementState> {
    return this.frames.call(target.frame, 'state', target.info.id)
  }

  async refresh(target: Target): Promise<Target | null> {
    if (target.frame.isDetached()) return null
    const info = await this.frames.call(target.frame, 'describe', target.info.id)
    return info ? { frame: target.frame, info } : null
  }

  proposals(target: Target) {
    return this.frames.call(target.frame, 'propose', target.info.id)
  }

  /** The rows or cells that say this. Those that say nothing else come alone, if there are any. */
  async recordsWith(targets: readonly Target[], expected: string): Promise<Target[]> {
    const frames = [...new Set(targets.map(({ frame }) => frame))]
    const found = await Promise.all(
      frames.map(async frame => {
        const ids = targets.filter(target => target.frame === frame).map(({ info }) => info.id)
        const records = await this.frames.call(frame, 'recordsWith', ids, expected)
        return records.map(({ id, whole }) => ({
          target: targets.find(target => target.frame === frame && target.info.id === id)!,
          whole,
        }))
      }),
    )
    const all = found.flat()
    const best = all.some(({ whole }) => whole) ? all.filter(({ whole }) => whole) : all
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
      const element = await outer.frameElement()
      await element.scrollIntoViewIfNeeded({ timeout: this.timing.action }).catch(() => undefined)
    }
    const handle = await this.frames.handle(frame, info.id)
    let previous = await handle?.boundingBox()
    const steady = await poll(
      async () => {
        await sleep(60, this.signal)
        const box = (await handle?.boundingBox()) ?? null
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
      const element = await current.frameElement()
      const box = await element.boundingBox()
      const parentBox = current.parentFrame()!.parentFrame()
        ? await (await current.parentFrame()!.frameElement()).boundingBox()
        : { x: 0, y: 0 }
      if (!box || !parentBox) continue
      const covered = await element.evaluate(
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
      )
      if (covered) throw new AuthoringError(`"${label}" is behind a ${covered} on the page around it.`)
    }
  }

  /**
   * Moves the pointer to a control so that a person can follow, and takes it away again. The drawn pointer
   * travels; the real one goes straight to the control, because menus open and close under a passing pointer.
   */
  async pointTo(target: Target, x: number, y: number): Promise<void> {
    const { control, pointer, speed, tell } = this.live
    const { width, height } = await this.windowSize()
    tell({ type: 'pointer', x: x / width, y: y / height })
    const { travel, rest } = TRAVEL[speed()]
    if (travel === 0) return
    if (pointer === 'page') {
      const handle = await this.frames.handle(target.frame, target.info.id)
      const box = (await handle?.boundingBox()) ?? null
      await this.frames.call(this.page.mainFrame(), 'pointer', { x, y, box, milliseconds: travel })
    }
    try {
      await sleep(travel + rest, this.signal)
      await control.hold()
    } finally {
      await this.clearPointer()
    }
  }

  /**
   * For a press that is meant for Studio's picker alone. If the picker is no longer listening, because a
   * person pressed something first, the press would go to the application, past the gate.
   */
  async shielded(press: () => Promise<void>): Promise<void> {
    const shield = (up: boolean) =>
      Promise.allSettled(this.frames.all().map(frame => this.frames.call(frame, 'shield', up)))
    try {
      for (const put of await shield(true))
        if (put.status === 'rejected' && !isGone(put.reason)) throw put.reason
      await press()
    } finally {
      await shield(false)
    }
  }

  /** Where controls are on the window, with a numbered frame around each until `clearPointer`. */
  async mark(targets: readonly Target[]): Promise<Marked[]> {
    const { width, height } = await this.windowSize()
    const rects = await Promise.all(
      targets.map(async ({ frame, info }) => {
        const handle = await this.frames.handle(frame, info.id).catch(() => null)
        const box = (await handle?.boundingBox().catch(() => null)) ?? null
        return box && box.x < width && box.y < height && box.x + box.width > 0 && box.y + box.height > 0
          ? box
          : null
      }),
    )
    if (this.live.pointer === 'page' && targets.length > 0)
      await this.frames.call(this.page.mainFrame(), 'framed', rects)
    return targets.map((target, index) => {
      const box = rects[index] ?? null
      return {
        target,
        box: box && {
          x: box.x / width,
          y: box.y / height,
          width: box.width / width,
          height: box.height / height,
        },
      }
    })
  }

  /** What tells one screen of the application from another, as far as anything does. */
  async screenKey(): Promise<string> {
    const { main } = await this.screen()
    const { origin, pathname, hash } = new URL(this.page.url())
    const { heading, title, screenToken } = main.summary
    return JSON.stringify([origin, pathname, hash, main.frame.url(), heading, title, screenToken])
  }

  /** Nothing of ours may be on the page while something is captured, tested or judged. */
  async clearPointer(): Promise<void> {
    if (this.live.pointer !== 'page' || this.page.isClosed()) return
    const gone = await this.frames.call(this.page.mainFrame(), 'pointer', null).catch((error: unknown) => {
      if (isAway(error)) return true
      throw error
    })
    if (!gone) throw new AuthoringError('The pointer could not be taken off the page.')
  }

  private windowSize(): Promise<{ width: number; height: number }> {
    return this.page.mainFrame().evaluate(() => ({ width: innerWidth, height: innerHeight }))
  }

  watch(target: Target): Promise<void> {
    return this.frames.call(target.frame, 'watch', target.info.id)
  }

  /** Null when the element's frame went away with the action, taking its counts along. */
  async events(target: Target): Promise<WatchedEvents | null> {
    try {
      return await this.frames.call(target.frame, 'events', target.info.id)
    } catch (error) {
      if (isAway(error)) return null
      throw error
    }
  }

  /** The element as it is now, with what is needed to know it again. */
  private async exactly({ frame, info }: Target): Promise<Target> {
    const described = await this.frames.call(frame, 'describe', info.id)
    if (!described) throw new AuthoringError(`"${info.label}" is no longer on the page.`)
    return { frame, info: described }
  }

  /**
   * Presses something, and only that. Every frame is on guard meanwhile: the one with the element lets the
   * press through if the element is still what `target` says, and the others let none through.
   */
  private async press(
    { frame, info }: Target,
    action: () => Promise<void>,
    sends: Partial<Sends> = ONE_PRESS,
  ): Promise<void> {
    const { fingerprint, consequence } = info
    const inAll = <T>(work: (each: Frame) => Promise<T>): Promise<Array<T | null>> =>
      Promise.all(
        this.frames
          .all()
          .map(each => Promise.race([work(each).catch(() => null), sleep(1_000).then(() => null)])),
      )
    await inAll(each => (each === frame ? Promise.resolve() : this.frames.call(each, 'arm', null, null)))
    await this.frames.call(frame, 'arm', info.id, { fingerprint, consequence })
    const results = new Map<Frame, PressResult>()
    try {
      await this.live.control.acting(action, sends)
    } finally {
      await inAll(async each => results.set(each, await this.frames.call(each, 'disarm')))
    }
    if ([...results.values()].includes('blocked')) {
      throw new AuthoringError(
        `"${info.label}" changed right before it was pressed, so nothing was done.`,
        'Try again.',
      )
    }
    if ([...results.values()].includes('interrupted')) {
      throw new AuthoringError(
        `"${info.label}" changed while it was being pressed, so the press was cut short.`,
        'Look at the application before you go on: it may have done something.',
      )
    }
    if (results.get(frame) === 'unseen') {
      throw new AuthoringError(
        `Something else took the press meant for "${info.label}".`,
        'Look at the application before you go on: it may have done something.',
      )
    }
  }

  /** Carries out one step the way a person would. `check` sees the element as it is right before the action, and stops it by throwing. */
  async perform(
    wanted: Target,
    action: ActionKind,
    data: string | null,
    check?: (target: Target) => Promise<void>,
  ): Promise<void> {
    const { control } = this.live
    await control.checkpoint()
    const target = await this.show(wanted)
    const { info } = target
    const enabled = await poll(async () => (await this.state(target)).enabled, {
      timeout: 5_000,
      signal: this.signal,
    })
    if (!enabled) {
      throw new AuthoringError(
        `"${info.label}" is greyed out.`,
        'An earlier step may be missing, or this user may not have the right to use it.',
      )
    }
    const seen = await this.aim(target)
    await this.pointTo(target, seen.x, seen.y)
    // The page can have moved while the pointer was on its way.
    const { x, y } = await this.aim(target)
    const now = await this.exactly(target)
    await check?.(now)
    await control.whole(() => this.act(now, action, data, { x, y }))
    await this.settle()
    await this.confirm(target, action, data)
  }

  private async act(
    now: Target,
    action: ActionKind,
    data: string | null,
    { x, y }: { x: number; y: number },
  ): Promise<void> {
    const { mouse, keyboard } = this.page
    switch (action) {
      case 'click':
        await this.press(now, () => mouse.click(x, y))
        break
      case 'right-click':
        await this.press(now, () => mouse.click(x, y, { button: 'right' }))
        break
      case 'hover':
        await mouse.move(x, y)
        break
      case 'press-enter':
        await (await this.frames.handle(now.frame, now.info.id))?.focus()
        await this.press(now, () => keyboard.press('Enter'), KEYS)
        break
      case 'check':
      case 'uncheck':
        if ((await this.state(now)).checked !== (action === 'check'))
          await this.press(now, () => mouse.click(x, y))
        break
      case 'type':
      case 'date':
      case 'lookup':
        await this.enter(now, data ?? '', x, y)
        break
      case 'select':
        await this.choose(now, data ?? '', x, y)
        break
    }
  }

  private async enter(target: Target, value: string, x: number, y: number): Promise<void> {
    const { info, frame } = target
    if (info.readOnly) {
      throw new AuthoringError(
        `"${info.label}" cannot be typed in.`,
        'It may need its lookup button instead.',
      )
    }
    const handle = (await this.frames.handle(frame, info.id))!
    const native = info.type === 'date' || info.type === 'time' || info.type === 'month'
    if (native) {
      await this.live.control.acting(() => handle.fill(value, { timeout: this.timing.action }))
    } else {
      await this.press(target, () => this.page.mouse.click(x, y))
      await handle.focus()
      if (!(await this.state(target)).focused) {
        throw new AuthoringError(
          `"${info.label}" did not keep the cursor, so nothing was typed.`,
          'Something may have opened in front of it.',
        )
      }
      const { control, speed } = this.live
      await control.acting(async () => {
        await this.page.keyboard.press('ControlOrMeta+A')
        await this.page.keyboard.press('Delete')
      }, KEYS)
      const { dataEntry } = await this.profileOf(frame)
      // Typed key by key, a line break is the Enter key, which submits some forms.
      const isOneLine = !/[\r\n]/.test(value)
      await control.acting(
        () =>
          dataEntry === 'type' && isOneLine
            ? this.page.keyboard.type(value, { delay: TRAVEL[speed()].key })
            : this.page.keyboard.insertText(value),
        KEYS,
      )
    }
    await this.live.control.acting(() => this.page.keyboard.press('Tab'), KEYS)
  }

  private async profileOf(frame: Frame): Promise<AppProfile> {
    const { profileId } = await this.frames.call(frame, 'identity')
    return getProfile(profileId, this.settings.overrides)
  }

  private async choose(target: Target, value: string, x: number, y: number): Promise<void> {
    const handle = (await this.frames.handle(target.frame, target.info.id))!
    if (target.info.tag === 'select') {
      const chosen = await this.live.control
        .acting(() => handle.selectOption({ label: value }, { timeout: this.timing.action }))
        .catch(() => [])
      if (chosen.length === 0)
        throw new AuthoringError(`"${target.info.label}" has no choice named "${value}".`)
      return
    }
    await this.press(target, () => this.page.mouse.click(x, y))
    const option = await poll(
      async () => {
        const options = (await this.inventory()).filter(({ info }) =>
          ['option', 'menu-item'].includes(info.kind),
        )
        const exact = options.filter(({ info }) => normalise(info.label) === normalise(value))
        return exact.length === 1 ? exact[0] : null
      },
      { timeout: 5_000, interval: 200, signal: this.signal },
    )
    if (!option) {
      await this.live.control.acting(() => this.page.keyboard.press('Escape'), KEYS)
      throw new AuthoringError(`The list of "${target.info.label}" shows no single choice named "${value}".`)
    }
    const chosen = await this.exactly(option)
    // The gate judged the words of the choice. Its code can say more than they do.
    const byWords = consequenceOf(
      { ...chosen.info, label: value, code: null },
      await this.profileOf(chosen.frame),
    )
    if (isWorse(chosen.info.consequence, byWords)) {
      await this.live.control.acting(() => this.page.keyboard.press('Escape'), KEYS)
      throw new AuthoringError(`The choice "${value}" may commit or remove something, so it was not made.`)
    }
    if (
      normalise(chosen.info.label) !== normalise(value) ||
      chosen.info.kind !== option.info.kind ||
      chosen.info.consequence !== option.info.consequence
    ) {
      throw new AuthoringError(`The choice "${value}" changed before it could be made.`, 'Try again.')
    }
    const point = await this.aim(chosen)
    await this.press(chosen, () => this.page.mouse.click(point.x, point.y))
  }

  /** Fields sometimes drop or rewrite what was typed, so the result is read back. */
  private async confirm(target: Target, action: ActionKind, data: string | null): Promise<void> {
    if (!['type', 'date', 'lookup', 'select', 'check', 'uncheck'].includes(action)) return
    try {
      const state = await this.state(target)
      if (!state.connected) return
      if (action === 'check' || action === 'uncheck') {
        if (state.checked !== null && state.checked !== (action === 'check')) {
          throw new AuthoringError(`"${target.info.label}" did not change.`)
        }
        return
      }
      const matches = await poll(
        () => this.frames.call(target.frame, 'valueMatches', target.info.id, data ?? ''),
        {
          timeout: 3_000,
          signal: this.signal,
        },
      )
      if (!matches) {
        throw new AuthoringError(
          `"${target.info.label}" did not keep the sample value.`,
          'The application may have rejected or reformatted it.',
        )
      }
    } catch (error) {
      if (!isAway(error)) throw error
    }
  }

  /** Moves the pointer away so that hover styles do not end up in a check. */
  async restPointer(): Promise<void> {
    await this.clearPointer()
    await this.page.mouse.move(1, 1)
    await sleep(80, this.signal)
  }

  label(frame: Frame): string {
    return frameLabel(frame)
  }
}
