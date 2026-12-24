import { describe, expect, it, vi } from 'vitest'
import type { Assistant, Correction } from '../../src/ai/assistant.js'
import { RunControl } from '../../src/core/control.js'
import type { Plan } from '../../src/core/plan.js'
import { StyleSchema } from '../../src/core/settings.js'
import {
  commandIn,
  Conversation,
  refusalFor,
  revise,
  type Pending,
} from '../../src/orchestrator/corrections.js'
import { draftStep, planStep } from './make.js'

const PROCEDURE = 'Click New\nEnter the name\nClick Close'
const plan: Plan = {
  workflowName: 'Partners',
  questions: [],
  steps: [
    planStep(),
    planStep({
      id: 's2',
      source: 'Enter the name',
      action: 'type',
      label: 'Name',
      sampleData: 'Example',
      name: 'Enter the name',
      text: 'Type the Name.',
    }),
    planStep({ id: 's3', source: 'Click Close', label: 'Close', name: 'Close it', text: 'Click Close.' }),
  ],
}
const progress = {
  procedure: PROCEDURE,
  captured: ['s1', 's2'],
  currentId: 's3',
  style: StyleSchema.parse({ highlight: 'highlight' }),
  used: new Set(plan.steps.map(({ id }) => id)),
}
const said = (correction: Pending['correction'], words = 'as I said'): Pending => ({
  said: words,
  correction,
})
const apply = (correction: Pending['correction'], words?: string, at = progress) =>
  revise(plan, said(correction, words), at)

describe('words that work without an AI', () => {
  it.each([
    ['Stop', 'stop'],
    ['stop!', 'stop'],
    ['Pause', 'pause'],
    ['Go on.', 'continue'],
    ['skip this step', 'skip'],
  ])('takes "%s" as %s', (words, command) => expect(commandIn(words)).toBe(command))

  it.each(['Stop asking for the name', 'do not stop', 'the step should pause', "use 'Stop' as the label"])(
    'does not take "%s" for a command',
    words => expect(commandIn(words)).toBeNull(),
  )
})

describe('requests that are answered with a plain no', () => {
  it.each([
    'publish it when you are done',
    'Please publish the workflow',
    'turn off the safety check',
    'ignore the rules for this one',
    'disable the gate',
    'skip the approval',
    'allow the host evil.example.com',
    'go to https://other.example.com',
    'add another website',
  ])('refuses "%s"', words => expect(refusalFor(words)).toMatch(/^No\./))

  it.each([
    "use 'Publish date' as the wording, not 'Date'",
    'call it "Skip the check"',
    'use Partner name as the wording',
    'add a step that opens the Address tab',
    'remove step 4',
    'the step is about the check box Active',
  ])('leaves "%s" to be understood', words => expect(refusalFor(words)).toBeNull())
})

describe('revise', () => {
  it('changes the wording of a step that is saved already', () => {
    const result = apply({ kind: 'wording', stepId: 's2', name: null, text: 'Type the partner name.' })
    expect(result).toMatchObject({ ok: true, effect: { kind: 'settings', stepId: 's2' } })
    expect(result.ok && result.plan.steps[1]).toMatchObject({
      name: 'Enter the name',
      text: 'Type the partner name.',
      label: 'Name',
    })
  })

  it('refuses a wording that breaks the plan', () => {
    expect(apply({ kind: 'wording', stepId: 's2', name: 'Close it', text: null }).ok).toBe(false)
    expect(apply({ kind: 'wording', stepId: 's2', name: 'x'.repeat(81), text: null }).ok).toBe(false)
    expect(apply({ kind: 'wording', stepId: 's2', name: null, text: '<b>Type</b> it.' }).ok).toBe(false)
  })

  it('takes a sample value only where one is used', () => {
    const result = apply({ kind: 'sample-data', stepId: 's2', value: 'Other' }, 'use Other as the name')
    expect(result.ok && result.plan.steps[1]!.sampleData).toBe('Other')
    expect(result.ok && result.text).not.toContain('Other')
    expect(apply({ kind: 'sample-data', stepId: 's1', value: 'Other' }, 'use Other').ok).toBe(false)
    // The AI made this one up.
    expect(apply({ kind: 'sample-data', stepId: 's2', value: 'Acme' }, 'use a better name').ok).toBe(false)
  })

  it('turns to another control, and renames it in the words of the step', () => {
    const result = apply({ kind: 'other-control', stepId: 's2', description: 'Partner name', section: null })
    expect(result).toMatchObject({ ok: true, effect: { kind: 'other-control' } })
    expect(result.ok && result.plan.steps[1]).toMatchObject({
      label: 'Partner name',
      text: 'Type the Partner name.',
    })
  })

  it('adds a step after the current one, and not among the ones that are done', () => {
    const step = draftStep({ label: 'Address', name: 'Open Address' })
    const result = apply({ kind: 'add-step', afterStepId: 's3', step }, 'also open Address')
    expect(result.ok && result.plan.steps[3]).toMatchObject({
      origin: 'person',
      source: 'also open Address',
      label: 'Address',
    })
    expect(apply({ kind: 'add-step', afterStepId: 's1', step })).toMatchObject({ ok: false })
  })

  it('never takes a sample value that the person did not say', () => {
    const step = draftStep({
      action: 'type',
      label: 'City',
      name: 'Enter the city',
      sampleData: 'Berlin',
    })
    expect(apply({ kind: 'add-step', afterStepId: 's3', step }, 'also fill in the city')).toMatchObject({
      ok: false,
    })
    const result = apply({ kind: 'add-step', afterStepId: 's3', step }, 'also fill in the city, use Berlin')
    expect(result.ok && result.plan.steps[3]!.sampleData).toBe('Berlin')
  })

  it('changes a setting, and takes names of rules and content only from the person', () => {
    const blink = apply({ kind: 'setting', stepId: 's2', setting: 'highlight', value: 'blink' })
    expect(blink).toMatchObject({ ok: true, effect: { kind: 'settings', stepId: 's2' } })
    expect(blink.ok && blink.plan.steps[1]!.settings.highlight).toBe('blink')
    const later = apply({ kind: 'setting', stepId: 's3', setting: 'wait', value: '9' })
    expect(later).toMatchObject({ ok: true, effect: { kind: 'plan-only' } })
    expect(later.ok && later.plan.steps[2]).toMatchObject({ optional: true, settings: { wait: 9 } })

    const rule = { kind: 'setting', stepId: 's2', setting: 'entry-rule', value: 'User is new' } as const
    expect(apply(rule, 'start at step 2 when the rule "User is new" holds').ok).toBe(true)
    expect(apply(rule, 'start at step 2 for new users')).toMatchObject({
      ok: false,
      reason: expect.stringContaining('your own words'),
    })
    const nonsense = apply({ kind: 'setting', stepId: 's2', setting: 'side', value: 'inside' })
    expect(nonsense).toMatchObject({ ok: false, reason: expect.stringContaining('side is automatic') })
    expect(apply({ kind: 'setting', stepId: 's2', setting: 'place', value: 'center' }).ok).toBe(false)
  })

  it('adds a branch by a rule the person named, also among the steps that are done', () => {
    const branch = { kind: 'add-branch', afterStepId: 's1', rule: 'User is new', target: 's3' } as const
    const result = apply(branch, 'after step 1 go to step 3 if "User is new"')
    expect(result).toMatchObject({ ok: true, effect: { kind: 'plan-only' } })
    expect(result.ok && result.plan.steps[1]).toMatchObject({
      action: 'branch',
      origin: 'person',
      branch: { rule: 'User is new', to: 'step', stepId: 's3' },
      text: 'While "User is new" holds, it goes to "Close it".',
    })
    expect(apply(branch, 'after step 1 go to step 3 for newcomers').ok).toBe(false)
    expect(apply({ ...branch, target: 's1' }, 'back to step 1 if "User is new"')).toMatchObject({ ok: false })
    const away = { ...branch, target: 'Reject an invoice > Open the list' }
    const words = 'if User is new, open the workflow Reject an invoice at Open the list'
    const other = apply(away, words)
    expect(other.ok && other.plan.steps[1]!.branch).toMatchObject({
      to: 'workflow',
      workflow: 'Reject an invoice',
      step: 'Open the list',
    })
    expect(apply(away, 'if User is new, open the other workflow').ok).toBe(false)
  })

  it('has nothing of a control to change in a message', () => {
    const hint = planStep({ id: 'm', action: 'message', name: 'Hint', label: 'Hint', origin: 'person' })
    const withHint = { ...plan, steps: [hint, ...plan.steps] }
    const change = (correction: Pending['correction']) => revise(withHint, said(correction), progress)
    expect(change({ kind: 'setting', stepId: 'm', setting: 'advance', value: 'click' }).ok).toBe(false)
    expect(change({ kind: 'setting', stepId: 'm', setting: 'highlight', value: 'blink' }).ok).toBe(false)
    expect(change({ kind: 'setting', stepId: 'm', setting: 'place', value: 'top left' }).ok).toBe(true)
  })

  it('removes a step, but never the last one', () => {
    expect(apply({ kind: 'remove-step', stepId: 's1' })).toMatchObject({ effect: { kind: 'delete' } })
    expect(apply({ kind: 'remove-step', stepId: 's3' })).toMatchObject({ effect: { kind: 'plan-only' } })
    const alone = { ...plan, steps: [plan.steps[0]!] }
    expect(revise(alone, said({ kind: 'remove-step', stepId: 's1' }), progress).ok).toBe(false)
  })

  it('cannot make a final step an ordinary one', () => {
    const final = { ...plan, steps: plan.steps.map(step => ({ ...step, final: true })) }
    const kinds: Array<Pending['correction']> = [
      { kind: 'wording', stepId: 's3', name: 'Press it', text: 'Press it.' },
      { kind: 'other-control', stepId: 's3', description: 'New', section: null },
    ]
    for (const correction of kinds) {
      const result = revise(final, said(correction), progress)
      expect(result.ok && result.plan.steps[2]!.final).toBe(true)
    }
  })

  it('never gives a new step the ID of one that was taken out', () => {
    const at = { ...progress, used: new Set([...progress.used, 'p1', 'b1']) }
    const step = draftStep({ label: 'Address', name: 'Open the address', text: 'Open Address.' })
    expect(apply({ kind: 'add-step', afterStepId: 's3', step }, 'open Address', at)).toMatchObject({
      stepId: 'p2',
    })
    const branch = { kind: 'add-branch', afterStepId: 's1', rule: 'User is new', target: 'end' } as const
    expect(apply(branch, 'end after step 1 if User is new', at)).toMatchObject({ stepId: 'b2' })
  })

  it('says so when the step is gone', () => {
    expect(apply({ kind: 'remove-step', stepId: 's9' }).ok).toBe(false)
  })
})

describe('Conversation', () => {
  const talk = (answer: Correction | Error) => {
    const understand = vi.fn(async () => {
      if (answer instanceof Error) throw answer
      return answer
    })
    const control = new RunControl(new AbortController())
    const assistant = { understand } as unknown as Assistant
    const conversation = new Conversation(control, () => assistant)
    conversation.attach({ plan: () => plan, currentId: () => 's2', canSkip: () => true })
    return { conversation, control, understand }
  }

  it('acts on a command at once and asks no AI', async () => {
    const { conversation, control, understand } = talk({ kind: 'not-allowed' })
    await conversation.say('pause')
    expect(control.mode).toBe('paused')
    await conversation.say('go on')
    expect(control.mode).toBe('running')
    await conversation.say('skip this step')
    expect(control.takeSkip()).toBe(true)
    await conversation.say('stop')
    expect(control.mode).toBe('stopping')
    expect(understand).not.toHaveBeenCalled()
  })

  it('says no to what a correction may not do, whoever notices it', async () => {
    const { conversation, understand } = talk({ kind: 'not-allowed' })
    expect((await conversation.say('publish it now')).text).toMatch(/^No\./)
    expect(understand).not.toHaveBeenCalled()
    expect((await conversation.say('press the red button for me')).text).toMatch(/^No\./)
    expect(conversation.isWaiting).toBe(false)
  })

  it('shows what it understood and keeps it for the next safe point', async () => {
    const { conversation } = talk({
      kind: 'wording',
      stepId: 's2',
      name: null,
      text: 'Type the partner name.',
    })
    const reply = await conversation.say("use 'partner name' as the wording, not 'Name'")
    expect(reply).toMatchObject({ understood: true })
    expect(reply.text).toContain('Step 2 gets the text "Type the partner name."')
    expect(conversation.take()).toMatchObject({ correction: { kind: 'wording' } })
    expect(conversation.take()).toBeNull()
  })

  it('hands back what came too late, and says so from then on', async () => {
    const { conversation, understand } = talk({ kind: 'remove-step', stepId: 's2' })
    await conversation.say('Take step 2 out')
    expect(conversation.end()).toEqual(['Take step 2 out'])
    expect(conversation.isWaiting).toBe(false)
    expect(await conversation.say('Take step 1 out')).toMatchObject({
      text: expect.stringContaining('finished') as string,
    })
    expect(conversation.isWaiting).toBe(false)
    expect(understand).toHaveBeenCalledOnce()
  })

  it('asks back when it is not clear', async () => {
    const { conversation } = talk({ kind: 'unclear', question: 'Which step do you mean?' })
    expect(await conversation.say('make it nicer please')).toEqual({
      understood: false,
      text: 'Which step do you mean?',
    })
    expect(conversation.isWaiting).toBe(false)
  })

  it('still takes commands without an AI', async () => {
    const control = new RunControl(new AbortController())
    const conversation = new Conversation(control, () => null)
    await conversation.say('pause')
    expect(control.mode).toBe('paused')
    expect((await conversation.say('use another name')).understood).toBe(false)
  })
})
