import type { Frame } from 'playwright'
import { KEYS, ONE_PRESS, type Sends } from '../core/control.js'
import type { Box, Speed } from '../core/live.js'
import { normalise } from '../core/text.js'
import {
  AuthoringError,
  TYPING,
  ValueRefused,
  type ActionKind,
  type ElementInfo,
  type WatchedEvents,
} from '../core/types.js'
import { poll, sleep } from '../core/wait.js'
import type { Judged, PressResult } from '../page/guard.js'
import { consequenceOf, isKnownByPicture, isWorse } from '../policy/consequence.js'
import { getProfile, type AppProfile } from '../profiles/index.js'
import { isEmpty } from '../browser/answers.js'
import { isAway, isGone } from './frames.js'
import { AppScreen, type Target } from './screen.js'

export interface Marked {
  target: Target
  box: Box | null
}

/** How long the pointer travels, and how long it then rests on the control before the press. */
const TRAVEL: Record<Speed, { travel: number; rest: number; key: number }> = {
  watch: { travel: 700, rest: 500, key: 40 },
  normal: { travel: 220, rest: 80, key: 25 },
  fast: { travel: 0, rest: 0, key: 5 },
}

/** How long a list may take to show its choices. */
const CHOICES = 5_000
/** How long a control gets to look different with the pointer on it. */
const HOVER = 80

const changedBefore = ({ label }: ElementInfo): AuthoringError =>
  new AuthoringError(`"${label}" changed right before it was pressed, so nothing was done.`, 'Try again.')

/** Works the application as a person would. Every press waits for the control, and is guarded in the page. */
export class AppDriver extends AppScreen {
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
      Promise.allSettled(
        this.frames.all().map(frame =>
          this.frames.call(frame, 'shield', up).catch((error: unknown) => {
            // Nothing can be pressed where there is no document.
            if (!isEmpty(frame)) throw error
          }),
        ),
      )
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
    expected: Judged | typeof TYPING = { fingerprint: info.fingerprint, consequence: info.consequence },
  ): Promise<void> {
    const inAll = <T>(work: (each: Frame) => Promise<T>): Promise<Array<T | null>> =>
      Promise.all(
        this.frames
          .all()
          .map(each => Promise.race([work(each).catch(() => null), sleep(1_000).then(() => null)])),
      )
    await inAll(each => (each === frame ? Promise.resolve() : this.frames.call(each, 'arm', null, null)))
    await this.frames.call(frame, 'arm', info.id, expected)
    const results = new Map<Frame, PressResult>()
    this.actedAt = Date.now()
    try {
      await this.live.control.acting(action, sends)
    } finally {
      await inAll(async each => results.set(each, await this.frames.call(each, 'disarm')))
    }
    if ([...results.values()].includes('blocked')) {
      throw changedBefore(info)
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

  /**
   * A control as it is with the pointer on it, where many pictures change. The pointer stays there, so that a person
   * sees what they are asked about, and because some controls are there only as long as it does. Null when the control
   * cannot be reached, or stays another one than `target` when the pointer has left it again.
   */
  async pointedAt(target: Target): Promise<Target | null> {
    await this.live.control.hold()
    try {
      const shown = await this.show(target)
      const { x, y } = await this.aim(shown)
      const pointed = async () => {
        await this.page.mouse.move(x, y)
        await sleep(HOVER, this.signal)
        return this.exactly(shown)
      }
      const seen = await pointed()
      const { fingerprint } = target.info
      if (seen.info.fingerprint === fingerprint) return seen
      await this.restPointer()
      return (await this.exactly(shown)).info.fingerprint === fingerprint ? await pointed() : null
    } catch (error) {
      if (!(error instanceof AuthoringError)) throw error
      return null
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
    let now = await this.exactly(target)
    if (['click', 'right-click'].includes(action) && isKnownByPicture(now.info)) {
      const { label, consequence, fingerprint } = now.info
      await this.page.mouse.move(x, y)
      await sleep(HOVER, this.signal)
      now = await this.exactly(target)
      // Whether another picture is the one that a person allowed is for `check` to say.
      const isSame = now.info.label === label && now.info.consequence === consequence
      if (!isSame || (!check && now.info.fingerprint !== fingerprint)) throw changedBefore(now.info)
    }
    await check?.(now)
    const done = await control.whole(() => this.act(now, action, data, { x, y }))
    await this.settle()
    await this.confirm(done, action, data)
  }

  /** Returns the control as it is then. A field can be another element after it was filled in. */
  private async act(
    now: Target,
    action: ActionKind,
    data: string | null,
    { x, y }: { x: number; y: number },
  ): Promise<Target> {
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
        return this.enter(now, data ?? '', x, y)
      case 'select':
        // It has no list to choose from.
        if (now.info.kind === 'text' && !now.info.readOnly) return this.enter(now, data ?? '', x, y)
        await this.choose(now, data ?? '', x, y)
        break
    }
    return now
  }

  private async enter(target: Target, value: string, x: number, y: number): Promise<Target> {
    const { info, frame } = target
    if (info.readOnly) {
      throw new ValueRefused(`"${info.label}" cannot be typed in.`, 'It may need its lookup button instead.')
    }
    const handle = (await this.frames.handle(frame, info.id))!
    let field = target
    const { dataEntry, filtersOnEnter } = await this.profileOf(frame)
    const native = info.type === 'date' || info.type === 'time' || info.type === 'month'
    if (native) {
      await this.live.control.acting(() => handle.fill(value, { timeout: this.timing.action }))
    } else {
      await this.press(target, () => this.page.mouse.click(x, y))
      await handle.focus()
      const assertCursor = async (typed = '') => {
        if ((await this.state(field)).focused) return
        // Some applications draw the field again after each key. It is the same one if it holds what was typed.
        const again = await this.renew(field)
        if (
          again &&
          (await this.state(again)).focused &&
          (await this.frames.call(again.frame, 'holds', again.info.id, typed))
        ) {
          field = again
          return
        }
        throw new AuthoringError(
          `"${info.label}" did not keep the cursor, so it was not filled in.`,
          'Something may have opened in front of it.',
        )
      }
      await assertCursor()
      const { control, speed } = this.live
      await control.acting(async () => {
        await this.page.keyboard.press('ControlOrMeta+A')
        await this.page.keyboard.press('Delete')
      }, KEYS)
      // Typed key by key, a line break is the Enter key, which submits some forms.
      const isOneLine = !/[\r\n]/.test(value)
      const { keyboard } = this.page
      await control.acting(async () => {
        if (dataEntry !== 'type' || !isOneLine) return keyboard.insertText(value)
        let typed = ''
        for (const letter of value) {
          // A message can open halfway and take the cursor to one of its buttons.
          await assertCursor(typed)
          typed += letter
          // The space key would press that button, so it is guarded like a press.
          await (letter === ' '
            ? this.press(field, () => keyboard.press('Space'), KEYS, TYPING)
            : keyboard.type(letter))
          await sleep(TRAVEL[speed()].key, this.signal)
        }
      }, KEYS)
      if (filtersOnEnter && info.kind === 'filter') {
        await assertCursor(value)
        field = await this.exactly(field)
        await this.press(field, () => keyboard.press('Enter'), KEYS)
        return field
      }
    }
    this.actedAt = Date.now()
    await this.live.control.acting(() => this.page.keyboard.press('Tab'), KEYS)
    return field
  }

  private async profileOf(frame: Frame): Promise<AppProfile> {
    const { profileId } = await this.frames.call(frame, 'identity')
    return getProfile(profileId, this.settings.overrides)
  }

  private async choose(target: Target, value: string, x: number, y: number): Promise<void> {
    const handle = (await this.frames.handle(target.frame, target.info.id))!
    if (target.info.tag === 'select') {
      const chosen = await this.live.control
        .acting(() => handle.selectOption({ label: value }, { timeout: CHOICES }))
        .catch(() => [])
      if (chosen.length === 0)
        throw new ValueRefused(`"${target.info.label}" has no choice named "${value}".`)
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
      { timeout: CHOICES, interval: 200, signal: this.signal },
    )
    if (!option) {
      await this.live.control.acting(() => this.page.keyboard.press('Escape'), KEYS)
      throw new ValueRefused(`The list of "${target.info.label}" shows no single choice named "${value}".`)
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
        throw new ValueRefused(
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
    await sleep(HOVER, this.signal)
  }
}
