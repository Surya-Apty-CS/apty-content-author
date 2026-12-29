import { describe, expect, it } from 'vitest'
import type { PlanStep } from '../../src/core/plan.js'
import { MAYBE_RECORD, type ElementInfo } from '../../src/core/types.js'
import { agrees, decide, rank } from '../../src/orchestrator/target.js'
import { info, planStep } from './make.js'

const ranked = (step: PlanStep, items: ElementInfo[]) => rank(step, items, item => item)
const decided = (step: PlanStep, items: ElementInfo[]) => decide(ranked(step, items))

describe('choosing a control without AI', () => {
  it('is certain about a single exact label', () => {
    const wanted = info({ id: 2 })
    expect(decided(planStep(), [info({ label: 'New folder' }), wanted])).toEqual({
      kind: 'certain',
      item: wanted,
    })
  })

  it('sees that another one fits as well, although its name can be that of a record', () => {
    const box = { label: 'Active', kind: 'checkbox' } as const
    const items = [info({ id: 1, ...box }), info({ id: 2, ...box, labelSource: MAYBE_RECORD })]
    const step = planStep({ label: 'Active' })
    expect(decided(step, items)).toEqual({ kind: 'twins', items })
    expect(decided(step, [items[0]!, { ...items[1]!, kind: 'link' }]).kind).toBe('certain')
    const pressed = [
      info({ id: 1, label: 'Active', kind: 'link' }),
      { ...items[1]!, kind: 'button' as const },
    ]
    expect(decided(step, pressed).kind).toBe('twins')
    expect(decided({ ...step, kind: 'link' }, pressed).kind).toBe('certain')
  })

  it('tells two "Master Data" folders apart by their path', () => {
    const items = [
      info({ id: 1, label: 'Master Data', kind: 'menu-item', menuPath: ['Common'] }),
      info({ id: 2, label: 'Master Data', kind: 'menu-item', menuPath: ['Sales'] }),
    ]
    expect(decided(planStep({ label: 'Master Data', menuPath: ['Sales'] }), items)).toEqual({
      kind: 'certain',
      item: items[1],
    })
    expect(decided(planStep({ label: 'Master Data' }), items).kind).toBe('twins')
  })

  it('asks when a "menu" can be a tab as well, unless the plan names the way to it', () => {
    const entry = info({ id: 1, label: 'Contacts', kind: 'menu-item', menuPath: ['Master Data'] })
    const tab = info({ id: 2, label: 'Contacts', kind: 'tab' })
    const step = planStep({ label: 'Contacts', kind: 'menu-item' })
    expect(decided(step, [entry, tab]).kind).toBe('twins')
    expect(decided({ ...step, menuPath: ['Master Data'] }, [entry, tab])).toEqual({
      kind: 'certain',
      item: entry,
    })
    expect(decided({ ...step, kind: 'tab' }, [entry, tab])).toEqual({ kind: 'certain', item: tab })
  })

  it('tells equal labels apart by section', () => {
    const items = [
      info({ id: 1, label: 'Edit', section: 'Billing' }),
      info({ id: 2, label: 'Edit', section: 'Shipping' }),
    ]
    expect(decided(planStep({ label: 'Edit', section: 'Shipping' }), items)).toEqual({
      kind: 'certain',
      item: items[1],
    })
  })

  it('never swaps a column filter for the field of the same name', () => {
    const filter = info({ id: 1, label: 'Name filter', kind: 'filter' })
    const field = info({ id: 2, label: 'Name', kind: 'text' })
    const step = planStep({ label: 'Name', action: 'type' })
    expect(decided(step, [filter, field])).toEqual({ kind: 'certain', item: field })
    expect(decided({ ...step, kind: 'filter' }, [filter, field])).toEqual({ kind: 'certain', item: filter })
    expect(decided(step, [filter]).kind).toBe('nothing')
  })

  it('takes the field a lookup button stands beside for its name', () => {
    const items = [
      info({ id: 1, label: 'Zoom', beside: 'Address' }),
      info({ id: 2, label: 'Zoom', beside: 'Contact' }),
      info({ id: 3, label: 'Address', kind: 'text' }),
    ]
    for (const label of ['Address', 'Address lookup', 'magnifying glass next to Address'])
      expect(decided(planStep({ label }), items).kind).toBe(label.includes('next') ? 'unsure' : 'certain')
    expect(decided(planStep({ label: 'Address' }), items)).toEqual({ kind: 'certain', item: items[0] })
    expect(decided(planStep({ label: 'Address', action: 'type' }), items)).toMatchObject({ item: items[2] })
  })

  it('prefers what carries the name itself, unless the plan speaks of a button', () => {
    const tab = info({ id: 1, label: 'Address', kind: 'tab' })
    const lookup = info({ id: 2, label: 'Zoom', beside: 'Address' })
    for (const items of [
      [tab, lookup],
      [lookup, tab],
    ]) {
      expect(decided(planStep({ label: 'Address' }), items)).toEqual({ kind: 'certain', item: tab })
      expect(decided(planStep({ label: 'Address', kind: 'button' }), items)).toEqual({
        kind: 'certain',
        item: lookup,
      })
    }
  })

  it('takes a text field for one to select in, but only if there is no dropdown of that name', () => {
    const step = planStep({ action: 'select', label: 'Country' })
    const field = info({ id: 1, label: 'Country', kind: 'text' })
    const dropdown = info({ id: 2, label: 'Country', kind: 'select' })
    expect(decided(step, [field])).toEqual({ kind: 'certain', item: field })
    expect(decided(step, [field, dropdown])).toEqual({ kind: 'certain', item: dropdown })
  })

  it('never types into a button or clicks a record nobody asked for', () => {
    expect(decided(planStep({ action: 'type' }), [info()]).kind).toBe('nothing')
    expect(decided(planStep(), [info({ isRecordData: true })]).kind).toBe('nothing')
  })
})

describe('whether the labels back the AI', () => {
  const step = planStep({ label: 'New business partner' })
  const near = info({ id: 1, label: 'New partner' })
  const far = info({ id: 2, label: 'Close' })

  it('needs its pick to lead on labels too', () => {
    const list = ranked(step, [near, far])
    expect(agrees(list, near)).toBe(true)
    expect(agrees(list, far)).toBe(false)
  })

  it('leaves a close call to a person', () => {
    const twin = info({ id: 3, label: 'Business partner' })
    const list = ranked(step, [near, twin])
    expect(agrees(list, near)).toBe(false)
  })
  it('finds no control for a message or a branch, however well a label fits', () => {
    for (const action of ['message', 'branch'] as const)
      expect(decide(ranked(planStep({ action, label: 'New' }), [info({ label: 'New' })])).kind).toBe(
        'nothing',
      )
  })
})
