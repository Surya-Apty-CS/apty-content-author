import { describe, expect, it } from 'vitest'
import type { PlanStep } from '../../src/core/plan.js'
import type { ElementInfo } from '../../src/core/types.js'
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
