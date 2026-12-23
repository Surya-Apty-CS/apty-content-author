import type { Frame, Locator, Page, Request, Response } from 'playwright'
import { ONE_PRESS, RunControl } from '../core/control.js'
import { squash } from '../core/text.js'
import { AuthoringError, type Trigger } from '../core/types.js'
import { poll, sleep } from '../core/wait.js'
import {
  BROKEN_STEP,
  CAPTURING,
  HIDE_BALLOON,
  MARKERS,
  PAUSED,
  PREVIEW_KEYS,
  STEP_TEXT,
  TRIGGER_LABELS,
} from './markers.js'
import { readStoredWorkflow, type StoredWorkflow } from './stored.js'

export interface StepSettings {
  name: string
  text: string
  trigger: Trigger
  optional: boolean
  /** Where the balloon goes. Missing while Apty may place it itself, which is right nearly always. */
  position?: BalloonSide
}

export const BALLOON_SIDES = ['BOTTOM', 'TOP', 'RIGHT', 'LEFT'] as const
export type BalloonSide = (typeof BALLOON_SIDES)[number]

export type PreviewSign =
  | { kind: 'balloon'; stepName: string; frame: Frame; hasNext: boolean; hasDone: boolean }
  | { kind: 'broken'; order: number }

export interface StudioTiming {
  action: number
  screen: number
  save: number
  /** How long a person gets to sign in. */
  signIn: number
}

export const DEFAULT_STUDIO_TIMING: StudioTiming = {
  action: 15_000,
  screen: 60_000,
  save: 90_000,
  signIn: 10 * 60_000,
}

const WORKFLOW = /\/workflow(?:\/[0-9a-f-]{36})?(?:\?|$)/i
const isSave = (request: Request): boolean =>
  ['POST', 'PUT'].includes(request.method()) && WORKFLOW.test(request.url())

/** Anything that could change a workflow on the server, for when nothing at all may be changed. */
export const isWorkflowWrite = (method: string, url: string): boolean =>
  !['GET', 'HEAD', 'OPTIONS'].includes(method) && /workflow/i.test(new URL(url).pathname)

/** Sees to it that a press reaches Studio's picker or nothing at all. */
export type Shield = (press: () => Promise<void>) => Promise<void>

/** Works Studio through its own screens. There is no publish function here, and there must never be one. */
export class StudioDriver {
  private host: Page | null = null
  /** Tabs from before Studio opened the application. */
  private readonly earlier: ReadonlySet<Page>

  constructor(
    readonly popup: Page,
    private readonly timing: StudioTiming,
    protected readonly signal: AbortSignal,
    private readonly control: RunControl = RunControl.from(signal),
  ) {
    this.earlier = new Set(
      popup
        .context()
        .pages()
        .filter(page => !/^https?:/.test(page.url())),
    )
  }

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
    if (!reached) throw new AuthoringError(`Studio did not get to this point: ${what}.`)
  }

  protected async click(marker: string, root?: Page | Locator): Promise<void> {
    await this.control.hold()
    await this.control.acting(
      () => this.shown(marker, root).click({ timeout: this.timing.action }),
      root === this.host ? ONE_PRESS : {},
    )
  }

  /** Bringing a window to the front would take it from a person who is at work in another. */
  private async bringToFront(page: Page): Promise<void> {
    await this.control.hold()
    await page.bringToFront()
  }

  protected get hostPage(): Page {
    if (!this.host || this.host.isClosed()) throw new AuthoringError('The application tab is closed.')
    return this.host
  }

  isSignedIn(): Promise<boolean> {
    return this.isShown(MARKERS.home.grid)
  }

  /** Waits while a person signs in. This tool never sees the password. */
  async waitForSignIn(): Promise<void> {
    await this.until('signed in, with the home screen open', () => this.isSignedIn(), this.timing.signIn)
  }

  async chooseApplication(name: string): Promise<void> {
    const switcher = this.popup.getByRole('combobox', { name: 'Application', exact: true })
    const current = async () => squash(await switcher.innerText({ timeout: 2_000 }).catch(() => ''))
    await this.until('the application list is loaded', async () => {
      const text = await current()
      return text !== '' && text !== 'No applications'
    })
    if ((await current()) === name) return
    await switcher.click({ timeout: this.timing.action })
    const option = this.popup.getByRole('option').filter({ has: this.popup.getByText(name, { exact: true }) })
    const found = await poll(async () => (await option.count()) > 0, { timeout: 5_000, signal: this.signal })
    if (!found) {
      await this.popup.keyboard.press('Escape')
      throw new AuthoringError(
        `Studio has no application named "${name}".`,
        'Check the name in the settings.',
      )
    }
    await option.first().click({ timeout: this.timing.action })
    const confirm = this.popup.getByRole('dialog').getByRole('button', { name: 'Switch', exact: true })
    await this.until(`"${name}" is the chosen application`, async () => {
      if (await confirm.isVisible().catch(() => false))
        await confirm.click({ timeout: 2_000 }).catch(() => undefined)
      return (await current()) === name && (await this.isSignedIn())
    })
  }

  /**
   * Studio opens the application itself. That tab is used, and any other tab of it is closed. `ready` waits
   * for the person to sign in to the application, which can lead through a sign-in page on another site.
   */
  async adoptHost(
    isApplication: (url: string) => boolean,
    ready: (page: Page) => Promise<void>,
    /** Asked before a second tab of the application is closed, because a person can have opened it. */
    mayClose: (page: Page) => Promise<boolean> = async () => true,
  ): Promise<Page> {
    const tabs = () => {
      const open = this.popup
        .context()
        .pages()
        .filter(page => !page.isClosed() && page !== this.popup && /^https?:/.test(page.url()))
      return open.toSorted((a, b) => Number(isApplication(b.url())) - Number(isApplication(a.url())))
    }
    /** The first tab that is new is Studio's own, even when one that came later has loaded sooner. */
    const first = () => {
      const opened = this.popup
        .context()
        .pages()
        .find(page => !page.isClosed() && page !== this.popup && !this.earlier.has(page))
      return (opened ? tabs().find(page => page === opened) : tabs()[0]) ?? null
    }
    let found = await poll(async () => first(), { timeout: 8_000, signal: this.signal })
    if (!found && (await this.isShown(MARKERS.home.launchHost))) {
      await this.click(MARKERS.home.launchHost)
      found = await poll(async () => first(), { timeout: this.timing.screen, signal: this.signal })
    }
    if (!found) throw new AuthoringError('Studio did not open the application.')
    await ready(found)
    for (const extra of tabs())
      if (extra !== found && isApplication(extra.url()) && (await mayClose(extra))) await extra.close()
    this.host = found
    await this.until('connected to the application', () => this.isShown(MARKERS.home.connected))
    return found
  }

  private async dismissMessages(): Promise<void> {
    const close = this.at(MARKERS.common.snackbarClose)
    for (let i = 0; i < 6 && (await close.count()) > 0; i++) {
      await close
        .first()
        .click({ timeout: 1_500 })
        .catch(() => undefined)
    }
  }

  protected async openList(): Promise<void> {
    if (await this.isShown(MARKERS.list.title)) return
    await this.click(MARKERS.home.workflowCard)
    await this.until('the workflow list is open', () => this.isShown(MARKERS.list.title))
  }

  /** Opens the workflow list, starts a new workflow, and leaves the picker armed on the application. */
  async startWorkflow(): Promise<void> {
    await this.openList()
    await this.click(MARKERS.list.create)
    await this.waitForCapture()
  }

  private async waitForCapture(): Promise<void> {
    await this.bringToFront(this.hostPage)
    await this.until('capturing on the application', async () => (await this.captureStatus()) !== null)
    await this.captureOneAtATime()
    await this.resume()
  }

  private async captureStatus(): Promise<string | null> {
    const status = this.shown(MARKERS.capture.status, this.hostPage)
    if (!(await status.isVisible().catch(() => false))) return null
    return squash((await status.textContent().catch(() => null)) ?? '')
  }

  /** With "Capture multiple" off, Studio holds the click back, so capturing never changes the application. */
  private async captureOneAtATime(): Promise<void> {
    const input = this.at(MARKERS.capture.multiple, this.hostPage).locator('input')
    // Without the switch in sight, nobody knows whether a pick would also press the application.
    await this.until('"Capture multiple" is shown', async () => (await input.count()) > 0)
    if (await input.isChecked()) {
      await this.control.acting(() => input.click({ timeout: this.timing.action, force: true }), ONE_PRESS)
      if (await input.isChecked()) throw new AuthoringError('"Capture multiple" could not be turned off.')
    }
  }

  async pause(): Promise<void> {
    if ((await this.captureStatus()) !== CAPTURING) return
    await this.click(MARKERS.capture.pause, this.hostPage)
    await this.until('capturing is paused', async () => (await this.captureStatus()) === PAUSED)
  }

  async resume(): Promise<void> {
    if ((await this.captureStatus()) === PAUSED) {
      const resume = (await this.isShown(MARKERS.capture.resume, this.hostPage))
        ? MARKERS.capture.resume
        : MARKERS.capture.record
      // Pressed without the mouse: menus of the application close on a mouse press outside them.
      await this.shown(resume, this.hostPage).evaluate(button => (button as HTMLElement).click())
    }
    await this.until('capturing again', async () => (await this.captureStatus()) === CAPTURING)
    await sleep(300, this.signal)
  }

  isCapturing(): Promise<boolean> {
    return this.captureStatus().then(status => status !== null)
  }

  stepCount(): Promise<number> {
    return this.at(MARKERS.workflow.step).count()
  }

  /** Studio's own balloon can lie over the next element. */
  async hideBalloon(): Promise<void> {
    const hide = this.hostPage.getByRole('button', { name: HIDE_BALLOON, exact: true })
    if ((await hide.count()) > 0)
      await this.control
        .acting(() => hide.first().click({ timeout: 3_000, force: true }), ONE_PRESS)
        .catch(() => undefined)
  }

  /**
   * Picks whatever is at this point of the application as the next step, and leaves capturing paused.
   * Resuming is a click outside the application's own menus, which can close them: `stillThere` is asked
   * after it, so that a pick never lands on what was underneath.
   */
  captureAt(x: number, y: number, stillThere: () => Promise<boolean>, shielded: Shield): Promise<void> {
    return this.control.whole(() => this.pick(x, y, stillThere, shielded))
  }

  private async pick(
    x: number,
    y: number,
    stillThere: () => Promise<boolean>,
    shielded: Shield,
  ): Promise<void> {
    const before = await this.stepCount()
    await this.resume()
    if (!(await stillThere())) {
      await this.pause()
      throw new AuthoringError('The element closed or moved when capturing began.')
    }
    for (let attempt = 0; attempt < 3; attempt++) {
      await this.control.acting(async () => {
        await this.hostPage.mouse.move(x - 2, y - 2)
        await shielded(() => this.hostPage.mouse.click(x, y))
      }, ONE_PRESS)
      const started = Date.now()
      // A pick that was taken pauses capturing. While Studio still says it is capturing, none was.
      const added = await poll(
        async () => {
          const more = (await this.stepCount()) - before
          if (more) return more
          return Date.now() - started > 1_500 && (await this.captureStatus()) === CAPTURING ? 'missed' : null
        },
        { timeout: 5_000, interval: 50, signal: this.signal },
      )
      if (added === 1) {
        await this.pause()
        await this.hostPage.mouse.move(1, 1)
        return
      }
      if (added && added !== 'missed') throw new AuthoringError(`One pick added ${added} steps in Studio.`)
    }
    throw new AuthoringError('Studio did not take the pick.', 'Look for a message from Studio on the screen.')
  }

  async endCapture(): Promise<void> {
    if (!(await this.isCapturing())) return
    await this.click(MARKERS.capture.stop, this.hostPage)
    await this.until('capturing has ended', async () => (await this.captureStatus()) === null)
    await this.bringToFront(this.popup)
    await this.until('the workflow is open', () => this.isShown(MARKERS.workflow.canvas))
  }

  protected async showCanvas(): Promise<void> {
    await this.bringToFront(this.popup)
    if (await this.isShown(MARKERS.workflow.stepDone)) await this.closeStep()
    if (!(await this.isShown(MARKERS.workflow.canvas))) await this.click(MARKERS.form.back)
    await this.until('the workflow drawing is open', () => this.isShown(MARKERS.workflow.canvas))
    const balloons = this.at(MARKERS.workflow.balloons).locator('input').first()
    if ((await balloons.count()) > 0 && (await balloons.isChecked())) {
      await balloons.click({ timeout: this.timing.action, force: true })
    }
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
    await title.click({ timeout: this.timing.action })
    const name = this.at(MARKERS.workflow.stepName)
    // The panel of the step before can still be up, and typing into it would change the wrong step.
    await this.until(`the settings of step ${order} are open`, async () => {
      const shown = await name.inputValue({ timeout: 500 }).catch(() => null)
      return shown !== null && label === squash(`${order}. ${shown}`)
    })
  }

  /** `changed` is false when nothing was entered: "Done" then stays grey for good, so waiting for it is idle. */
  protected async closeStep(changed = true): Promise<void> {
    const done = this.shown(MARKERS.workflow.stepDone)
    if (!(await done.isVisible().catch(() => false))) return
    // Studio notices changes with a delay, and "Done" stays grey until it has.
    const ready = await poll(() => done.isEnabled(), {
      timeout: changed ? 2_500 : 0,
      interval: 50,
      signal: this.signal,
    })
    await (ready ? done : this.shown(MARKERS.form.close)).click({ timeout: this.timing.action })
    await this.until(
      'the step settings are closed',
      async () => !(await this.isShown(MARKERS.workflow.stepDone)),
    )
  }

  protected async tab(tab: 'general' | 'settings'): Promise<void> {
    const [button, panel] =
      tab === 'general'
        ? [MARKERS.form.generalTab, MARKERS.form.generalPanel]
        : [MARKERS.form.settingsTab, MARKERS.form.settingsPanel]
    if (await this.isShown(panel)) return
    await this.click(button)
    await this.until(`the ${tab} tab is open`, () => this.isShown(panel))
  }

  async configureStep(order: number, settings: StepSettings): Promise<void> {
    await this.openStep(order)
    await this.tab('general')
    let changed = false
    const name = this.at(MARKERS.workflow.stepName)
    if ((await name.inputValue({ timeout: this.timing.action })) !== settings.name) {
      await name.fill(settings.name, { timeout: this.timing.action })
      changed = true
    }
    changed = (await this.setText(settings.text)) || changed
    changed = (await this.setTrigger(settings.trigger)) || changed
    if (settings.position) changed = (await this.setPosition(settings.position)) || changed
    await this.tab('settings')
    const optional = this.at(MARKERS.workflow.optional).locator('input[type="checkbox"]').first()
    if ((await optional.isChecked({ timeout: this.timing.action })) !== settings.optional) {
      await optional.setChecked(settings.optional, { timeout: this.timing.action, force: true })
      changed = true
    }
    await this.closeStep(changed)
  }

  /** Each setter tells whether there was anything to change. */
  private async setText(text: string): Promise<boolean> {
    const field = this.popup.locator(STEP_TEXT).filter({ visible: true }).first()
    const editable = field.locator('[contenteditable="true"]').first()
    if (
      (await editable.isVisible().catch(() => false)) &&
      squash((await editable.textContent()) ?? '') === squash(text)
    )
      return false
    const written = await poll(
      async () => {
        if (!(await editable.isVisible().catch(() => false)))
          await field.click({ timeout: this.timing.action })
        await editable.click({ timeout: 3_000 })
        // Studio's editor ignores the select-all shortcut, so the selection is made directly.
        await editable.selectText({ timeout: 3_000 })
        await this.popup.keyboard.press('Backspace')
        await this.popup.keyboard.insertText(text)
        return squash((await editable.textContent()) ?? '') === squash(text)
      },
      { timeout: this.timing.action, interval: 400, signal: this.signal },
    )
    if (!written) throw new AuthoringError('Studio did not keep the step text.')
    // The editor hands its text on after a pause, or when it is left; closing sooner loses it.
    await editable.blur()
    await sleep(200, this.signal)
    return true
  }

  protected async setPosition(side: BalloonSide): Promise<boolean> {
    const auto = this.at(MARKERS.position.auto).locator('input').or(this.at(MARKERS.position.auto)).last()
    const dot = this.at(MARKERS.position.dot(side))
    const wasAuto = await auto.isChecked({ timeout: this.timing.action })
    if (wasAuto) await auto.setChecked(false, { timeout: this.timing.action, force: true })
    if (!wasAuto && (await dot.getAttribute('aria-pressed')) === 'true') return false
    await dot.click({ timeout: this.timing.action })
    await this.until(`the balloon goes to the ${side} side`, async () => {
      return (await dot.getAttribute('aria-pressed')) === 'true'
    })
    return true
  }

  private async setTrigger(trigger: Trigger): Promise<boolean> {
    const tiles = this.popup.getByRole('group', { name: 'Advance on', exact: true }).getByRole('button')
    await this.until('the "Advance on" choices are shown', async () => (await tiles.count()) > 0)
    const wanted = TRIGGER_LABELS[trigger]
    const states = await tiles.evaluateAll(all =>
      all.map(tile => ({
        label: tile.getAttribute('aria-label') ?? '',
        on: tile.getAttribute('aria-pressed') === 'true',
      })),
    )
    const target = states.findIndex(({ label }) => label === wanted)
    if (target === -1) throw new AuthoringError(`Studio offers no "${wanted}" choice.`)
    // Studio refuses to leave none selected, so the wanted one goes on before the others go off.
    if (!states[target]!.on) await tiles.nth(target).click({ timeout: this.timing.action })
    for (const [index, { on }] of states.entries()) {
      if (on && index !== target) await tiles.nth(index).click({ timeout: this.timing.action })
    }
    return states.some(({ on }, index) => on !== (index === target))
  }

  /** Corrects the selector of a picked element. The picking method stays, and with it the frame and screen. */
  async editSelector(order: number, selector: string): Promise<void> {
    await this.openStep(order)
    await this.tab('general')
    await this.click(MARKERS.element.edit)
    await this.until('the selector editor is open', () => this.isShown(MARKERS.element.editor))
    const code = this.shown(MARKERS.element.editor).locator('.cm-content').first()
    await code.focus()
    await this.popup.keyboard.press('ControlOrMeta+a')
    await this.popup.keyboard.press('Backspace')
    await this.popup.keyboard.insertText(selector)
    const kept = squash((await code.textContent()) ?? '')
    if (kept !== squash(selector)) throw new AuthoringError('Studio did not keep the corrected selector.')
    await this.click(MARKERS.element.back)
    await this.until(
      'the selector editor is closed',
      async () => !(await this.isShown(MARKERS.element.editor)),
    )
    await this.closeStep()
  }

  async reRecord(
    order: number,
    pick: () => Promise<{ x: number; y: number }>,
    shielded: Shield,
  ): Promise<void> {
    await this.showCanvas()
    await this.click(MARKERS.workflow.stepMore, this.stepCard(order))
    await this.click(MARKERS.workflow.stepReRecord)
    await this.bringToFront(this.hostPage)
    await sleep(500, this.signal)
    await this.control.whole(async () => {
      const { x, y } = await pick()
      await this.control.acting(() => shielded(() => this.hostPage.mouse.click(x, y)), ONE_PRESS)
      await sleep(500, this.signal)
    })
    await this.hostPage.mouse.move(1, 1)
    await this.bringToFront(this.popup)
  }

  async deleteStep(order: number): Promise<void> {
    await this.showCanvas()
    const before = await this.stepCount()
    await this.click(MARKERS.workflow.stepMore, this.stepCard(order))
    await this.click(MARKERS.workflow.stepDelete)
    await this.until(`step ${order} is deleted`, async () => (await this.stepCount()) === before - 1)
  }

  /** Continues capturing after the last step. */
  async addStepsAtEnd(): Promise<void> {
    await this.showCanvas()
    const item = this.at(MARKERS.workflow.addSteps)
    const opened = await poll(
      async () => {
        const plus = this.at(MARKERS.workflow.plus)
        const heights = await plus.evaluateAll(all => all.map(one => one.getBoundingClientRect().top))
        const last = heights.indexOf(Math.max(...heights))
        if (last >= 0 && !(await item.isVisible()))
          await plus
            .nth(last)
            .click({ timeout: 3_000 })
            .catch(() => undefined)
        return poll(() => item.isVisible(), { timeout: 2_000, signal: this.signal })
      },
      { timeout: this.timing.screen, interval: 300, signal: this.signal },
    )
    if (!opened) throw new AuthoringError('Studio offers no place to add the next step.')
    await item.click({ timeout: this.timing.action })
    await this.waitForCapture()
  }

  /** Saves the draft and returns what the server says it stored. */
  async save(workflowName: string): Promise<StoredWorkflow> {
    await this.bringToFront(this.popup)
    await this.closeStep()
    await this.dismissMessages()
    if (!(await this.isShown(MARKERS.workflow.name)) && (await this.isShown(MARKERS.workflow.settings))) {
      await this.click(MARKERS.workflow.settings)
    }
    const name = this.shown(MARKERS.workflow.name)
    await this.until('the workflow settings are open', () => name.isVisible())
    if ((await name.inputValue()) !== workflowName) await name.fill(workflowName)
    const save = this.shown(MARKERS.workflow.save)
    const ready = await poll(() => save.isEnabled(), { timeout: 5_000, signal: this.signal })
    if (!ready) {
      const reopened = await this.reopen(workflowName)
      return reopened
    }
    const answer = this.popup
      .waitForResponse(response => isSave(response.request()), { timeout: this.timing.save })
      .catch(() => null)
    await save.click({ timeout: this.timing.action })
    const response = await answer
    if (!response) {
      throw new AuthoringError(
        'Studio did not answer the save.',
        'Check in Studio whether the draft is there before you resume.',
      )
    }
    return this.parse(response)
  }

  private async parse(response: Response): Promise<StoredWorkflow> {
    if (!response.ok()) {
      throw new AuthoringError(
        `Studio refused to save the draft (error ${response.status()}).`,
        response.status() === 401 ? 'Sign in to Studio again, then resume.' : undefined,
      )
    }
    const stored = readStoredWorkflow(await response.json().catch(() => null))
    if (!stored) throw new AuthoringError('Studio answered in a form this version does not know.')
    return stored
  }

  /** A row's texts run together, so the name is matched as an element of its own. */
  private rowNamed(workflowName: string): Locator {
    return this.at(MARKERS.list.row).filter({ has: this.popup.getByText(workflowName, { exact: true }) })
  }

  /** Leaves the workflow and opens it again from the list: proof that the draft is really stored. */
  async reopen(workflowName: string): Promise<StoredWorkflow> {
    await this.bringToFront(this.popup)
    await this.closeStep()
    await this.until('the workflow list is open', async () => {
      if (await this.isShown(MARKERS.list.title)) return true
      if (await this.isShown(MARKERS.common.discard)) {
        throw new AuthoringError('Studio says there are changes that are not saved.')
      }
      if (await this.isShown(MARKERS.home.workflowCard)) await this.click(MARKERS.home.workflowCard)
      else if (await this.isShown(MARKERS.form.back))
        await this.click(MARKERS.form.back).catch(() => undefined)
      return false
    })
    const row = this.rowNamed(workflowName)
    await this.until(
      'the list has loaded',
      async () => (await row.count()) > 0 || this.isShown(MARKERS.list.search),
    )
    if ((await row.count()) === 0) {
      await this.shown(MARKERS.list.search)
        .locator('input')
        .or(this.shown(MARKERS.list.search))
        .last()
        .fill(workflowName)
    }
    await this.until(`"${workflowName}" is in the list`, async () => (await row.count()) > 0)
    if ((await row.count()) > 1) {
      throw new AuthoringError(
        `Studio has more than one workflow named "${workflowName}".`,
        'Use a name of its own.',
      )
    }
    const answer = this.popup.waitForResponse(
      response =>
        response.request().method() === 'GET' && /\/workflow\/[0-9a-f-]{36}(?:\?|$)/i.test(response.url()),
      { timeout: this.timing.screen },
    )
    await row.first().click({ timeout: this.timing.action })
    const stored = await this.parse(await answer)
    await this.until('the workflow is open', () => this.isShown(MARKERS.workflow.canvas))
    return stored
  }

  /** Whether the list already has a workflow with this name. */
  async nameIsTaken(workflowName: string): Promise<boolean> {
    await this.openList()
    const search = this.shown(MARKERS.list.search)
    if (!(await poll(() => search.isVisible(), { timeout: 5_000, signal: this.signal }))) return false
    const input = search.locator('input').or(search).last()
    await input.fill(workflowName)
    // The list follows the search after a pause. An empty list settles it at once.
    const settled = await poll(
      async () =>
        (await this.rowNamed(workflowName).count()) > 0
          ? 'taken'
          : (await this.isShown(MARKERS.list.empty))
            ? 'free'
            : null,
      { timeout: 1_500, interval: 100, signal: this.signal },
    )
    await input.fill('')
    return settled === 'taken'
  }

  /** A preview left over from before would answer in place of this one. */
  private async forgetOldPreview(): Promise<void> {
    await this.popup.evaluate(keys => chrome.storage.local.remove(keys), PREVIEW_KEYS).catch(() => undefined)
  }

  async startPreview(): Promise<void> {
    await this.bringToFront(this.popup)
    await this.closeStep()
    if (await this.isShown(MARKERS.workflow.previewStop)) await this.stopPreview()
    await this.forgetOldPreview()
    const draft = this.at(MARKERS.workflow.previewDraft)
    await this.until('the preview menu is open', async () => {
      if (await draft.isVisible()) return true
      await this.shown(MARKERS.workflow.preview)
        .click({ timeout: 2_000 })
        .catch(() => undefined)
      return Boolean(await poll(() => draft.isVisible(), { timeout: 1_500, signal: this.signal }))
    })
    await draft.click({ timeout: this.timing.action })
    await this.until('the preview has started', () => this.isShown(MARKERS.workflow.previewStop))
    await this.bringToFront(this.hostPage)
  }

  async stopPreview(): Promise<void> {
    if (!(await this.isShown(MARKERS.workflow.previewStop))) return
    await this.click(MARKERS.workflow.previewStop)
    await this.until('the preview has ended', async () => !(await this.isShown(MARKERS.workflow.previewStop)))
  }

  isPreviewing(): Promise<boolean> {
    return this.isShown(MARKERS.workflow.previewStop)
  }

  /** What the preview shows on the application right now, in whichever frame it shows it. */
  async previewSign(): Promise<PreviewSign | null> {
    for (const frame of this.hostPage.frames()) {
      if (frame.isDetached()) continue
      try {
        const balloon = this.shown(MARKERS.playback.balloon, frame)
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
          if (order && (await card.locator('button').first().isVisible()))
            return { kind: 'broken', order: Number(order) }
        }
      } catch {
        continue
      }
    }
    return null
  }

  /** How many of nine points of the balloon a user can really see. A dropdown can lie over it. */
  balloonReach(frame: Frame): Promise<number> {
    return this.shown(MARKERS.playback.balloon, frame).evaluate(balloon => {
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

  async pressPreviewButton(frame: Frame, button: 'next' | 'done'): Promise<void> {
    await this.control.checkpoint()
    await this.control.acting(
      () => this.shown(MARKERS.playback[button], frame).click({ timeout: this.timing.action }),
      ONE_PRESS,
    )
  }
}
