import type { Locator } from 'playwright'
import type { BalloonButton, BalloonSide, Place, Settings } from '../core/settings.js'
import { STUDIO_DEFAULTS } from '../core/settings.js'
import { squash } from '../core/text.js'
import { AuthoringError, type Trigger } from '../core/types.js'
import { poll, sleep } from '../core/wait.js'
import {
  colourOption,
  HIGHLIGHT_LABELS,
  LAUNCH_STEP,
  LAUNCH_TILES,
  MARKERS,
  STEP_TEXT,
  TRIGGER_LABELS,
} from './markers.js'
import { NotInStudio, StudioWindow } from './window.js'

export interface StepSettings {
  name: string
  text: string
  trigger: Trigger
  optional: boolean
  look: Settings
}

const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b)

/**
 * The settings of one step. Every setter makes Studio say what is wanted and tells whether there was anything
 * to change, so that a step which is right already costs no more than a look.
 */
export class StepForm extends StudioWindow {
  protected async tab(tab: 'general' | 'settings'): Promise<void> {
    const [button, panel] =
      tab === 'general'
        ? [MARKERS.form.generalTab, MARKERS.form.generalPanel]
        : [MARKERS.form.settingsTab, MARKERS.form.settingsPanel]
    if (await this.isShown(panel)) return
    await this.click(button)
    await this.until(`the ${tab} tab is open`, () => this.isShown(panel))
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

  /** Enters the settings of a step with a control into its open form. `entered` is what was entered last. */
  protected async fillStep({ name, text, trigger, optional, look }: StepSettings, entered: Settings) {
    await this.tab('general')
    const changes = [
      await this.setName(name),
      await this.setText(this.popup.locator(STEP_TEXT).filter({ visible: true }).first(), text),
      await this.setTrigger(trigger),
      await this.setHighlight(look),
      await this.setSide(look.side),
      await this.setNumber(MARKERS.position.distance, look.distance, 0, 'distance of the balloon'),
      await this.setButtons(look.buttons, entered.buttons),
    ]
    await this.tab('settings')
    changes.push(
      await this.setSwitch(MARKERS.workflow.optional, optional, false, '"Optional step"'),
      optional && (await this.setNumber(MARKERS.workflow.wait, look.wait, null, 'waiting time')),
      await this.setSwitch(MARKERS.workflow.scroll, look.scroll, true, 'scrolling to the element'),
      await this.setSwitch(MARKERS.workflow.offScreen, look.offScreen, false, 'showing it off the screen'),
      await this.setEntryRule(look.entryRule),
      await this.setRule('start', look.startRule),
    )
    return changes.some(Boolean)
  }

  /** The same for a message, which has no control and so no highlight, side or trigger. */
  protected async fillMessage({ name, look }: StepSettings, entered: Settings): Promise<boolean> {
    await this.tab('general')
    const changes = [
      await this.setName(name),
      await this.setPlace(look.place),
      await this.setButtons(look.buttons, entered.buttons),
    ]
    await this.tab('settings')
    changes.push(await this.setRule('start', look.startRule))
    return changes.some(Boolean)
  }

  protected async setName(wanted: string): Promise<boolean> {
    const name = this.at(MARKERS.workflow.stepName)
    if ((await name.inputValue({ timeout: this.timing.action })) === wanted) return false
    await name.fill(wanted, { timeout: this.timing.action })
    return true
  }

  protected async setText(field: Locator, text: string): Promise<boolean> {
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

  /** A version of Studio without a setting is no obstacle, as long as the step is to have the usual value. */
  private async offers(control: Locator, isUsual: boolean, what: string): Promise<boolean> {
    if ((await control.count()) > 0) return true
    if (isUsual) return false
    throw new AuthoringError(`This version of Studio has no setting for ${what}.`)
  }

  private async setSwitch(marker: string, on: boolean, usual: boolean, what: string): Promise<boolean> {
    const input = this.input(marker)
    if (!(await this.offers(input, on === usual, what)) || (await input.isChecked()) === on) return false
    await input.setChecked(on, { timeout: this.timing.action })
    return true
  }

  private async setNumber(
    marker: string,
    value: number | null,
    usual: number | null,
    what: string,
  ): Promise<boolean> {
    const input = this.input(marker)
    // It can come with the switch above it, a moment later.
    if (value !== usual)
      await poll(async () => (await input.count()) > 0, { timeout: 2_000, signal: this.signal })
    if (!(await this.offers(input, value === usual, `the ${what}`))) return false
    const shown = await input.inputValue()
    if ((shown === '' ? usual : Number(shown)) === value) return false
    await input.fill(value === null ? '' : String(value), { timeout: this.timing.action })
    // Studio takes the number over when the field is left.
    await input.blur()
    return true
  }

  protected async setHighlight({ highlight, colour }: Settings): Promise<boolean> {
    const toggle = this.input(MARKERS.workflow.highlight)
    const on = highlight !== 'none'
    if (!(await this.offers(toggle, !on, 'the highlight'))) return false
    let changed = await this.setSwitch(MARKERS.workflow.highlight, on, false, 'the highlight')
    if (highlight === 'none') return changed
    const kind = this.popup.getByRole('radio', { name: HIGHLIGHT_LABELS[highlight], exact: true })
    await this.until('the kinds of highlight are shown', async () => (await kind.count()) > 0)
    if (!(await kind.isChecked())) {
      await kind.check({ timeout: this.timing.action })
      changed = true
    }
    // The screen around a control in focus goes dark. There is no colour to it.
    if (highlight === 'focus') return changed
    const button = this.at(MARKERS.workflow.colour)
    const isRight = async () => (await button.getAttribute('data-value')) === `COLOR_${colour}`
    if (await isRight()) return changed
    await this.click(MARKERS.workflow.colour)
    await this.click(colourOption(colour))
    await this.until(`the highlight has colour ${colour}`, isRight)
    return true
  }

  protected async setSide(side: BalloonSide | null): Promise<boolean> {
    const auto = this.input(MARKERS.position.auto)
    if (!side) return this.setSwitch(MARKERS.position.auto, true, true, 'placing the balloon by itself')
    const wasAuto = await auto.isChecked({ timeout: this.timing.action })
    if (wasAuto) await auto.setChecked(false, { timeout: this.timing.action })
    const dot = this.at(MARKERS.position.dot(side))
    if ((await dot.count()) === 0 && (await this.isShown(MARKERS.position.preset)))
      await this.click(MARKERS.position.preset)
    const isRight = async () => (await dot.getAttribute('aria-pressed')) === 'true'
    if (!wasAuto && (await isRight())) return false
    await dot.click({ timeout: this.timing.action })
    await this.until(`the balloon goes to the ${side} side`, isRight)
    return true
  }

  private async setPlace(place: Place): Promise<boolean> {
    const cell = this.at(MARKERS.position.place(place))
    if ((await cell.count()) === 0 && (await this.isShown(MARKERS.position.preset)))
      await this.click(MARKERS.position.preset)
    if (!(await this.offers(cell, place === STUDIO_DEFAULTS.place, 'the place of a message'))) return false
    const isRight = async () => (await cell.getAttribute('aria-pressed')) === 'true'
    if (await isRight()) return false
    await cell.click({ timeout: this.timing.action })
    await this.until(`the message stands at the ${place}`, isRight)
    return true
  }

  /** Without a rule, Studio refuses a step that is marked as an entry point, so the two go together. */
  private async setEntryRule(rule: string | null): Promise<boolean> {
    const what = 'starting at a later step'
    const switched = await this.setSwitch(MARKERS.workflow.entryPoint, rule !== null, false, what)
    if (!rule) return switched
    try {
      return (await this.setRule('entry', rule)) || switched
    } catch (error) {
      if (switched) await this.setSwitch(MARKERS.workflow.entryPoint, false, true, what)
      throw error
    }
  }

  /** Assigns a rule that is in the library already, or takes the assigned one away. The rule stays as it is. */
  private async setRule(which: 'entry' | 'start', rule: string | null): Promise<boolean> {
    const [section, library] =
      which === 'entry'
        ? [MARKERS.rule.entrySection, MARKERS.rule.entryLibrary]
        : [MARKERS.rule.startSection, MARKERS.rule.startLibrary]
    const holder = this.at(section)
    if (rule) await poll(() => this.isShown(section), { timeout: 2_000, signal: this.signal })
    if (!(await this.offers(holder, rule === null, 'rules at this place'))) return false
    const has = await this.isShown(MARKERS.rule.remove, holder)
    if (rule ? has && (await holder.getByText(rule, { exact: true }).count()) > 0 : !has) return false
    if (has) {
      await this.click(MARKERS.rule.remove, holder)
      await this.until(
        'the rule is taken away',
        async () => !(await this.isShown(MARKERS.rule.remove, holder)),
      )
    }
    if (!rule) return true
    await this.click(library, holder)
    await this.until('the rule library is open', () => this.isShown(MARKERS.rule.library))
    await this.applyRule(rule, MARKERS.rule.libraryClose)
    await this.until('the rule is assigned', () => this.isShown(MARKERS.rule.remove, holder))
    return true
  }

  /** Takes a rule from the open library. Nothing here makes a rule or changes one. */
  protected async applyRule(name: string, close: string): Promise<void> {
    await this.input(MARKERS.rule.search).fill(name, { timeout: this.timing.action })
    const card = this.at(MARKERS.rule.card).filter({ has: this.popup.getByText(name, { exact: true }) })
    let emptySince = 0
    await poll(
      async () => {
        if ((await card.count()) > 0) return true
        // The list follows the search after a pause, and shows nothing while it loads.
        if (await this.isShown(MARKERS.rule.empty)) emptySince ||= Date.now()
        else emptySince = 0
        return emptySince > 0 && Date.now() - emptySince > 1_500
      },
      { timeout: 10_000, interval: 100, signal: this.signal },
    )
    const count = await card.count()
    if (count !== 1) {
      await this.click(close)
      throw new NotInStudio(
        name,
        count === 0
          ? `Studio's library has no rule named "${name}".`
          : `Studio's library has more than one rule named "${name}".`,
      )
    }
    // Its button only shows under the pointer, and the list can load once more after the search.
    await this.pressFleeting('the rule is taken', async () => {
      await card.hover({ timeout: 1_500 }).catch(() => undefined)
      return this.shown(MARKERS.rule.use, card)
    })
    await this.until('the rule library is closed', async () => !(await this.isShown(MARKERS.rule.search)))
  }

  /**
   * Studio lists its custom actions by label only, so what they open is compared with what was entered last.
   * Where the two differ, all of them are entered again.
   */
  private async setButtons(wanted: BalloonButton[], entered: BalloonButton[]): Promise<boolean> {
    const rows = this.at(MARKERS.button.item)
    const labels = await rows.allTextContents()
    // Links stand above buttons there.
    const inOrder = wanted.toSorted((a, b) => Number(a.as === 'button') - Number(b.as === 'button'))
    const isThere =
      labels.length === inOrder.length &&
      inOrder.every(({ label }, index) => squash(labels[index]!).includes(squash(label)))
    if (isThere && same(wanted, entered)) return false
    const remove = this.popup.getByRole('menuitem', { name: 'Remove', exact: true })
    for (let left = labels.length; left > 0; left--) {
      await this.pressFleeting('the custom action is taken out', async () => {
        if (!(await remove.isVisible()))
          await rows
            .first()
            .getByRole('button', { name: /^Actions for / })
            .click({ timeout: 1_500 })
            .catch(() => undefined)
        return remove
      })
      await this.until('the custom action is taken out', async () => (await rows.count()) < left)
    }
    for (const button of wanted) await this.addButton(button)
    return true
  }

  private async addButton({ label, as, opens, target, step }: BalloonButton): Promise<void> {
    const { button } = MARKERS
    const before = await this.at(button.item).count()
    await this.click(button.add)
    await this.until('the form of the custom action is open', () => this.isShown(button.drawer))
    const drawer = this.shown(button.drawer)
    try {
      await this.click(as === 'link' ? button.asLink : button.asButton)
      await this.input(button.label).fill(label, { timeout: this.timing.action })
      const { tile, list } = LAUNCH_TILES[opens]
      await drawer
        .getByRole('group', { name: 'Launch action', exact: true })
        .getByRole('button', { name: tile, exact: true })
        .click({ timeout: this.timing.action })
      await this.choose(list, target)
      if (opens === 'workflow' && step) await this.choose(LAUNCH_STEP, step)
    } catch (error) {
      await drawer.getByRole('button', { name: 'Cancel', exact: true }).click({ timeout: 3_000 })
      throw error
    }
    await this.until('the custom action is complete', () => this.shown(button.done).isEnabled())
    await this.click(button.done)
    await this.until(
      `"${label}" is in the balloon`,
      async () => (await this.at(button.item).count()) > before,
    )
  }
}
