import type { Frame, Locator, Page } from 'playwright'
import { poll } from '../core/wait.js'
import { AuthoringError } from '../core/types.js'
import { MAIN_SIDES, PLACES, STUDIO_DEFAULTS } from '../core/settings.js'
import { StudioDriver, type Shield } from './driver.js'
import {
  BRANCH_LISTS,
  colourOption,
  dropdown,
  HIGHLIGHT_LABELS,
  LAUNCH_TILES,
  MARKERS,
  MESSAGE_TEXT,
  STEP_TEXT,
  TRIGGER_LABELS,
} from './markers.js'

/** The one element that is picked on the way. */
export interface TourPick {
  aim: () => Promise<{ x: number; y: number }>
  isThere: () => Promise<boolean>
  /** Whether it sits in a frame, so that the frames around it can be looked at. */
  isFramed: boolean
  shielded: Shield
}

export interface Sighting {
  place: string
  what: string
  seen: boolean
}

/** Only shown once a draft is saved or played, which the tour never does, or while something is not as usual. */
export const NOT_TOURED: readonly string[] = [
  MARKERS.workflow.preview,
  // Only in a narrow window. In a wide one, the settings stand beside the drawing.
  MARKERS.workflow.settings,
  MARKERS.workflow.previewDraft,
  MARKERS.workflow.previewStop,
  MARKERS.playback.balloon,
  MARKERS.playback.next,
  MARKERS.playback.done,
  MARKERS.playback.stepName,
  MARKERS.playback.message,
  MARKERS.playback.layout,
  MARKERS.playback.highlight,
  MARKERS.playback.focus,
  // Whether there are any rules or extra buttons depends on the tenant and on the workflow.
  MARKERS.rule.remove,
  MARKERS.rule.card,
  MARKERS.rule.use,
  MARKERS.rule.empty,
  MARKERS.button.item,
  MARKERS.position.preset,
  MARKERS.home.launchHost,
  MARKERS.list.empty,
  MARKERS.list.row,
]

/**
 * Walks through every part of Studio this tool works with and notes what is missing, so that a new version
 * of Studio is found out before a run and not in the middle of one. It picks one element and saves nothing.
 */
export class StudioTour extends StudioDriver {
  private readonly sightings: Sighting[] = []

  private async look(
    place: string,
    markers: readonly string[],
    root: Page | Locator | Frame = this.popup,
  ): Promise<void> {
    for (const marker of markers) {
      const seen = await poll(() => this.isShown(marker, root), { timeout: 1_500, signal: this.signal })
      this.sightings.push({ place, what: marker, seen: seen === true })
    }
  }

  private note(place: string, what: string, seen: boolean): void {
    this.sightings.push({ place, what, seen })
  }

  /** What was seen up to where the tour ended, and why it ended early, if it did. */
  async walk(pick: TourPick): Promise<{ sightings: Sighting[]; problem: string | null }> {
    try {
      await this.rounds(pick)
      return { sightings: this.sightings, problem: null }
    } catch (error) {
      if (this.signal.aborted || !(error instanceof Error)) throw error
      const [message = ''] = error.message.split('\n')
      return { sightings: this.sightings, problem: message }
    }
  }

  private async rounds({ aim, isThere, isFramed, shielded }: TourPick): Promise<void> {
    const { home, list, capture, workflow, form, element, position, rule } = MARKERS
    await this.look('Start screen', [home.grid, home.workflowCard, home.connected])

    await this.openList()
    await this.look('List of workflows', [list.title, list.create, list.search])

    await this.startWorkflow()
    const host = this.hostPage
    await this.look('Capturing', [capture.status, capture.pause, capture.stop], host)
    this.note('Capturing', capture.multiple, (await this.at(capture.multiple, host).count()) > 0)
    const { x, y } = await aim()
    await this.captureAt(x, y, isThere, shielded)
    this.note(
      'Capturing, paused',
      `${capture.resume} or ${capture.record}`,
      (await this.isShown(capture.resume, host)) || (await this.isShown(capture.record, host)),
    )
    if ((await this.stepCount()) !== 1) throw new AuthoringError('The picked element did not become a step.')
    await this.endCapture()

    await this.look('Workflow', [
      workflow.canvas,
      workflow.plus,
      workflow.step,
      workflow.stepLabel,
      workflow.stepMore,
    ])
    this.note('Workflow', workflow.balloons, (await this.at(workflow.balloons).count()) > 0)

    await this.openStep(1)
    await this.look('Step', [
      workflow.stepName,
      workflow.stepDone,
      form.close,
      form.generalTab,
      form.generalPanel,
      form.settingsTab,
      element.edit,
    ])
    this.note('Step', STEP_TEXT, (await this.popup.locator(STEP_TEXT).count()) > 0)
    const tiles = this.popup.getByRole('group', { name: 'Advance on', exact: true }).getByRole('button')
    const offered = await tiles.evaluateAll(all => all.map(tile => tile.getAttribute('aria-label')))
    for (const label of Object.values(TRIGGER_LABELS))
      this.note('Step', `"Advance on": ${label}`, offered.includes(label))
    this.note('Step', position.auto, (await this.at(position.auto).count()) > 0)
    const works = async (what: string, change: Promise<unknown>): Promise<boolean> => {
      const isDone = await change.then(
        () => true,
        () => false,
      )
      this.note('Step', what, isDone)
      return isDone
    }
    if (await works('choosing where the balloon goes', this.setSide('BOTTOM')))
      await this.look('Step', MAIN_SIDES.map(position.dot))
    this.note('Step', position.distance, (await this.input(position.distance).count()) > 0)
    this.note('Step', workflow.highlight, (await this.input(workflow.highlight).count()) > 0)
    for (const highlight of Object.keys(HIGHLIGHT_LABELS) as Array<keyof typeof HIGHLIGHT_LABELS>)
      await works(
        `highlight "${HIGHLIGHT_LABELS[highlight]}"`,
        this.setHighlight({ ...STUDIO_DEFAULTS, highlight }),
      )
    if (await works('choosing a colour', this.setHighlight({ ...STUDIO_DEFAULTS, highlight: 'highlight' }))) {
      await this.click(workflow.colour)
      await this.look('Step', [workflow.colour, colourOption(1), colourOption(5)])
      await this.popup.keyboard.press('Escape')
    }
    await this.lookAtButtonForm()
    await this.openEditor(false)
    await this.look('Selector editor', [element.editor, element.back])
    if (isFramed) {
      await this.click(element.back)
      await works('correcting the frame of a selector', this.openEditor(true))
    }
    await this.click(element.back)
    await this.tab('settings')
    await this.look('Step, settings', [form.settingsPanel])
    const switches = [workflow.optional, workflow.scroll, workflow.offScreen, workflow.entryPoint]
    for (const marker of switches) this.note('Step, settings', marker, (await this.input(marker).count()) > 0)
    await this.input(workflow.optional).setChecked(true)
    await poll(async () => (await this.input(workflow.wait).count()) > 0, {
      timeout: 1_500,
      signal: this.signal,
    })
    this.note('Step, settings', workflow.wait, (await this.input(workflow.wait).count()) > 0)
    await this.input(workflow.entryPoint).setChecked(true)
    await this.look('Step, settings', [
      rule.entrySection,
      rule.entryLibrary,
      rule.startSection,
      rule.startLibrary,
    ])
    await this.click(rule.entryLibrary)
    await this.look('Rule library', [rule.library, rule.libraryClose])
    this.note('Rule library', rule.search, (await this.input(rule.search).count()) > 0)
    await this.click(rule.libraryClose)
    await this.input(workflow.entryPoint).setChecked(false)
    await this.closeStep()

    await this.openSettings()
    await this.look('Save', [workflow.name, workflow.save, form.back])
    await this.showCanvas()

    await this.openPlusMenu(0, workflow.addSteps)
    await this.look('Menu between steps', [workflow.addSteps, workflow.addMessage, workflow.addBranch])
    // Beside the menu, which closes it.
    await this.popup.mouse.click(1, 1)
    await this.until('the menu is closed', async () => !(await this.isShown(workflow.addSteps)))

    await this.lookAtBranch()
    await this.lookAtMessage()

    await this.click(workflow.stepMore, this.stepCard(1))
    await this.look('Menu of a step', [workflow.stepReRecord, workflow.stepDelete])
    await this.popup.keyboard.press('Escape')
    await this.deleteStep(1)
    this.note('Menu of a step', 'deleting a step', (await this.stepCount()) === 0)
  }

  private async lookAtButtonForm(): Promise<void> {
    const { button } = MARKERS
    await this.look('Extra button', [button.add])
    await this.click(button.add)
    await this.look('Extra button', [button.drawer, button.asLink, button.asButton, button.done])
    this.note('Extra button', button.label, (await this.input(button.label).count()) > 0)
    const drawer = this.shown(button.drawer)
    const tiles = drawer.getByRole('group', { name: 'Launch action', exact: true }).getByRole('button')
    const offered = await tiles.evaluateAll(all => all.map(tile => tile.getAttribute('aria-label')))
    for (const { tile } of Object.values(LAUNCH_TILES))
      this.note('Extra button', `opens: ${tile}`, offered.includes(tile))
    await drawer.getByRole('button', { name: 'Cancel', exact: true }).click({ timeout: this.timing.action })
  }

  /** A branch is put in, looked at and taken out again. */
  private async lookAtBranch(): Promise<void> {
    const { workflow, rule } = MARKERS
    await this.openPlus(1, workflow.addBranch)
    await this.look('Branch', [
      workflow.branch,
      workflow.branchPanel,
      workflow.branchDone,
      workflow.branchDelete,
    ])
    const outcome = this.popup.locator(dropdown(BRANCH_LISTS.outcome, 'dropdown'))
    this.note('Branch', 'choosing where it leads', (await outcome.count()) > 0)
    await this.shown(workflow.branchPanel)
      .getByRole('button', { name: 'Cancel', exact: true })
      .click({ timeout: this.timing.action })
    await this.openBranchRules(1)
    await this.look('Branch', [rule.panel, rule.panelClose, rule.panelLibraryTab])
    await this.deleteBranch(1)
  }

  /** A message is put in, looked at and taken out again. */
  private async lookAtMessage(): Promise<void> {
    const { position } = MARKERS
    await this.addMessage(2, 'Tour')
    await this.openStep(2)
    await this.look('Message', PLACES.map(position.place))
    await this.closeStep(false)
    await this.showCanvas(true)
    this.note('Message', 'its text', (await this.popup.locator(MESSAGE_TEXT).count()) > 0)
    await this.showCanvas()
    await this.deleteStep(2)
  }
}
