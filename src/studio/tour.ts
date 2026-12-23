import type { Frame, Locator, Page } from 'playwright'
import { poll } from '../core/wait.js'
import { AuthoringError } from '../core/types.js'
import { BALLOON_SIDES, StudioDriver, type Shield } from './driver.js'
import { MARKERS, STEP_TEXT, TRIGGER_LABELS } from './markers.js'

/** The one element that is picked on the way. */
export interface TourPick {
  aim: () => Promise<{ x: number; y: number }>
  isThere: () => Promise<boolean>
  shielded: Shield
}

export interface Sighting {
  place: string
  what: string
  seen: boolean
}

/** Only shown once a draft is saved or played, which the tour never does, or while something is not as usual. */
export const NOT_TOURED: readonly string[] = [
  MARKERS.workflow.previewDraft,
  MARKERS.workflow.previewStop,
  MARKERS.playback.balloon,
  MARKERS.playback.next,
  MARKERS.playback.done,
  MARKERS.playback.stepName,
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

  private async rounds({ aim, isThere, shielded }: TourPick): Promise<void> {
    const { home, list, capture, workflow, form, element, position } = MARKERS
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
      workflow.settings,
      workflow.plus,
      workflow.step,
      workflow.stepLabel,
      workflow.stepMore,
      workflow.preview,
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
    const isPlaced = await this.setPosition('BOTTOM').then(
      () => true,
      () => false,
    )
    this.note('Step', 'choosing where the balloon goes', isPlaced)
    if (isPlaced) await this.look('Step', BALLOON_SIDES.map(position.dot))
    await this.click(element.edit)
    await this.look('Selector editor', [element.editor, element.back])
    await this.click(element.back)
    await this.tab('settings')
    await this.look('Step, settings', [form.settingsPanel])
    this.note('Step, settings', workflow.optional, (await this.at(workflow.optional).count()) > 0)
    await this.closeStep()

    await this.click(workflow.settings)
    await this.look('Save', [workflow.name, workflow.save, form.back])
    await this.showCanvas()

    await this.click(workflow.plus)
    await this.look('Menu between steps', [workflow.addSteps])
    // Beside the menu, which closes it.
    await this.popup.mouse.click(1, 1)
    await this.until('the menu is closed', async () => !(await this.isShown(workflow.addSteps)))

    await this.click(workflow.stepMore, this.stepCard(1))
    await this.look('Menu of a step', [workflow.stepReRecord, workflow.stepDelete])
    await this.click(workflow.stepDelete)
    await this.until('the step is gone again', async () => (await this.stepCount()) === 0)
  }
}
