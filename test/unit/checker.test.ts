import { describe, expect, it } from 'vitest'
import { checkSaved } from '../../src/checker/saved.js'
import { reviewSelection, type SelectionFacts } from '../../src/checker/selection.js'
import { checkTrigger, chooseTrigger } from '../../src/checker/trigger.js'
import type { LookupResult, WatchedEvents } from '../../src/core/types.js'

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
  it('waits for "change" only where it was seen to fire', () => {
    const select = { tag: 'select', type: '' }
    expect(chooseTrigger('select', select, events({ change: 1 }))).toBe('CHANGE_ELEMENT')
    expect(chooseTrigger('select', select, events())).toBe('CLICK_NEXT')
    expect(chooseTrigger('select', { tag: 'div', type: '' }, events({ change: 1 }))).toBe('CLICK_NEXT')
  })

  it('lets the user say when typing is done', () => {
    expect(chooseTrigger('type', { tag: 'input', type: 'text' }, events({ change: 1 }))).toBe('CLICK_NEXT')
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
  }
  const selection = {
    method: 'ELEMENT_PICKER',
    selector: '#a',
    framePath: [],
    shadowHosts: [],
    screenToken: null,
  }
  const stored = {
    id: 'x',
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
})
