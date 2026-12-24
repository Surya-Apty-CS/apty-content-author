import type { Frame, Locator, Page, Request, Response } from 'playwright'
import { ONE_PRESS, type RunControl } from '../core/control.js'
import type { Highlight } from '../core/settings.js'
import { squash } from '../core/text.js'
import { AuthoringError } from '../core/types.js'
import { poll, sleep } from '../core/wait.js'
import { Drawing } from './drawing.js'
import {
  BROKEN_STEP,
  CAPTURING,
  frameFieldName,
  FRAMES_OPENER,
  HIDE_BALLOON,
  MARKERS,
  PAUSED,
  PREVIEW_KEYS,
  SHOWS_FRAMES,
} from './markers.js'
import { readStoredWorkflow, type StoredWorkflow } from './stored.js'
import type { StudioTiming } from './window.js'

export type PreviewSign =
  | { kind: 'balloon'; stepName: string; frame: Frame; hasNext: boolean; hasDone: boolean }
  | { kind: 'broken'; order: number }

const PRESSES = 3

const WORKFLOW = /\/workflow(?:\/[0-9a-f-]{36})?(?:\?|$)/i
const isSave = (request: Request): boolean =>
  ['POST', 'PUT'].includes(request.method()) && WORKFLOW.test(request.url())

/** Anything that could change a workflow on the server, for when nothing at all may be changed. */
export const isWorkflowWrite = (method: string, url: string): boolean =>
  !['GET', 'HEAD', 'OPTIONS'].includes(method) && /workflow/i.test(new URL(url).pathname)

/** Sees to it that a press reaches Studio's picker or nothing at all. */
export type Shield = (press: () => Promise<void>) => Promise<void>

/** Works Studio through its own screens. There is no publish function here, and there must never be one. */
export class StudioDriver extends Drawing {
  /** Tabs from before Studio opened the application. */
  private earlier: ReadonlySet<Page> = new Set()
  private pickedAt = 0
  /**
   * Whether Studio was found to hold on to a pick. In a frame within a frame from another address, it misses its
   * own answer. It then takes no other pick in that frame until it gives up, and stops picking there.
   */
  private holds = false

  constructor(popup: Page, timing: StudioTiming, signal: AbortSignal, control?: RunControl) {
    super(popup, timing, signal, control)
    const isBlank = (page: Page) => !/^https?:/.test(page.url())
    this.earlier = new Set(popup.context().pages().filter(isBlank))
  }

  /** Chrome has a tab at once, but Playwright only lists it when its page answers. This waits for the slow ones. */
  private async listTabs(): Promise<Page[]> {
    const pages = () => this.popup.context().pages()
    const opened = await this.popup.evaluate(async () => (await chrome.tabs.query({})).length).catch(() => 0)
    await poll(async () => pages().length >= opened, { timeout: this.timing.screen, signal: this.signal })
    return pages()
  }

  /** Notes the tabs that are open, so that none of them passes for the next application's. Tells whether one is new. */
  private async rememberTabs(): Promise<boolean> {
    const open = await this.listTabs()
    const hasNew = open.some(page => !this.earlier.has(page))
    this.earlier = new Set(open)
    return hasNew
  }

  isSignedIn(): Promise<boolean> {
    return this.isShown(MARKERS.home.grid)
  }

  /** Waits while a person signs in. This tool never sees the password. */
  async waitForSignIn(): Promise<void> {
    await this.until('signed in, with the home screen open', () => this.isSignedIn(), this.timing.signIn)
  }

  /**
   * Studio lists the applications of one account at a time. When this one is not among them, `onMissing` is told
   * which ones are, and a person gets the time to switch the account.
   */
  async chooseApplication(
    wanted: string,
    /** Told which ones there are. Answers with the right one, unless the person switches to another account. */
    onMissing: (listed: string[], until: AbortSignal) => Promise<string>,
  ): Promise<string> {
    let name = wanted
    const switcher = (includeHidden: boolean) =>
      this.popup.getByRole('combobox', { name: 'Application', exact: true, includeHidden })
    const current = async () =>
      squash(
        await switcher(true)
          .innerText({ timeout: 2_000 })
          .catch(() => ''),
      )
    const isLoaded = (text: string) => text !== '' && text !== 'No applications'
    /** An open menu or dialog hides the rest of Studio, so nothing is pressed while a person is using one. */
    const isFree = async () => (await this.isSignedIn()) && (await switcher(false).count()) > 0

    let listed: string[]
    const select = async (): Promise<boolean> => {
      await switcher(false).click({ timeout: this.timing.action })
      const options = this.popup.getByRole('option')
      await poll(async () => (await options.count()) > 0, { timeout: 5_000, signal: this.signal })
      const option = options.filter({ has: this.popup.getByText(name, { exact: true }) })
      if (!name || (await option.count()) === 0) {
        // The logo in front can be made of letters, too. The name is on the last line.
        const texts = await options.allInnerTexts()
        listed = texts
          .map(text => squash(text.trim().split('\n').at(-1) ?? ''))
          // The search box is among the options, with an invisible character for a text.
          .filter(text => /[\p{L}\p{N}]/u.test(text))
        await this.popup.keyboard.press('Escape')
        return false
      }
      await option.first().click({ timeout: this.timing.action })
      const confirm = this.popup.getByRole('dialog').getByRole('button', { name: 'Switch', exact: true })
      await this.until(`"${name}" is the chosen application`, async () => {
        if (await confirm.isVisible().catch(() => false))
          await confirm.click({ timeout: 2_000 }).catch(() => undefined)
        // Studio shows its home screen again only after it has opened the application's tab.
        return (await current()) === name && (await isFree())
      })
      return true
    }

    await poll(async () => isLoaded(await current()) && (await isFree()), {
      timeout: this.timing.action,
      signal: this.signal,
    })
    for (;;) {
      const before = await current()
      if (name && before === name) {
        await this.until(`"${name}" is open`, () => this.isSignedIn())
        return name
      }
      await this.rememberTabs()
      listed = []
      if (isLoaded(before) && (await isFree()) && (await select())) return name
      let hasMoved = false
      const hasSwitched = async () => {
        const text = await current()
        if (text !== name) {
          // The tabs Studio has opened up to now belong to other applications. Such a tab also shows a switch to an
          // account whose first application has the same name.
          const hasNewTab = await this.rememberTabs()
          hasMoved ||= hasNewTab || text !== before
        }
        return (hasMoved || text === name) && isLoaded(text) && (await isFree())
      }
      name = await this.firstOf(until => onMissing(listed, until), hasSwitched, name)
    }
  }

  /** Waits for an answer or for something the person does in Studio instead, whichever comes first. */
  private async firstOf<Answer>(
    ask: (until: AbortSignal) => Promise<Answer>,
    happened: () => Promise<boolean>,
    otherwise: Answer,
  ): Promise<Answer> {
    const over = new AbortController()
    let answer: { value: Answer } | { error: unknown } | null = null
    const asked = ask(over.signal).then(
      value => (answer = { value }),
      (error: unknown) => (answer = { error }),
    )
    try {
      const isOver = async () => answer ?? ((await happened()) && { value: otherwise })
      const result = await poll(isOver, { timeout: this.timing.signIn, signal: this.signal })
      if (!result)
        throw new AuthoringError('Studio does not show the application.', 'Check the account in Studio.')
      if ('error' in result) throw result.error
      return result.value
    } finally {
      over.abort()
      await asked
    }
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
    const tabs = () =>
      this.popup
        .context()
        .pages()
        .filter(page => !page.isClosed() && page !== this.popup)
    /**
     * The first tab that is new is Studio's own, even when one that came later has loaded sooner. Two that open
     * at the same moment can be listed either way. That does no harm: Studio works with the tab in front.
     */
    const first = async () => {
      const opened = tabs().find(page => !this.earlier.has(page))
      if (opened) return /^https?:/.test(opened.url()) ? opened : null
      // Studio opens none when a tab shows the application already, and connects to that one.
      if (!(await this.isShown(MARKERS.home.connected))) return null
      return tabs().find(page => isApplication(page.url())) ?? null
    }
    await this.listTabs()
    let found = await poll(first, { timeout: 8_000, signal: this.signal })
    if (!found && (await this.isShown(MARKERS.home.launchHost))) {
      await this.click(MARKERS.home.launchHost)
      found = await poll(first, { timeout: this.timing.screen, signal: this.signal })
    }
    if (!found) throw new AuthoringError('Studio did not open the application.')
    await ready(found)
    for (const extra of tabs())
      if (extra !== found && isApplication(extra.url()) && (await mayClose(extra))) await extra.close()
    this.host = found
    // Studio only connects to the tab in front, and signing in can have put another one there.
    await this.bringToFront(found)
    await this.until(
      'connected to the application',
      () => this.isShown(MARKERS.home.connected),
      this.timing.screen,
      'Check that the address saved for this application in Studio is the one you see in the browser.',
    )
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
    const start = async () => {
      await this.resume()
      if (await stillThere()) return
      await this.pause()
      throw new AuthoringError('The element closed or moved when capturing began.')
    }
    if (this.holds) await this.waitForHold()
    await start()
    let hasWaited = false
    for (let press = 1; press <= PRESSES; press++) {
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
        this.pickedAt = started
        this.holds ||= hasWaited
        await this.pause()
        await this.hostPage.mouse.move(1, 1)
        return
      }
      if (added && added !== 'missed') throw new AuthoringError(`One pick added ${added} steps in Studio.`)
      if (press === PRESSES) break
      // Studio can say that it is capturing while a frame does not take part in it. Starting anew reaches them all.
      await this.pause()
      if (press === PRESSES - 1) hasWaited = await this.waitForHold()
      await start()
    }
    throw new AuthoringError('Studio did not take the pick.', 'Look for a message from Studio on the screen.')
  }

  /** Whether Studio would not take a pick now, so that the time is free for something else. */
  get isHolding(): boolean {
    return this.holds && Date.now() - this.pickedAt < this.timing.pickHold
  }

  private async waitForHold(): Promise<boolean> {
    const left = this.pickedAt + this.timing.pickHold - Date.now()
    if (left <= 0) return false
    await sleep(left, this.signal)
    return true
  }

  async endCapture(): Promise<void> {
    if (!(await this.isCapturing())) return
    await this.click(MARKERS.capture.stop, this.hostPage)
    await this.until('capturing has ended', async () => (await this.captureStatus()) === null)
    await this.bringToFront(this.popup)
    await this.until('the workflow is open', () => this.isShown(MARKERS.workflow.canvas))
  }

  /** Corrects the selector of a picked element. The picking method stays, and with it the frame and screen. */
  /** Changes where a step leads: the selector itself, the frames around the element, or both. */
  async editSelection(order: number, change: { selector?: string; framePath?: string[] }): Promise<void> {
    await this.openStep(order)
    await this.tab('general')
    await this.openEditor(change.framePath !== undefined)
    if (change.selector !== undefined) await this.typeSelector(change.selector)
    for (const [level, name] of (change.framePath ?? []).entries()) {
      const field = this.frameField(level)
      if ((await field.inputValue({ timeout: this.timing.action })) === name) continue
      await field.fill(name, { timeout: this.timing.action })
      if ((await field.inputValue()) !== name)
        throw new AuthoringError('Studio did not keep the corrected frame of a selector.')
    }
    await this.click(MARKERS.element.back)
    await this.until(
      'the selector editor is closed',
      async () => !(await this.isShown(MARKERS.element.editor)),
    )
    await this.closeStep()
  }

  private async typeSelector(selector: string): Promise<void> {
    const code = this.shown(MARKERS.element.editor).locator('.cm-content').first()
    await code.focus()
    await this.popup.keyboard.press('ControlOrMeta+a')
    await this.popup.keyboard.press('Backspace')
    await this.popup.keyboard.insertText(selector)
    const kept = squash((await code.textContent()) ?? '')
    if (kept !== squash(selector)) throw new AuthoringError('Studio did not keep the corrected selector.')
  }

  protected frameField(level: number): Locator {
    return this.shown(MARKERS.element.editor).locator(`textarea[aria-label="${frameFieldName(level)}"]`)
  }

  /**
   * Studio shows the frames around an element only in a browser that asked for it, and looks for that when its editor
   * opens. So it is asked for here, in this tool's own browser, and taken back afterwards.
   */
  protected async openEditor(withFrames: boolean): Promise<void> {
    const ask = (wish: string | null) =>
      this.popup.evaluate(
        ([key, value]) => {
          const before = localStorage.getItem(key)
          if (value === null) localStorage.removeItem(key)
          else localStorage.setItem(key, value)
          return before
        },
        [SHOWS_FRAMES, wish] as const,
      )
    const before = withFrames ? await ask('true') : null
    try {
      await this.click(MARKERS.element.edit)
      await this.until('the selector editor is open', () => this.isShown(MARKERS.element.editor))
      if (!withFrames) return
      const opener = this.shown(MARKERS.element.editor).locator(`[aria-label="${FRAMES_OPENER}"]`)
      await this.until('the editor shows the frames around the element', async () => {
        if (await this.frameField(0).isVisible()) return true
        await opener.click({ timeout: 1_000 }).catch(() => undefined)
        return this.frameField(0).isVisible()
      })
    } finally {
      if (withFrames) await ask(before)
    }
  }

  async reRecord(
    order: number,
    pick: () => Promise<{ x: number; y: number }>,
    shielded: Shield,
  ): Promise<void> {
    if (this.holds) await this.waitForHold()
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

  /** Continues capturing after the last step. */
  async addStepsAtEnd(): Promise<void> {
    await this.openPlus(null, MARKERS.workflow.addSteps)
    await this.waitForCapture()
  }

  /** In a wide window they stand beside the drawing all the time. In a narrow one, a button leads to them. */
  protected async openSettings(): Promise<void> {
    if (!(await this.isShown(MARKERS.workflow.name)) && (await this.isShown(MARKERS.workflow.settings)))
      await this.click(MARKERS.workflow.settings)
    await this.until('the workflow settings are open', () => this.isShown(MARKERS.workflow.name))
  }

  /** Saves the draft and returns what the server says it stored. */
  async save(workflowName: string): Promise<StoredWorkflow> {
    await this.bringToFront(this.popup)
    await this.closeStep()
    await this.letSaveSettle()
    await this.dismissMessages()
    await this.openSettings()
    const name = this.shown(MARKERS.workflow.name)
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
    this.hasSaved = true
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
    await this.letSaveSettle()
    await this.until('the workflow list is open', async () => {
      if (await this.isShown(MARKERS.list.title)) return true
      if (await this.isShown(MARKERS.common.discard)) {
        await this.click(MARKERS.common.discardNo)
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
    const answer = this.popup
      .waitForResponse(
        response =>
          response.request().method() === 'GET' && /\/workflow\/[0-9a-f-]{36}(?:\?|$)/i.test(response.url()),
        { timeout: this.timing.screen },
      )
      .catch(() => null)
    await row.first().click({ timeout: this.timing.action })
    const response = await answer
    if (!response) throw new AuthoringError('Studio did not load the draft.')
    const stored = await this.parse(response)
    await this.until('the workflow is open', () => this.isShown(MARKERS.workflow.canvas))
    return stored
  }

  /** Whether the list already has a workflow with this name, or null when it does not say. */
  async nameIsTaken(workflowName: string): Promise<boolean | null> {
    await this.openList()
    const search = this.shown(MARKERS.list.search)
    const isLoaded = await poll(async () => (await search.isVisible()) || this.isShown(MARKERS.list.empty), {
      timeout: this.timing.action,
      signal: this.signal,
    })
    if (!isLoaded) return null
    // Without any workflow there is nothing to search either.
    if (!(await search.isVisible())) return false
    const input = search.locator('input').or(search).last()
    await input.fill(workflowName)
    const wanted = squash(workflowName).toLowerCase()
    // The list follows the search after a pause. It has, once it is empty or shows nothing but similar names.
    const settled = await poll(
      async () => {
        if ((await this.rowNamed(workflowName).count()) > 0) return 'taken'
        if (await this.isShown(MARKERS.list.empty)) return 'free'
        const rows = await this.at(MARKERS.list.row).allInnerTexts()
        const isFiltered = rows.length > 0 && rows.every(row => squash(row).toLowerCase().includes(wanted))
        return isFiltered ? 'free' : null
      },
      { timeout: this.timing.action, interval: 100, signal: this.signal },
    )
    await input.fill('')
    return settled && settled === 'taken'
  }

  /** A preview left over from before would answer in place of this one. */
  private async forgetOldPreview(): Promise<void> {
    await this.popup.evaluate(keys => chrome.storage.local.remove(keys), PREVIEW_KEYS).catch(() => undefined)
  }

  async startPreview(): Promise<void> {
    await this.bringToFront(this.popup)
    await this.closeStep()
    await this.stopPreview()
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
    for (const frame of this.hostPage.frames()) {
      if (frame.isDetached()) continue
      try {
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
      } catch {
        continue
      }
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
    for (const frame of this.hostPage.frames())
      if (
        !frame.isDetached() &&
        (await this.at(marker, frame)
          .count()
          .catch(() => 0)) > 0
      )
        return true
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
