import { describe, expect, it } from 'vitest'
import { checkBranch, checkMessage, checkSaved } from '../../src/checker/saved.js'
import { lastingPath, reviewPath, reviewSelection, type SelectionFacts } from '../../src/checker/selection.js'
import { checkTrigger, chooseTrigger } from '../../src/checker/trigger.js'
import { SettingsSchema, STUDIO_DEFAULTS, type Advance } from '../../src/core/settings.js'
import type { ActionKind, ElementInfo, LookupResult, WatchedEvents } from '../../src/core/types.js'
import type { StoredLook, StoredStep } from '../../src/studio/stored.js'
import { info, planStep } from './make.js'

const hit = (changes: Partial<LookupResult> = {}): LookupResult => ({
  problem: null,
  matches: 1,
  rendered: 1,
  chosenId: 7,
  chosenRendered: true,
  shadowHostMissing: false,
  onCapturedScreen: true,
  ...changes,
})
const review = (results: LookupResult[], changes: Partial<SelectionFacts> = {}) => {
  const { checks } = reviewSelection({
    lookup: { frames: results.length, hits: results.map(result => ({ frame: null as never, result })) },
    problems: [],
    wanted: { id: 7, sameFrame: index => index === 0 },
    behindClosedShadow: false,
    keepsHiddenCopies: false,
    nothingBetter: false,
    ...changes,
  })
  return Object.fromEntries(checks.map(({ name, status }) => [name, status]))
}

describe('the frames around an element', () => {
  const PASSING = 'iframe[id="frame-6mvy5rxpyqt"]'
  const review = (status: 'pass' | 'fail') => ({
    passed: status === 'pass',
    checks: [{ name: 'right-place' as const, status, detail: '' }],
  })
  const placeOf = (stored: string[], own: string[]) => {
    const { passed, checks } = reviewPath(review('pass'), stored, own)
    return { passed, status: checks[0]!.status }
  }

  it.each([
    PASSING,
    'iframe[id="frame-w2xalpykig9"]',
    'iframe[id="12345678"]',
    '#app_0b1c2d3e4f5a6b7c',
    'iframe[id="fafe-1b9d6bcd-bbfd-4b2d-9b5d-ab8dfbbd4bed"]',
  ])('takes %s for a name that changes', name => {
    expect(lastingPath([name], ['[name="app"]'])).toEqual({ path: ['[name="app"]'], isPassing: false })
  })

  it.each(['[name="ln_app"]', 'iframe', 'iframe[id="tccom100"]', '[name="GlobalWrapper"]', '#frameContent'])(
    'leaves %s as it is',
    name => {
      expect(lastingPath([name], ['[title="Other"]'])).toEqual({ path: [name], isPassing: false })
    },
  )

  it('fails a name that changes when there is a better one, and only then', () => {
    expect(placeOf([PASSING, 'iframe'], ['[name="ln_app"]', '[name="servlet"]'])).toEqual({
      passed: false,
      status: 'fail',
    })
    expect(placeOf([PASSING], [PASSING])).toEqual({ passed: true, status: 'caution' })
    expect(placeOf(['[name="ln_app"]'], ['[title="LN"]'])).toEqual({ passed: true, status: 'pass' })
  })

  it('never turns a failed place into a better one', () => {
    expect(reviewPath(review('fail'), [PASSING], [PASSING])).toEqual(review('fail'))
  })
})

describe('reviewSelection', () => {
  it('passes a single match on the right element', () => {
    expect(review([hit()])).toEqual({
      identity: 'pass',
      'only-one': 'pass',
      'right-place': 'pass',
      lasting: 'pass',
    })
  })

  it.each([
    ['another element', [hit({ chosenId: 9 })], 'identity'],
    ['two visible matches', [hit({ matches: 2, rendered: 2 })], 'only-one'],
    ['the same match in two frames', [hit(), hit({ chosenId: 3 })], 'only-one'],
    ['a missing shadow host', [hit({ shadowHostMissing: true })], 'right-place'],
    ['another screen', [hit({ onCapturedScreen: false, chosenId: null })], 'right-place'],
    ['a frame that is not shown', [], 'right-place'],
  ] as const)('fails %s', (_, results, check) => {
    expect(review([...results])[check]).toBe('fail')
  })

  it('treats hidden copies as normal only where screens are kept', () => {
    const results = [hit({ matches: 3 })]
    expect(review(results)['only-one']).toBe('caution')
    expect(review(results, { keepsHiddenCopies: true })['only-one']).toBe('pass')
  })

  it('fails what Apty cannot reach and what will change', () => {
    expect(review([hit()], { behindClosedShadow: true })['right-place']).toBe('fail')
    expect(
      review([hit()], { problems: [{ part: '.hover', problem: 'describes a passing state' }] })['lasting'],
    ).toBe('fail')
    const position = {
      problems: [{ part: ':nth-child(2)', problem: 'depends on the position in the layout' }],
    }
    expect(review([hit()], position)['lasting']).toBe('fail')
    expect(review([hit()], { ...position, nothingBetter: true })['lasting']).toBe('caution')
  })
})

const events = (changes: Partial<WatchedEvents> = {}): WatchedEvents => ({
  mousedown: 0,
  click: 0,
  change: 0,
  input: 0,
  mouseover: 0,
  contextmenu: 0,
  enterOrSpace: 0,
  ...changes,
})

describe('triggers', () => {
  const wayOn = (
    action: ActionKind,
    control: Partial<ElementInfo>,
    seen: WatchedEvents | null = null,
    advance: Advance = 'auto',
  ) => {
    const { settings } = planStep()
    return chooseTrigger({ action, settings: { ...settings, advance } }, info(control), seen)
  }

  it('goes on with the click on what is pressed, and with "Next" after what is filled in', () => {
    for (const kind of ['button', 'link', 'menu-item', 'tab', 'option', 'row', 'other'] as const)
      expect([kind, wayOn('click', { kind })]).toEqual([kind, 'CLICK_ELEMENT'])
    for (const kind of ['text', 'date', 'lookup', 'select', 'combobox', 'filter'] as const)
      expect([kind, wayOn('click', { kind })]).toEqual([kind, 'CLICK_NEXT'])
    for (const action of ['type', 'date', 'lookup', 'select', 'press-enter'] as const)
      expect([action, wayOn(action, { kind: 'text' }, events({ change: 1 }))]).toEqual([action, 'CLICK_NEXT'])
  })

  it('goes on with a tick only if it was seen to send something', () => {
    const box = { kind: 'checkbox', type: 'checkbox' } as const
    expect(wayOn('check', box)).toBe('CLICK_NEXT')
    expect(wayOn('check', box, events({ change: 1, mousedown: 1 }))).toBe('CHANGE_ELEMENT')
    expect(wayOn('check', { kind: 'checkbox', type: '' }, events({ mousedown: 1 }))).toBe('CLICK_ELEMENT')
  })

  it('does what was asked for instead', () => {
    expect(wayOn('click', { kind: 'button' }, null, 'next')).toBe('CLICK_NEXT')
    expect(wayOn('type', { kind: 'text' }, null, 'change')).toBe('CHANGE_ELEMENT')
    expect(wayOn('type', { kind: 'text' }, null, 'click')).toBe('CLICK_ELEMENT')
  })

  it('fails an event that never came and does not claim to have tested an unpressed button', () => {
    expect(checkTrigger('CLICK_ELEMENT', true, events()).status).toBe('fail')
    expect(checkTrigger('CLICK_ELEMENT', false, null).status).toBe('not-tested')
    expect(checkTrigger('CLICK_ELEMENT', true, null).status).toBe('caution')
  })
})

describe('checkSaved', () => {
  const wanted = {
    name: 'Open it',
    text: 'Click & open.',
    trigger: 'CLICK_ELEMENT' as const,
    optional: false,
    look: STUDIO_DEFAULTS,
  }
  const selection = {
    method: 'ELEMENT_PICKER',
    selector: '#a',
    framePath: [],
    shadowHosts: [],
    screenToken: null,
  }
  const look: StoredLook = {
    highlight: 'none',
    colour: 1,
    side: null,
    distance: 0,
    scroll: true,
    offScreen: false,
    wait: null,
    hasEntryRule: false,
    hasStartRule: false,
    buttons: [],
    at: { x: 50, y: 50 },
  }
  const stored: StoredStep = {
    id: 'x',
    kind: 'control',
    look,
    branch: null,
    order: 2,
    name: 'Open it',
    text: 'Click & open.',
    triggers: ['CLICK_ELEMENT'],
    optional: false,
    selection,
  }

  it('passes an exact copy and names what differs', () => {
    expect(checkSaved(stored, 2, wanted).status).toBe('pass')
    expect(
      checkSaved({ ...stored, triggers: ['CLICK_ELEMENT', 'CLICK_NEXT'], optional: true }, 2, wanted).detail,
    ).toBe(
      'In the saved draft it advances on CLICK_ELEMENT and CLICK_NEXT, not CLICK_ELEMENT, it is optional.',
    )
    expect(checkSaved(undefined, 2, wanted).status).toBe('fail')
  })

  it('names every setting the server has not as meant', () => {
    const settings = SettingsSchema.parse({
      highlight: 'blink',
      colour: 3,
      side: 'TOP',
      distance: 12,
      scroll: false,
      offScreen: true,
      wait: 9,
      entryRule: 'Is new',
      startRule: 'Is new',
      buttons: [{ label: 'Watch', opens: 'video', target: 'How to' }],
    })
    const all = { ...wanted, optional: true, look: settings }
    const nothing = checkSaved({ ...stored, optional: true }, 2, all).detail
    for (const words of [
      'highlight is another one',
      'placed elsewhere',
      'another distance',
      'it scrolls',
      'hidden off the screen',
      'waiting time',
      'no entry point',
      'does not start by itself',
      'button "Watch" is missing',
    ])
      expect(nothing).toContain(words)
    const kept: StoredLook = {
      highlight: 'blink',
      colour: 3,
      side: 'TOP',
      distance: 12,
      scroll: false,
      offScreen: true,
      wait: 9,
      hasEntryRule: true,
      hasStartRule: true,
      buttons: [{ label: 'Watch', as: 'button', opens: 'video', hasTarget: true }],
      at: { x: 50, y: 50 },
    }
    expect(checkSaved({ ...stored, optional: true, look: kept }, 2, all).status).toBe('pass')
    const otherColour = { ...stored, optional: true, look: { ...kept, colour: 1 } }
    expect(checkSaved(otherColour, 2, all).detail).toContain('another colour')
    const noTarget = { ...kept, buttons: [{ ...kept.buttons[0]!, hasTarget: false }] }
    expect(checkSaved({ ...stored, optional: true, look: noTarget }, 2, all).detail).toContain('than meant')
  })

  it('checks a message by its words and its place', () => {
    const message: StoredStep = { ...stored, kind: 'message', selection: null }
    const corner = { ...wanted, look: { ...STUDIO_DEFAULTS, place: 'top-right' as const } }
    expect(checkMessage(message, 2, wanted).status).toBe('pass')
    expect(checkMessage(message, 2, corner).detail).toContain('another place')
    expect(checkMessage({ ...message, look: { ...look, at: { x: 100, y: 0 } } }, 2, corner).status).toBe(
      'pass',
    )
    expect(checkMessage(stored, 2, wanted).detail).toContain('no message')
  })

  it('checks a branch by its rule and where it leads', () => {
    const wants = { rule: 'Is new', to: 'step' as const, stepId: 's5', workflow: null, step: null }
    const branch: StoredStep = {
      ...stored,
      kind: 'branch',
      branch: { hasRule: true, to: 'step', order: 5 },
    }
    expect(checkBranch(branch, 2, wants, 5).status).toBe('pass')
    expect(checkBranch(branch, 2, wants, 4).detail).toContain('leads elsewhere')
    const ruleless = { ...branch, branch: { ...branch.branch!, hasRule: false } }
    expect(checkBranch(ruleless, 2, wants, 5).detail).toContain('no rule')
    expect(checkBranch(stored, 2, wants, 5).detail).toContain('no branch')
  })
})
