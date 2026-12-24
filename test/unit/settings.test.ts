import { describe, expect, it } from 'vitest'
import { parseConfig } from '../../src/core/config.js'
import { reviewPlan, type Plan } from '../../src/core/plan.js'
import {
  applySetting,
  describeSettings,
  settingFits,
  settingProblems,
  STUDIO_DEFAULTS,
  withStyle,
  type SettingName,
  type Settings,
} from '../../src/core/settings.js'
import { waysAfter, waysIn } from '../../src/orchestrator/ways.js'
import { leftOver } from '../../src/orchestrator/resume.js'
import { readStoredWorkflow, type StoredStep } from '../../src/studio/stored.js'
import { planStep } from './make.js'

const set = (name: SettingName, value: string, settings: Partial<Settings> = {}, optional = false) =>
  applySetting({ optional, settings: { ...STUDIO_DEFAULTS, ...settings } }, name, value)

describe('applySetting', () => {
  it.each<[SettingName, string, Partial<Settings>]>([
    ['highlight', 'Blink', { highlight: 'blink' }],
    ['highlight', 'none', { highlight: 'none' }],
    ['colour', '3', { colour: 3, highlight: 'highlight' }],
    ['side', 'top left', { side: 'TOP_LEFT' }],
    ['side', 'automatic', { side: null }],
    ['distance', '-12', { distance: -12 }],
    ['scroll', 'off', { scroll: false }],
    ['off-screen', 'yes', { offScreen: true }],
    ['entry-rule', 'Is new', { entryRule: 'Is new' }],
    ['start-rule', 'none', { startRule: null }],
    ['place', 'bottom right', { place: 'bottom-right' }],
  ])('takes %s "%s"', (name, value, changes) => {
    expect(set(name, value)).toMatchObject({ ok: true, settings: { ...STUDIO_DEFAULTS, ...changes } })
  })

  it.each<[SettingName, string]>([
    ['highlight', 'glitter'],
    ['colour', '9'],
    ['side', 'inside'],
    ['distance', 'far'],
    ['scroll', 'maybe'],
    ['wait', 'long'],
    ['wait', '0'],
    ['place', 'attic'],
    ['button', 'Watch'],
    ['button', 'Run > script > alert(1)'],
  ])('refuses %s "%s" and says why', (name, value) => {
    const result = set(name, value)
    expect(result.ok).toBe(false)
    expect(result.ok ? '' : result.reason).not.toBe('')
  })

  it('makes a step optional along with its waiting time, and takes both back together', () => {
    const waiting = set('wait', '20')
    expect(waiting).toMatchObject({ ok: true, optional: true, settings: { wait: 20 } })
    expect(set('optional', 'no', { wait: 20 }, true)).toMatchObject({
      ok: true,
      optional: false,
      settings: { wait: null },
    })
  })

  it('adds, replaces and removes extra buttons, and names what has to exist in Studio', () => {
    const first = set('button', 'Watch > video > How to approve')
    expect(first).toMatchObject({ ok: true, names: ['How to approve'] })
    if (!first.ok) return
    const second = applySetting(first, 'link', 'Reject > workflow > Reject an invoice > Open the list')
    expect(second).toMatchObject({ ok: true, names: ['Reject an invoice', 'Open the list'] })
    if (!second.ok) return
    expect(second.settings.buttons.map(({ label, as }) => [label, as])).toEqual([
      ['Watch', 'button'],
      ['Reject', 'link'],
    ])
    const renewed = applySetting(second, 'button', 'watch > link > Intranet page')
    expect(renewed.ok && renewed.settings.buttons).toHaveLength(2)
    const removed = applySetting(second, 'button', 'Watch > none')
    expect(removed.ok && removed.settings.buttons.map(({ label }) => label)).toEqual(['Reject'])
  })
})

describe('settings in a plan', () => {
  const base: Plan = { workflowName: 'W', steps: [], questions: [], basis: 'wish' }
  const problems = (steps: Plan['steps']) => reviewPlan({ ...base, steps }, 'Click New').map(p => p.problem)

  it('finds settings that do not add up', () => {
    const buttons = ['a', 'b', 'c', 'd'].map(label => ({
      label,
      as: 'button' as const,
      opens: 'video' as const,
      target: 'v',
      step: null,
    }))
    const found = settingProblems({ ...STUDIO_DEFAULTS, wait: 5, buttons }, false)
    expect(found.map(([, blocking]) => blocking)).toEqual([false, true])
    const twins = settingProblems({ ...STUDIO_DEFAULTS, buttons: [buttons[0]!, buttons[0]!] }, false)
    expect(twins[0]![0]).toContain('same label')
    const into = [{ ...buttons[0]!, opens: 'workflow' as const }]
    expect(settingProblems({ ...STUDIO_DEFAULTS, buttons: into }, false)[0]![0]).toContain(
      'step it starts at',
    )
  })

  it('fits settings to what a step is', () => {
    expect(settingFits('click', 'highlight')).toBe(true)
    expect(settingFits('click', 'place')).toBe(false)
    expect(settingFits('message', 'highlight')).toBe(false)
    expect(settingFits('message', 'button')).toBe(true)
    expect(settingFits('branch', 'button')).toBe(false)
  })

  const branch = (changes: object) =>
    planStep({
      id: 'b',
      action: 'branch',
      name: 'If new',
      origin: 'person',
      source: 'x',
      branch: { rule: 'Is new', to: 'end', stepId: null, workflow: null, step: null, ...changes },
    })
  const [one, two, three] = ['s1', 's2', 's3'].map(id => planStep({ id, name: id, origin: 'person' }))

  it('wants a branch to lead forward, and to somewhere else than the next step', () => {
    expect(problems([one!, branch({}), two!])).toEqual([])
    expect(problems([one!, two!, branch({})])[0]).toContain('needs a step after it')
    expect(problems([one!, branch({ to: 'step', stepId: 's1' }), two!])[0]).toContain('later step')
    expect(problems([one!, branch({ to: 'step', stepId: 's2' }), two!])[0]).toContain('same step')
    expect(problems([one!, branch({ to: 'step', stepId: 's3' }), two!, three!])).toEqual([])
    expect(problems([one!, branch({ to: 'workflow', workflow: 'Other' }), two!])[0]).toContain(
      'the step it starts',
    )
  })

  it('takes a branching line of the procedure as done once a branch comes from it', () => {
    const procedure = 'Click New\nIf the office is new, stop here'
    const steps = [planStep({ id: 's1', name: 's1' }), planStep({ id: 's2', name: 's2' })]
    const open = reviewPlan({ ...base, basis: 'procedure', steps }, procedure)
    expect(open).toMatchObject([{ blocking: true, line: 'If the office is new, stop here' }])
    const split = { ...branch({}), source: 'If the office is new, stop here' }
    const done = reviewPlan({ ...base, basis: 'procedure', steps: [steps[0]!, split, steps[1]!] }, procedure)
    expect(done).toEqual([])
  })

  it('fills in the house style where a plan says nothing', () => {
    const { steps } = parseConfig(
      {
        ai: { provider: 'ollama', model: 'm' },
        studio: { application: 'A', extensionPath: '.' },
        application: { startUrl: 'https://test.example/', allowedHosts: ['test.example'], testSystem: true },
        steps: { highlight: 'focus' },
      },
      '/',
    )
    const plan = withStyle({ steps: [{}, { settings: { highlight: 'none' as const } }] }, steps)
    expect(plan.steps.map(({ settings }) => settings?.highlight)).toEqual(['focus', 'none'])
    expect(describeSettings({ ...STUDIO_DEFAULTS, highlight: 'focus' })).toBe('in focus')
    expect(describeSettings(STUDIO_DEFAULTS)).toBe('')
  })

  it('knows every way a preview can go', () => {
    const jump = branch({ to: 'step', stepId: 's3' })
    const steps = [one!, jump, two!, three!]
    expect(waysAfter(steps, 0)).toEqual([
      { to: 2, branches: [{ id: 'b', held: false }] },
      { to: 3, branches: [{ id: 'b', held: true }] },
    ])
    expect(waysAfter([one!, branch({}), two!], 0).map(({ to }) => to)).toEqual([2, 'end'])
    const entry = planStep({ id: 's3', settings: { entryRule: 'Is new' } })
    expect(waysIn([one!, two!, entry]).map(({ to }) => to)).toEqual([0, 2])
    const optional = planStep({ id: 'o', optional: true })
    expect(waysIn([optional, two!]).map(({ to }) => to)).toEqual([0, 1])
  })
})

describe('leftOver', () => {
  const stored = (kinds: Array<[StoredStep['kind'], string]>) =>
    readStoredWorkflow({
      id: 'w',
      steps: kinds.map(([kind, name], index) => ({
        id: String(index),
        order: index + 1,
        stepType: { control: 'ATTACHED', message: 'FLOATING', branch: 'SPLIT' }[kind],
        locales: [{ name }],
      })),
    })!.steps
  const saved = [planStep({ name: 'A' }), planStep({ name: 'B' })]

  it('finds what was stored and not noted, and nothing else', () => {
    const extra = leftOver(
      stored([
        ['control', 'A'],
        ['branch', 'Step 2'],
        ['control', 'B'],
        ['control', 'C'],
      ]),
      saved,
    )
    expect(extra?.unnoted.map(({ order }) => order)).toEqual([2, 4])
    const exact = stored([
      ['control', 'A'],
      ['control', 'B'],
    ])
    expect(leftOver(exact, saved)).toEqual({ unnoted: [], dropped: [] })
  })

  it('does not take another draft for its own', () => {
    const other = stored([
      ['control', 'A'],
      ['control', 'Not mine'],
      ['control', 'B'],
    ])
    expect(leftOver(other, saved)).toBeNull()
    expect(leftOver(stored([['control', 'A']]), saved)).toBeNull()
  })
  it('knows a step that was being renamed, and one that was being taken out', () => {
    const draft = stored([
      ['control', 'A'],
      ['control', 'Old name'],
      ['control', 'C'],
    ])
    const renamed = [saved[0]!, { action: 'click' as const, name: null }, planStep({ name: 'C' })]
    expect(leftOver(draft, renamed)).toEqual({ unnoted: [], dropped: [] })
    const extra = leftOver(draft, [saved[0]!, null, planStep({ name: 'C' })])
    expect(extra?.dropped.map(({ name }) => name)).toEqual(['Old name'])
  })
})

describe('readStoredWorkflow', () => {
  const read = (step: object) =>
    readStoredWorkflow({ id: 'w', locales: [{ name: 'W' }], steps: [{ id: 'a', order: 1, ...step }] })
      ?.steps[0]

  it('reads the look of a step', () => {
    const step = read({
      stepType: 'ATTACHED',
      highlightType: 'BLINK_ELEMENT',
      highlightColor: 'COLOR_4',
      autoPosition: false,
      toolPosition: 'LEFT_TOP',
      enableEntryPoint: true,
      entryPointRuleId: 'r',
      ctas: [
        { launcherType: 'URL', displayAs: 'LINK', locales: [{ label: 'More' }], target: { toolId: 't' } },
      ],
    })
    expect(step).toMatchObject({
      kind: 'control',
      look: {
        highlight: 'blink',
        colour: 4,
        side: 'LEFT_TOP',
        hasEntryRule: true,
        buttons: [{ label: 'More', as: 'link', opens: 'link', hasTarget: true }],
      },
    })
  })

  it('still reads a workflow whose settings look different than known', () => {
    expect(read({ ctas: 'none', highlightType: 7, popupPosition: [] })).toMatchObject({
      look: { highlight: 'none', buttons: [], at: { x: 50, y: 50 } },
    })
    expect(read({ highlightType: 'SPARKLE' })?.look.highlight).toBeNull()
  })

  it('reads where a branch leads', () => {
    const workflow = readStoredWorkflow({
      id: 'w',
      steps: [
        { id: 'a', order: 1, stepType: 'SPLIT', splitStep: { ruleId: 'r', flowId: 'w', stepId: 'src-c' } },
        { id: 'b', order: 2, stepType: 'SPLIT', splitStep: { ruleId: 'r', endWorkflow: true } },
        { id: 'c', order: 3, sourceId: 'src-c', stepType: 'FLOATING' },
        { id: 'd', order: 4, stepType: 'SPLIT', splitStep: { flowId: 'other', stepId: 'far' } },
        { id: 'e', order: 5, stepType: 'SPLIT', splitStep: null },
      ],
    })
    expect(workflow?.steps.map(({ branch }) => branch?.to)).toEqual([
      'step',
      'end',
      undefined,
      'workflow',
      null,
    ])
    expect(workflow?.steps[0]?.branch).toEqual({ hasRule: true, to: 'step', order: 3 })
  })
})
