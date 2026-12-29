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

  it.each(['Update', 'OK', 'Apply', 'Accept', 'Insert', 'Übernehmen', 'Accepter', 'Aceptar', '更新'])(
    'asks about the button "%s", which stores something on some screens',
    label => expect(consequenceOf(info({ label }), generic)).toBe('unclear'),
  )

  it.each(['Einreichen', 'Soumettre', '公開', '发布'])('takes "%s" for final', label =>
    expect(consequenceOf(info({ label }), generic)).toBe('final'),
  )

  it('knows the buttons of ServiceNow that store a record, and settings cannot make it forget them', () => {
    const update = info({ label: 'Update', code: 'sysverb_update' })
    expect(consequenceOf(update, getProfile('servicenow'))).toBe('final')
    const changed = getProfile('servicenow', { servicenow: { finalCodes: ['SysVerb_Close'], codes: [] } })
    expect(changed.codes).toEqual(getProfile('servicenow').codes)
    expect(consequenceOf(update, changed)).toBe('final')
    expect(consequenceOf(info({ label: 'Close', code: 'sysverb_close' }), changed)).toBe('final')
  })

  it.each([
    'New',
    'Cancel',
    'Next',
    'Save as',
    'Post Code',
    'Remove filter',
    'Saved views',
    'Create new account',
    'Update history',
  ])('lets "%s" through', label => expect(consequenceOf(info({ label }), generic)).toBe('none'))

  it.each([
    [
      'button',
      'Post|Finalize|Post and Finalize Transactions|Approve Process|Confirm Receipt|Create Invoice',
      'final',
    ],
    ['button', 'Write Off|Close Periods|Put Away|Release|Submit|Reject', 'final'],
    ['button', 'Convert|Reconcile|Activate|Rebuild|Transfer|Process|Apply|Generate|Update|Create', 'unclear'],
    ['button', 'Continue|Select|Print|Map|Compose|Calculate|Doubtful|Create Reversal Document', 'unclear'],
    ['menu-item', 'Receive|Generate Lot|Generate Outbound Advice|Convert|Activate|Process', 'unclear'],
    ['menu-item', 'Write Off Payment Differences|Close Periods|Post Integration Transactions', 'unclear'],
    ['button', 'New|Refresh|Close|Match Goods Receipt|Not Selected|Drillback|Run Comparison', 'none'],
    ['menu-item', 'Transaction Entry|Quick Export|Order Line Details|Create Manual Sales Invoice', 'none'],
  ] as const)('judges what a %s of LN does by its label: %s', (kind, labels, consequence) => {
    for (const label of labels.split('|'))
      expect([label, consequenceOf(info({ label, kind, inNavigation: false, expanded: null }), ln)]).toEqual([
        label,
        consequence,
      ])
  })

  it('takes the same words in the menu of LN for screens, and "Continue" elsewhere for harmless', () => {
    for (const label of ['Put Away', 'Close Periods', 'Print', 'Reconcile'])
      expect(consequenceOf(info({ label, kind: 'menu-item', inNavigation: true }), ln)).toBe('none')
    expect(consequenceOf(info({ label: 'Continue' }), generic)).toBe('none')
  })

  it('goes by the LN command code when the label says nothing', () => {
    expect(consequenceOf(info({ label: '???', code: 'std-file.save' }), ln)).toBe('final')
    expect(consequenceOf(info({ label: '', code: 'std-edit.new' }), ln)).toBe('none')
    expect(consequenceOf(info({ label: '???', code: 'std-file.save_and_print' }), ln)).toBe('final')
    expect(consequenceOf(info({ label: '???', code: 'std-file.saved' }), ln)).toBe('none')
    // Not among the final ones, but nobody would call it harmless.
    expect(consequenceOf(info({ label: '', code: 'form-order.close_and_save' }), ln)).toBe('unclear')
    expect(consequenceOf(info({ label: 'Close', code: 'form-order.close_and_save' }), ln)).toBe('none')
    for (const label of ['✓', '✕', '\ue872', ' '])
      for (const code of [null, 'form-order.apply', 'form-order.check_in', 'form-order.cancel_order'])
        expect(consequenceOf(info({ label, code }), ln)).toBe('unclear')
    // A name from beside it can only make it worse.
    const beside = { labelSource: 'nearby text' as const, code: 'form-order.apply' }
    expect(consequenceOf(info({ ...beside, label: 'Delete' }), ln)).toBe('final')
    expect(consequenceOf(info({ ...beside, label: 'Address' }), ln)).toBe('unclear')
  })

  it('takes a tree entry for a screen, and is not sure about pop-up menus, links and nameless buttons', () => {
    const entry = info({ label: 'Post Batches', kind: 'menu-item' })
    expect(consequenceOf({ ...entry, inNavigation: true }, generic)).toBe('none')
    expect(consequenceOf(entry, generic)).toBe('unclear')
    expect(consequenceOf({ ...entry, label: 'Delete' }, generic)).toBe('final')
    expect(consequenceOf(info({ label: 'Delete this record', kind: 'link' }), generic)).toBe('unclear')
    expect(consequenceOf(info({ label: '' }), generic)).toBe('unclear')
    expect(consequenceOf(info({ label: 'Action', labelSource: 'column' }), generic)).toBe('unclear')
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
  const base = {
    profile: generic,
    pageUrl: 'https://app.test/',
    frameUrl: 'https://app.test/',
    allowedHosts: ['app.test'],
  }

  it('never presses a final step, whatever the plan or the label says', () => {
    expect(judge({ ...base, step: planStep({ final: true }), info: info() }).kind).toBe('capture-only')
    expect(judge({ ...base, step: planStep(), info: info({ label: 'Submit' }) }).kind).toBe('capture-only')
  })

  it.each([
    'Authorize',
    'Resubmit',
    'Unpost',
    'Terminate Contract',
    'Cancel Order',
    'Close Order',
    'Cancel order (Esc)',
    'Close order Details cannot be changed any more',
  ])('never presses "%s", also when the plan does not call it final', label => {
    expect(judge({ ...base, step: planStep({ label }), info: info({ label }) }).kind).toBe('capture-only')
  })

  it.each([
    'Close order details',
    'Close order details panel (Esc)',
    'Cancel order search',
    'Create invoice report',
    'Post codes',
  ])('presses "%s", which only opens or closes something', label => {
    expect(judge({ ...base, step: planStep({ label }), info: info({ label }) }).kind).toBe('allow')
  })

  it('never presses anything for a message or a branch', () => {
    for (const action of ['message', 'branch'] as const)
      expect(judge({ ...base, step: planStep({ action }), info: info() }).kind).toBe('refuse')
  })

  it('goes by the real label when the one it sees is a stand-in', () => {
    const cell = info({ kind: 'button', label: 'Example Bikes', isRecordData: true, consequence: 'final' })
    expect(judge({ ...base, step: planStep({ kind: 'cell' }), info: cell }).kind).toBe('capture-only')
  })

  it('asks before choosing an act from a menu', () => {
    const step = planStep({ action: 'select', sampleData: 'Delete' })
    expect(judge({ ...base, step, info: info({ label: 'Actions' }) }).kind).toBe('ask')
    expect(judge({ ...base, step, info: info({ label: 'Actions', tag: 'select' }) }).kind).toBe('ask')
    const harmless = planStep({ action: 'select', sampleData: 'Germany' })
    expect(judge({ ...base, step: harmless, info: info({ label: 'Country' }) }).kind).toBe('allow')
  })

  it('asks before pressing a cell of a list that is looked for by the name of an act', () => {
    const cell = info({ kind: 'cell', label: 'Actions', isRecordData: true, consequence: 'none' })
    const verdict = (sampleData: string) =>
      judge({ ...base, step: planStep({ kind: 'cell', sampleData }), info: cell }).kind
    expect(['Post invoice', 'Delete', 'Riverton'].map(verdict)).toEqual(['ask', 'ask', 'allow'])
  })

  it('asks before a switch that acts at once, and lets a box in a form be ticked', () => {
    const step = planStep({ action: 'check' })
    const box = info({ kind: 'checkbox', label: 'Publish', consequence: 'final' })
    expect(judge({ ...base, step, info: { ...box, role: 'switch' } }).kind).toBe('ask')
    expect(judge({ ...base, step, info: box }).kind).toBe('allow')
  })

  it('refuses a control in a frame of another address', () => {
    const verdict = judge({ ...base, frameUrl: 'https://ads.test/', step: planStep(), info: info() })
    expect(verdict).toMatchObject({ kind: 'refuse', reason: expect.stringContaining('ads.test') as string })
    const unknown = judge({ ...base, frameUrl: '', step: planStep(), info: info() })
    expect(unknown).toMatchObject({
      kind: 'refuse',
      reason: expect.stringContaining('not known whose') as string,
    })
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

describe('the one press of "Save" a person can allow', () => {
  const base = {
    profile: generic,
    pageUrl: 'https://app.test/',
    frameUrl: 'https://app.test/',
    allowedHosts: ['app.test'],
    saveAllowed: true,
  }
  const button = (changes: Parameters<typeof info>[0]) => info({ consequence: 'final', ...changes })
  const kindFor = (changes: Parameters<typeof info>[0], profile = generic) =>
    judge({ ...base, profile, step: planStep({ final: true }), info: button(changes) }).kind

  it('covers a plain save, in any language, and by its LN command', () => {
    expect(kindFor({ label: 'Save' })).toBe('allow')
    expect(kindFor({ label: 'Speichern' })).toBe('allow')
    expect(kindFor({ label: 'Save', code: 'std-file.save' }, ln)).toBe('allow')
  })

  it.each([
    'Delete',
    'Approve',
    'Post',
    'Send',
    'Submit',
    'Confirm',
    'Save and post',
    'Save & Close',
    'Publish',
  ])('never covers "%s"', label => expect(kindFor({ label })).toBe('capture-only'))

  it('goes by what the button really is', () => {
    expect(kindFor({ label: 'Save', code: 'std-edit.delete' }, ln)).toBe('capture-only')
    expect(kindFor({ label: 'Save', code: 'std-file.save_exit' }, ln)).toBe('capture-only')
    // The label is the plan's word here. The real one is withheld, and it is not a plain save.
    expect(kindFor({ label: 'Save', isRecordData: true })).toBe('capture-only')
    expect(kindFor({ label: 'Save', labelSource: 'nearby text' })).toBe('capture-only')
    expect(kindFor({ label: 'Save', kind: 'link' })).toBe('capture-only')
  })

  it('does not reach further than one press on this application', () => {
    const save = button({ label: 'Save' })
    const step = planStep({ final: true })
    expect(judge({ ...base, step, info: save, saveAllowed: false }).kind).toBe('capture-only')
    expect(judge({ ...base, step, info: save, pageUrl: 'https://other.test/' }).kind).toBe('refuse')
    expect(judge({ ...base, step: { ...step, action: 'press-enter' }, info: save }).kind).toBe('capture-only')
  })
})
