import type { Locator } from 'playwright'
import { STUDIO_DEFAULTS, type Settings } from '../core/settings.js'
import { squash } from '../core/text.js'
import { AuthoringError } from '../core/types.js'
import { poll, sleep } from '../core/wait.js'
import { StepForm, type StepSettings } from './form.js'
import { BRANCH_LISTS, BRANCH_OUTCOMES, MARKERS, MESSAGE_TEXT } from './markers.js'

/** Where a branch leads, in the names Studio shows. */
export type BranchWay =
  { to: 'end' } | { to: 'step'; step: string } | { to: 'workflow'; workflow: string; step: string }

/** The drawing of the workflow: its steps, messages and branches. */
export class Drawing extends StepForm {
  /** Whether Studio may still be busy with the last save. */
  protected hasSaved = false

  /** Steps and messages. Branches are no cards, although they count in Studio's numbers. */
  stepCount(): Promise<number> {
    return this.at(MARKERS.workflow.step).count()
  }

  /** The same count, wherever Studio is right now: only the drawing shows the steps. */
  async countSteps(): Promise<number> {
    await this.showCanvas()
    return this.stepCount()
  }

  private async countBranches(): Promise<number> {
    await this.showCanvas()
    return this.at(MARKERS.workflow.branch).count()
  }

  /**
   * The answer to a save takes the place of what is on the screen, and a change made just before that is lost.
   * After a pause, Studio also compares the two, and until then it takes the draft for one with changes.
   */
  protected async letSaveSettle(): Promise<void> {
    if (!this.hasSaved) return
    this.hasSaved = false
    const save = this.shown(MARKERS.workflow.save)
    let greySince = 0
    await poll(
      async () => {
        if (!(await save.isVisible())) return true
        if (await save.isEnabled()) greySince = 0
        else greySince ||= Date.now()
        return greySince > 0 && Date.now() - greySince > 500
      },
      { timeout: 5_000, interval: 50, signal: this.signal },
    )
  }

  protected async showCanvas(balloons = false): Promise<void> {
    await this.bringToFront(this.popup)
    await this.letSaveSettle()
    if (await this.isShown(MARKERS.workflow.stepDone)) await this.closeStep()
    if (!(await this.isShown(MARKERS.workflow.canvas))) await this.click(MARKERS.form.back)
    await this.until('the workflow drawing is open', () => this.isShown(MARKERS.workflow.canvas))
    const input = this.input(MARKERS.workflow.balloons)
    if ((await input.count()) > 0 && (await input.isChecked()) !== balloons)
      await input.click({ timeout: this.timing.action })
  }

  /**
   * Moves the drawing until nothing lies over `item`. It is no page that scrolls: only the wheel moves it, and
   * Studio undoes everything else. So whatever is outside of the window cannot be pressed, however long one waits.
   */
  private async uncover(item: Locator): Promise<void> {
    const canvas = this.shown(MARKERS.workflow.canvas)
    const { mouse } = this.popup
    const boxOf = (of: Locator) => of.boundingBox({ timeout: 500 }).catch(() => null)
    await poll(
      async () => {
        const [whole, box] = await Promise.all([boxOf(canvas), boxOf(item)])
        if (!whole || !box) return false
        const isFree = await item.evaluate(element => {
          const { left, top, width, height } = element.getBoundingClientRect()
          return element.contains(document.elementFromPoint(left + width / 2, top + height / 2))
        })
        if (isFree) return true
        const middle = whole.y + whole.height / 2
        // At the edge of the drawing there is nothing that would take the wheel for itself.
        await mouse.move(whole.x + 5, middle)
        await mouse.wheel(
          box.x + box.width / 2 - (whole.x + whole.width / 2),
          box.y + box.height / 2 - middle,
        )
        return false
      },
      { timeout: 3_000, interval: 100, signal: this.signal },
    )
  }

  /** Presses something on the drawing, wherever that shows it. */
  private pressOnDrawing(what: string, find: () => Promise<Locator> | Locator): Promise<void> {
    return this.pressFleeting(what, async () => {
      const item = await find()
      await this.uncover(item)
      return item
    })
  }

  protected stepCard(order: number): Locator {
    return this.at(MARKERS.workflow.step).filter({
      has: this.at(MARKERS.workflow.stepLabel).filter({ hasText: new RegExp(`^\\s*${order}\\.\\s`) }),
    })
  }

  protected async openStep(order: number): Promise<void> {
    await this.showCanvas()
    const card = this.stepCard(order)
    await this.until(`step ${order} is on the drawing`, async () => (await card.count()) === 1)
    const title = this.at(MARKERS.workflow.stepLabel, card)
    const label = squash((await title.textContent()) ?? '')
    // Never the middle of the card: that can be its menu, which holds "Delete".
    await this.pressOnDrawing(`step ${order} is opened`, () => title)
    const name = this.at(MARKERS.workflow.stepName)
    // The panel of the step before can still be up, and typing into it would change the wrong step.
    await this.until(`the settings of step ${order} are open`, async () => {
      const shown = await name.inputValue({ timeout: 500 }).catch(() => null)
      return shown !== null && label === squash(`${order}. ${shown}`)
    })
  }

  /** `entered` are the settings that were entered last, or nothing for a step as Studio made it. */
  async configureStep(order: number, settings: StepSettings, entered: Settings | null = null): Promise<void> {
    await this.openStep(order)
    await this.closeStep(await this.fillStep(settings, entered ?? STUDIO_DEFAULTS))
  }

  /** Studio asks before it deletes anything. */
  private async confirmDeleting(what: string, isGone: () => Promise<boolean>): Promise<void> {
    await this.until(what, async () => {
      if (await this.isShown(MARKERS.common.deleteYes))
        await this.click(MARKERS.common.deleteYes).catch(() => undefined)
      return isGone()
    })
  }

  /** Presses an entry in the menu of one step. One that is open already can belong to another step. */
  protected async pressInStepMenu(order: number, item: string): Promise<void> {
    const entry = this.shown(item)
    await this.pressFleeting(`the menu of step ${order} is used`, async () => {
      if (await entry.isVisible()) await this.popup.keyboard.press('Escape')
      const more = this.shown(MARKERS.workflow.stepMore, this.stepCard(order))
      await this.uncover(more)
      await more.click({ timeout: 1_500 }).catch(() => undefined)
      return entry
    })
  }

  async deleteStep(order: number): Promise<void> {
    await this.showCanvas()
    const before = await this.stepCount()
    await this.pressInStepMenu(order, MARKERS.workflow.stepDelete)
    await this.confirmDeleting(
      `step ${order} is deleted`,
      async () => (await this.stepCount()) === before - 1,
    )
  }

  /**
   * Opens the menu between two steps, until `item` is in sight: `index` steps stand above it. Without one, it is
   * the last place. Studio draws anew after a change, and a menu that opened just before that is gone again.
   */
  protected async openPlusMenu(index: number | null, item: string): Promise<Locator> {
    await this.showCanvas()
    const entry = this.at(item)
    const opened = await poll(
      async () => {
        const places = await this.fromTheTop(this.at(MARKERS.workflow.plus))
        const place = index === null ? places.at(-1) : places[index]
        if (place && !(await entry.isVisible())) {
          await this.uncover(place)
          await place.click({ timeout: 3_000 }).catch(() => undefined)
        }
        return poll(() => entry.isVisible(), { timeout: 1_000, interval: 50, signal: this.signal })
      },
      { timeout: this.timing.screen, interval: 300, signal: this.signal },
    )
    if (!opened) throw new AuthoringError('Studio offers no place to add the next step.')
    return entry
  }

  protected async openPlus(index: number | null, item: string): Promise<void> {
    await this.pressFleeting('the next step is added', () => this.openPlusMenu(index, item))
  }

  /** Puts a balloon without a control in as number `order`. What it says is entered afterwards. */
  async addMessage(order: number, name: string): Promise<void> {
    const before = await this.countSteps()
    await this.openPlus(order - 1, MARKERS.workflow.addMessage)
    // Studio takes a picture of the application first.
    await this.until('the form of the new message is open', () => this.isShown(MARKERS.workflow.stepDone))
    await this.setName(name)
    await this.closeStep()
    await this.until('the message is on the drawing', async () => (await this.stepCount()) === before + 1)
  }

  /** `nth` counts messages from the top. */
  async configureMessage(
    order: number,
    nth: number,
    settings: StepSettings,
    entered: Settings | null,
  ): Promise<void> {
    await this.openStep(order)
    await this.closeStep(await this.fillMessage(settings, entered ?? STUDIO_DEFAULTS))
    await this.writeMessage(nth, settings.text)
  }

  /** The text of a message is not in its form. It is typed on the drawing, while that shows the balloons. */
  private async writeMessage(nth: number, text: string): Promise<void> {
    await this.showCanvas(true)
    const all = this.popup.locator(MESSAGE_TEXT)
    await this.until('the message can be written', async () => (await all.count()) >= nth)
    const field = (await this.fromTheTop(all))[nth - 1]!
    await this.uncover(field)
    if (await this.setText(field, text)) {
      await sleep(300, this.signal)
      // A press beside it ends the writing.
      await this.popup.mouse.click(1, 1)
    }
    await this.showCanvas()
  }

  private async branchAt(nth: number): Promise<Locator> {
    const branch = (await this.fromTheTop(this.at(MARKERS.workflow.branch)))[nth - 1]
    if (!branch) throw new AuthoringError(`Branch ${nth} is not on the drawing.`)
    return branch
  }

  /** Puts a branch in as number `order`. `nth` counts branches from the top. */
  async addBranch(order: number, nth: number, rule: string, way: BranchWay): Promise<void> {
    const before = await this.countBranches()
    await this.openPlus(order - 1, MARKERS.workflow.addBranch)
    await this.until(
      'the branch is on the drawing',
      async () => (await this.at(MARKERS.workflow.branch).count()) === before + 1,
    )
    try {
      await this.until('the form of the branch is open', () => this.isShown(MARKERS.workflow.branchPanel))
      await this.fillBranch(nth, rule, way)
    } catch (error) {
      // Half a branch would send users astray.
      await this.deleteBranch(nth)
      throw error
    }
  }

  async configureBranch(nth: number, rule: string, way: BranchWay): Promise<void> {
    await this.openBranch(nth)
    await this.fillBranch(nth, rule, way)
  }

  /** Where the branch leads comes first, because its form is open already. Then follows its rule. */
  private async fillBranch(nth: number, rule: string, way: BranchWay): Promise<void> {
    await this.choose(BRANCH_LISTS.outcome, BRANCH_OUTCOMES[way.to])
    if (way.to === 'workflow') await this.choose(BRANCH_LISTS.workflow, way.workflow)
    if (way.to !== 'end') await this.choose(BRANCH_LISTS.step, way.step)
    await this.until('the branch is complete', () => this.shown(MARKERS.workflow.branchDone).isEnabled())
    await this.click(MARKERS.workflow.branchDone)
    await this.until(
      'the form of the branch is closed',
      async () => !(await this.isShown(MARKERS.workflow.branchPanel)),
    )
    await this.openBranchRules(nth)
    await this.click(MARKERS.rule.panelLibraryTab)
    await this.until('the rule library is open', () => this.isShown(MARKERS.rule.search))
    await this.applyRule(rule, MARKERS.rule.panelClose)
    await this.closeBranch()
  }

  protected async openBranchRules(nth: number): Promise<void> {
    await this.pressOnDrawing(`branch ${nth} is opened`, () => this.branchAt(nth))
    await this.until('the rule of the branch is open', () => this.isShown(MARKERS.rule.panel))
  }

  /** Studio shows the form of a branch once its rule is closed again. */
  private async openBranch(nth: number): Promise<void> {
    if (await this.isShown(MARKERS.workflow.branchPanel)) return
    if (!(await this.isShown(MARKERS.rule.panel))) {
      await this.showCanvas()
      await this.openBranchRules(nth)
    }
    await this.click(MARKERS.rule.panelClose)
    await this.until('the form of the branch is open', () => this.isShown(MARKERS.workflow.branchPanel))
  }

  private async closeBranch(): Promise<void> {
    const panel = this.shown(MARKERS.workflow.branchPanel)
    const isOpen = () => this.isShown(MARKERS.workflow.branchPanel)
    if (!(await poll(isOpen, { timeout: 2_000, interval: 100, signal: this.signal }))) return
    await panel.getByRole('button', { name: 'Cancel', exact: true }).click({ timeout: this.timing.action })
    await this.until('the form of the branch is closed', async () => !(await isOpen()))
  }

  async deleteBranch(nth: number): Promise<void> {
    const before = await this.countBranches()
    await this.openBranch(nth)
    await this.click(MARKERS.workflow.branchDelete)
    await this.confirmDeleting(
      'the branch is deleted',
      async () => (await this.at(MARKERS.workflow.branch).count()) === before - 1,
    )
  }
}
