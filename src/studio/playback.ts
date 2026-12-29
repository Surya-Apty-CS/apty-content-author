import type { Frame, Locator } from 'playwright'
import { answering, ask } from '../browser/answers.js'
import { ONE_PRESS } from '../core/control.js'
import type { Highlight } from '../core/settings.js'
import { squash } from '../core/text.js'
import { Drawing } from './drawing.js'
import { BROKEN_STEP, MARKERS, PREVIEW_KEYS } from './markers.js'
import { guardSaves } from './saves.js'

export type PreviewSign =
  | { kind: 'balloon'; stepName: string; frame: Frame; hasNext: boolean; hasDone: boolean }
  | { kind: 'broken'; order: number }

/** Plays the draft on the application, and reads what the preview shows there. */
export class Playback extends Drawing {
  protected readonly savingOnly = guardSaves(this.popup)

  /** A preview left over from before would answer in place of this one. */
  private async forgetOldPreview(): Promise<void> {
    await this.popup.evaluate(keys => chrome.storage.local.remove(keys), PREVIEW_KEYS).catch(() => undefined)
  }

  /** Studio saves first what was changed in the workflow that is open. `ownId` is the ID of the draft to play. */
  async startPreview(ownId: string | null): Promise<void> {
    await this.bringToFront(this.popup)
    await this.closeStep()
    await this.stopPreview()
    await this.forgetOldPreview()
    const draft = this.at(MARKERS.workflow.previewDraft)
    await this.savingOnly(ownId, async () => {
      await this.pressFleeting('the preview menu is open', async () => {
        if (!(await draft.isVisible()))
          await this.shown(MARKERS.workflow.preview)
            .click({ timeout: 2_000 })
            .catch(() => undefined)
        return draft
      })
      await this.until('the preview has started', () => this.isShown(MARKERS.workflow.previewStop))
    })
    await this.bringToFront(this.hostPage)
  }

  async stopPreview(): Promise<void> {
    const isOver = async () => !(await this.isShown(MARKERS.workflow.previewStop))
    if (await isOver()) return
    await this.control.hold()
    // After its last step a preview ends by itself, and that can be just before the press.
    await this.until('the preview has ended', async () => {
      if (await isOver()) return true
      await this.shown(MARKERS.workflow.previewStop)
        .click({ timeout: 1_000 })
        .catch(() => undefined)
      return isOver()
    })
  }

  isPreviewing(): Promise<boolean> {
    return this.isShown(MARKERS.workflow.previewStop)
  }

  private balloonIn(frame: Frame): Locator {
    const { balloon, message, layout } = MARKERS.playback
    const any = [balloon, message, layout].map(marker => `[data-qa="${marker}"]`).join(', ')
    return frame.locator(any).filter({ visible: true }).first()
  }

  /** What the preview shows on the application right now, in whichever frame it shows it. */
  async previewSign(): Promise<PreviewSign | null> {
    for (const frame of answering(this.hostPage)) {
      const sign = await ask(frame, () => this.signIn(frame)).catch(() => null)
      if (sign) return sign
    }
    return null
  }

  private async signIn(frame: Frame): Promise<PreviewSign | null> {
    const balloon = this.balloonIn(frame)
    if (await balloon.isVisible()) {
      // Read in one go and with a short limit: a balloon can go at any moment.
      const stepName = await balloon.evaluate(
        (element, name) => {
          const holder = element.hasAttribute(name) ? element : element.querySelector(`[${name}]`)
          return holder?.getAttribute(name) ?? (element as HTMLElement).innerText
        },
        MARKERS.playback.stepName,
        { timeout: 500 },
      )
      return {
        kind: 'balloon',
        stepName: squash(stepName),
        frame,
        hasNext: await this.isShown(MARKERS.playback.next, frame),
        hasDone: await this.isShown(MARKERS.playback.done, frame),
      }
    }
    for (const card of await frame.locator('[data-qa^="workflow-recovery["]').all()) {
      const order = BROKEN_STEP.exec((await card.getAttribute('data-qa')) ?? '')?.[1]
      // Without a stored picture, Studio leaves the card empty.
      if (order) return { kind: 'broken', order: Number(order) }
    }
    return null
  }

  /** How many of nine points of the balloon a user can really see. A dropdown can lie over it. */
  balloonReach(frame: Frame): Promise<number> {
    return this.balloonIn(frame).evaluate(balloon => {
      const { left, top, width, height } = balloon.getBoundingClientRect()
      const parts = [0.1, 0.5, 0.9]
      const isBalloon = (found: Element | null) => {
        for (let at = found; at;) {
          if (at === balloon || at.contains(balloon) || balloon.contains(at))
            return at !== document.body && at !== document.documentElement
          if (at.localName.startsWith('apty-')) return true
          const root = at.getRootNode()
          at = root instanceof ShadowRoot ? root.host : null
        }
        return false
      }
      return parts
        .flatMap(x => parts.map(y => ({ x: left + width * x, y: top + height * y })))
        .filter(
          ({ x, y }) =>
            x >= 0 &&
            y >= 0 &&
            x < innerWidth &&
            y < innerHeight &&
            isBalloon(document.elementFromPoint(x, y)),
        ).length
    })
  }

  /** Which of these custom actions the balloon does not show. They are looked at and never pressed. */
  async missingButtons(frame: Frame, labels: readonly string[]): Promise<string[]> {
    const balloon = this.balloonIn(frame)
    const shown = await Promise.all(
      labels.map(label => balloon.getByText(label, { exact: true }).first().isVisible()),
    )
    return labels.filter((_, index) => !shown[index])
  }

  /** The highlight is drawn in the frame of its element, which need not be the balloon's. */
  async showsHighlight(highlight: Highlight): Promise<boolean> {
    const marker = highlight === 'focus' ? MARKERS.playback.focus : MARKERS.playback.highlight
    for (const frame of answering(this.hostPage))
      if ((await ask(frame, () => this.at(marker, frame).count()).catch(() => 0)) > 0) return true
    return false
  }

  async pressPreviewButton(frame: Frame, button: 'next' | 'done'): Promise<void> {
    await this.control.checkpoint()
    await this.control.acting(
      () => this.shown(MARKERS.playback[button], frame).click({ timeout: this.timing.action }),
      ONE_PRESS,
    )
  }
}
