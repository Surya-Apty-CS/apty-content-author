import { describe, expect, it } from 'vitest'
import { consequenceOf } from '../../src/policy/consequence.js'
import { hostAllowed, judge } from '../../src/policy/gate.js'
import { getProfile } from '../../src/profiles/index.js'
import { info, planStep } from './make.js'

const generic = getProfile('generic')
const ln = getProfile('infor-ln')

describe('consequenceOf', () => {
  it.each([
    'Save',
    'Save & Close',
    'Save as draft',
    'Remove filter and delete',
    'Post Code and submit',
    'Delete',
    'Approve',
    'Speichern',
    'Löschen',
    'Enregistrer',
    'Guardar',
    'Kaydet',
    '保存',
    '削除',
  ])('recognises the button "%s"', label => expect(consequenceOf(info({ label }), generic)).toBe('final'))

  it.each(['New', 'Cancel', 'Next', 'Save as', 'Post Code', 'Remove filter', 'Saved views'])(
    'lets "%s" through',
    label => expect(consequenceOf(info({ label }), generic)).toBe('none'),
  )

  it('goes by the LN command code when the label says nothing', () => {
    expect(consequenceOf(info({ label: '???', code: 'std-file.save' }), ln)).toBe('final')
    expect(consequenceOf(info({ label: '', code: 'std-edit.new' }), ln)).toBe('none')
  })

  it('takes a tree entry for a screen, and is not sure about pop-up menus, links and nameless buttons', () => {
    const entry = info({ label: 'Post Batches', kind: 'menu-item' })
    expect(consequenceOf({ ...entry, menuPath: ['Finance'] }, generic)).toBe('none')
    expect(consequenceOf(entry, generic)).toBe('unclear')
    expect(consequenceOf({ ...entry, label: 'Delete' }, generic)).toBe('final')
    expect(consequenceOf(info({ label: 'Delete this record', kind: 'link' }), generic)).toBe('unclear')
    expect(consequenceOf(info({ label: '' }), generic)).toBe('unclear')
    expect(consequenceOf(info({ label: 'Name', labelSource: 'nearby text' }), generic)).toBe('unclear')
  })
})

describe('hostAllowed', () => {
  it('matches whole hosts only', () => {
    const allowed = ['app.example.com', '*.ln.example.com']
    expect(hostAllowed('https://app.example.com/x', allowed)).toBe(true)
    expect(hostAllowed('https://a.ln.example.com/', allowed)).toBe(true)
    expect(hostAllowed('https://app.example.com.evil.test/', allowed)).toBe(false)
    expect(hostAllowed('https://evilln.example.com/', allowed)).toBe(false)
    expect(hostAllowed('about:blank', allowed)).toBe(false)
  })
})

describe('judge', () => {
  const base = { profile: generic, pageUrl: 'https://app.test/', allowedHosts: ['app.test'] }

  it('never presses a final step, whatever the plan or the label says', () => {
    expect(judge({ ...base, step: planStep({ final: true }), info: info() }).kind).toBe('capture-only')
    expect(judge({ ...base, step: planStep(), info: info({ label: 'Submit' }) }).kind).toBe('capture-only')
  })

  it('goes by the real label when the one it sees is a stand-in', () => {
    const cell = info({ kind: 'button', label: 'Example Bikes', isRecordData: true, consequence: 'final' })
    expect(judge({ ...base, step: planStep({ kind: 'cell' }), info: cell }).kind).toBe('capture-only')
  })

  it('asks before choosing an act from a menu', () => {
    const step = planStep({ action: 'select', sampleData: 'Delete' })
    expect(judge({ ...base, step, info: info({ label: 'Actions' }) }).kind).toBe('ask')
    expect(judge({ ...base, step, info: info({ label: 'Actions', tag: 'select' }) }).kind).toBe('allow')
  })

  it('refuses other hosts and passwords', () => {
    expect(judge({ ...base, pageUrl: 'https://other.test/', step: planStep(), info: info() }).kind).toBe(
      'refuse',
    )
    expect(
      judge({ ...base, step: planStep({ action: 'type' }), info: info({ type: 'password', kind: 'text' }) })
        .kind,
    ).toBe('refuse')
  })

  it('asks before Enter could submit a form', () => {
    const step = planStep({ action: 'press-enter' })
    expect(judge({ ...base, step, info: info({ kind: 'text', label: 'Name' }) }).kind).toBe('ask')
    expect(judge({ ...base, step, info: info({ kind: 'filter', label: 'Name' }) }).kind).toBe('allow')
  })
})
