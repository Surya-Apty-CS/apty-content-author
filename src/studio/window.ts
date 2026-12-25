import type { Frame, Locator, Page } from 'playwright'
import { ONE_PRESS, RunControl } from '../core/control.js'
import { escapeRegExp } from '../core/text.js'
import { AuthoringError } from '../core/types.js'
import { poll } from '../core/wait.js'
import { dropdown, MARKERS } from './markers.js'

export interface StudioTiming {
  action: number
  screen: number
  save: number
  /** How long a person gets to sign in. */
  signIn: number
  /** How long Studio holds on to a pick when its own answer to it gets lost. */
  pickHold: number
}

export const DEFAULT_STUDIO_TIMING: StudioTiming = {
  action: 15_000,
  screen: 60_000,
  save: 90_000,
  signIn: 10 * 60_000,
  pickHold: 10_400,
}

/** The plan names something that is not in Studio. A person can make it there, or do without it. */
export class NotInStudio extends AuthoringError {
  constructor(
    readonly item: string,
    message: string,
  ) {
    super(message, 'Make it in Studio, or leave it out.')
    this.name = 'NotInStudio'
  }
}

const exactly = (text: string): RegExp => new RegExp(`^\\s*${escapeRegExp(text)}\\s*$`)

/** Runs in Studio's page. */
function showOrPress(markers: { part: string; button: string | null }): 'part' | 'pressed' | null {
  const shown = (marker: string) =>
    [...document.querySelectorAll<HTMLElement>(`[data-qa="${marker}"]`)].find(element =>
      element.checkVisibility({ visibilityProperty: true }),
    )
  if (shown(markers.part)) return 'part'
  const button = markers.button ? shown(markers.button) : undefined
  if (!button || button.matches(':disabled')) return null
  button.click()
  return 'pressed'
}

/** Finding, waiting for and pressing what Studio shows. */
export class StudioWindow {
  protected host: Page | null = null

  constructor(
    readonly popup: Page,
    protected readonly timing: StudioTiming,
    protected readonly signal: AbortSignal,
    protected readonly control: RunControl = RunControl.from(signal),
  ) {}

  protected at(marker: string, root: Page | Locator | Frame = this.popup): Locator {
    return root.locator(`[data-qa="${marker}"]`)
  }

  protected shown(marker: string, root: Page | Locator | Frame = this.popup): Locator {
    return this.at(marker, root).filter({ visible: true }).first()
  }

  protected isShown(marker: string, root: Page | Locator | Frame = this.popup): Promise<boolean> {
    return this.shown(marker, root)
      .isVisible()
      .catch(() => false)
  }

  protected async until(
    what: string,
    ask: () => Promise<boolean>,
    timeout = this.timing.screen,
    advice?: string,
  ): Promise<void> {
    const reached = await poll(
      async () => {
        if (await this.isShown(MARKERS.common.signInAgain)) {
          throw new AuthoringError('Studio signed you out.', 'Sign in again, then resume the run.')
        }
        return ask()
      },
      { timeout, interval: 150, signal: this.signal },
    )
    if (!reached) throw new AuthoringError(`Studio did not get to this point: ${what}.`, advice)
  }

  protected async click(marker: string, root?: Page | Locator): Promise<void> {
    await this.control.hold()
    await this.control.acting(
      () => this.shown(marker, root).click({ timeout: this.timing.action }),
      root === this.host ? ONE_PRESS : {},
    )
  }

  /**
   * Presses what only shows for a while, such as an entry of a menu. Studio can draw anew at any moment, and it is
   * gone then. So it is brought up again, rather than waited for.
   */
  protected async pressFleeting(what: string, bringUp: () => Promise<Locator>): Promise<void> {
    await this.control.hold()
    await this.until(what, async () => {
      return this.isPressed(await bringUp())
    })
  }

  /**
   * Shows a part of Studio by its button, unless it comes by itself: when capturing ends, Studio becomes wider, opens
   * some parts, and takes their buttons away. The same button can mean something else then, so looking and pressing
   * are one moment in the page.
   */
  protected async show(what: string, part: string, button: string): Promise<void> {
    await this.control.hold()
    let isPressed = false
    await this.until(what, async () => {
      const seen = await this.popup.evaluate(showOrPress, { part, button: isPressed ? null : button })
      isPressed ||= seen === 'pressed'
      return seen === 'part'
    })
  }

  /**
   * Whether something could be pressed. The waiting is a press on trial: a real one whose time ran out can have been
   * made all the same, and must not be made twice.
   */
  private async isPressed(entry: Locator): Promise<boolean> {
    try {
      await entry.click({ timeout: 1_500, trial: true })
    } catch {
      return false
    }
    return entry.click({ timeout: 5_000 }).then(
      () => true,
      // The press itself comes last. Unless it was held back and tried again, Studio has it and is only slow to answer.
      (error: Error) => /performing click action(?![\s\S]*retrying click action)/.test(error.message),
    )
  }

  /** Bringing a window to the front would take it from a person who is at work in another. */
  protected async bringToFront(page: Page): Promise<void> {
    await this.control.hold()
    await page.bringToFront()
  }

  protected get hostPage(): Page {
    if (!this.host || this.host.isClosed()) throw new AuthoringError('The application tab is closed.')
    return this.host
  }

  /** The input itself, whether Studio marked it or the box around it. */
  protected input(marker: string): Locator {
    return this.popup.locator(`input[data-qa="${marker}"], [data-qa="${marker}"] input`).first()
  }

  /** What lies highest on the drawing comes first there. The order in the page can be another one. */
  protected async fromTheTop(all: Locator): Promise<Locator[]> {
    const heights = await all.evaluateAll(found => found.map(one => one.getBoundingClientRect().top))
    return heights
      .map((top, index) => ({ top, index }))
      .toSorted((a, b) => a.top - b.top)
      .map(({ index }) => all.nth(index))
  }

  /** Chooses an entry of one of Studio's lists by what it says. */
  protected async choose(list: string, wanted: string): Promise<void> {
    const part = (name: string) => this.popup.locator(dropdown(list, name))
    const box = part('dropdown').first()
    await box.click({ timeout: this.timing.action })
    const option = part('option-').filter({ hasText: exactly(wanted) })
    const usable = part('option-').and(this.popup.locator(':not([aria-disabled="true"])'))
    const appears = async () => {
      let filledSince = 0
      const seen = await poll(
        async () => {
          if ((await option.count()) > 0) return 'found'
          // A list can open before Studio has fetched what belongs in it.
          if ((await usable.count()) > 0) filledSince ||= Date.now()
          return filledSince && Date.now() - filledSince > 1_500 ? 'not there' : null
        },
        { timeout: this.timing.action, interval: 100, signal: this.signal },
      )
      return seen === 'found'
    }
    let found = await appears()
    const search = part('search-field').first()
    if (!found && (await search.isVisible())) {
      await search.locator('input').or(search).last().fill(wanted)
      found = await appears()
    }
    const count = found ? await option.count() : 0
    const isLocked = count === 1 && (await option.getAttribute('aria-disabled')) === 'true'
    if (count !== 1 || isLocked) {
      await this.popup.keyboard.press('Escape')
      throw new NotInStudio(
        wanted,
        isLocked
          ? `Studio shows "${wanted}" in grey, so it cannot be chosen.`
          : count === 0
            ? `Studio has no "${wanted}" to choose from.`
            : `Studio has more than one "${wanted}".`,
      )
    }
    await option.click({ timeout: this.timing.action })
    await this.until(`"${wanted}" is chosen`, async () => (await option.count()) === 0)
  }
}
