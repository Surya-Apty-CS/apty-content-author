import { describe, expect, it } from 'vitest'
import { hostAllowed, judge, looksFinal } from '../../src/policy/gate.js'
import { getProfile } from '../../src/profiles/index.js'
import { info, planStep } from './make.js'

const generic = getProfile('generic')
const ln = getProfile('infor-ln')

describe('looksFinal', () => {
  it.each([
    'Save',
    'Save & Close',
    'Delete',
    'Approve',
    'Speichern',
    'Löschen',
    'Enregistrer',
    'Guardar',
    'Kaydet',
    '保存',
    '削除',
  ])('recognises the button "%s"', label => expect(looksFinal(info({ label }), generic)).toBe(true))

  it.each(['New', 'Cancel', 'Next', 'Save as', 'Post Code', 'Remove filter', 'Saved views'])(
    'lets "%s" through',
    label => expect(looksFinal(info({ label }), generic)).toBe(false),
  )

  it('goes by the LN command code when the label says nothing', () => {
    expect(looksFinal(info({ label: '???', code: 'std-file.save' }), ln)).toBe(true)
    expect(looksFinal(info({ label: '???', code: 'std-edit.new' }), ln)).toBe(false)
  })

  it('knows that a menu entry names a screen', () => {
    expect(looksFinal(info({ label: 'Post Batches', kind: 'menu-item' }), generic)).toBe(false)
    expect(looksFinal(info({ label: 'Delete', kind: 'menu-item' }), generic)).toBe(true)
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
