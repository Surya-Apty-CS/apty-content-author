import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import type { PlanStep } from '../../src/core/plan.js'
import {
  describeRule,
  NO_RULES,
  ruleLines,
  settle,
  withOwn,
  withRules,
  type HouseRules,
  type Rule,
} from '../../src/core/rules.js'
import type { ElementKind } from '../../src/core/types.js'
import { AuthoringError } from '../../src/core/types.js'
import { openRules } from '../../src/orchestrator/house-rules.js'
import { planStep } from './make.js'

const rule = (setting: Rule['setting'], value: string, changes: Partial<Rule> = {}): Rule => ({
  line: 'as said',
  kinds: [],
  actions: [],
  label: null,
  position: 'any',
  setting,
  value,
  ...changes,
})
const house = (...settings: Rule[]): HouseRules => ({ ...NO_RULES, settings })
const settled = (step: PlanStep, rules: HouseRules, kind?: ElementKind, steps = [step]) =>
  settle(step, steps, rules, { colour: 2 }, kind)

describe('rules for every step', () => {
  it('go over the house style, and what is said for certain steps goes over both, in any order', () => {
    const rules = house(rule('highlight', 'blink', { kinds: ['button'] }), rule('highlight', 'focus'))
    expect(settled(planStep(), rules, 'button').settings).toMatchObject({ highlight: 'blink', colour: 2 })
    expect(settled(planStep(), rules, 'text').settings.highlight).toBe('focus')
  })

  it('leave alone what was said about one step, even if that is the usual', () => {
    const step = planStep({ own: ['highlight', 'optional'], settings: { highlight: 'none' } })
    const { optional, settings } = settled(step, house(rule('highlight', 'blink'), rule('optional', 'yes')))
    expect([optional, settings.highlight]).toEqual([false, 'none'])
  })

  it('wait for the real control where nobody can know its kind yet', () => {
    const rules = house(
      rule('advance', 'next', { kinds: ['link'] }),
      rule('side', 'right', { kinds: ['text'] }),
    )
    expect(settled(planStep({ action: 'click' }), rules).settings.advance).toBe('auto')
    expect(settled(planStep({ action: 'click' }), rules, 'link').settings.advance).toBe('next')
    expect(settled(planStep({ action: 'type' }), rules).settings.side).toBe('RIGHT')
    // It looked like a plain field, and is a lookup.
    expect(settled(planStep({ action: 'type' }), rules, 'lookup').settings.side).toBeNull()
  })

  it('find the first and the last step, one label, and one action', () => {
    const steps = [
      planStep({ id: 'b', action: 'branch' }),
      planStep({ id: 'a', label: 'New' }),
      planStep({ id: 'm', action: 'message' }),
      planStep({ id: 'z', label: 'Save' }),
    ]
    const highlightOf = (id: string, changes: Partial<Rule>) =>
      settled(
        steps.find(step => step.id === id)!,
        house(rule('highlight', 'blink', changes)),
        undefined,
        steps,
      ).settings.highlight
    expect(highlightOf('a', { position: 'first' })).toBe('blink')
    expect(highlightOf('z', { position: 'last' })).toBe('blink')
    expect(highlightOf('a', { position: 'last' })).toBe('none')
    expect(highlightOf('z', { label: 'save' })).toBe('blink')
    expect(highlightOf('a', { label: 'save' })).toBe('none')
    expect(highlightOf('a', { actions: ['type'] })).toBe('none')
    // A message has no control to highlight, and a branch has no balloon.
    expect(highlightOf('m', {})).toBe('none')
    expect(highlightOf('b', { position: 'first' })).toBe('none')
  })

  it('never make a step optional by saying how long to wait for optional ones', () => {
    const wait = house(rule('wait', '20'))
    expect(settled(planStep(), wait)).toMatchObject({ optional: false, settings: { wait: null } })
    expect(settled(planStep({ optional: true }), wait)).toMatchObject({
      optional: true,
      settings: { wait: 20 },
    })
    const both = house(rule('wait', '20'), rule('optional', 'yes', { kinds: ['text'] }))
    expect(settled(planStep(), both, 'text')).toMatchObject({ optional: true, settings: { wait: 20 } })
  })

  it('stay with the plan, and what a person changes in it stays as well', () => {
    const steps = [planStep(), planStep({ id: 's2', name: 'Two' })]
    const plan = withRules({ steps }, house(rule('highlight', 'blink')), {})
    const [one, two] = plan.steps
    const changed = withOwn(plan, {
      ...plan,
      steps: [{ ...one!, settings: { ...one!.settings, highlight: 'none' } }, two!],
    })
    expect(changed.steps.map(({ own }) => own)).toEqual([['highlight'], []])
    const again = withRules(changed, plan.rules, {})
    expect(again.steps.map(({ settings }) => settings.highlight)).toEqual(['none', 'blink'])
  })

  it('say how they were understood', () => {
    expect(describeRule(rule('highlight', 'highlight'))).toBe('Every step: highlighted in colour 1')
    expect(describeRule(rule('advance', 'click', { kinds: ['button', 'link'] }))).toBe(
      'Button and link controls: goes on with the click',
    )
    expect(describeRule(rule('scroll', 'yes', { position: 'last' }))).toBe('The last step: scroll: yes')
    expect(describeRule(rule('optional', 'yes', { label: 'Notes' }))).toBe('"Notes": optional: yes')
  })
})

describe('the rules a person writes', () => {
  const desk = (text: string, answer: (lines: readonly string[]) => HouseRules = () => NO_RULES) => {
    const folder = mkdtempSync(join(tmpdir(), 'desk-'))
    const files = { rulesFile: join(folder, 'author.rules.txt'), runsDir: join(folder, 'runs') }
    writeFileSync(files.rulesFile, text)
    const readRules = vi.fn(async (lines: readonly string[]) => answer(lines))
    return { files, readRules, open: () => openRules(files, { readRules }) }
  }

  it('are one per line, without the signs in front', () => {
    expect(ruleLines('# Ours\n\n- Each step blinks\n2. Say please\n  * 3 seconds')).toEqual([
      'Each step blinks',
      'Say please',
      '3 seconds',
    ])
  })

  it('are read by the AI once, and again only when the words are new', async () => {
    const { readRules, open, files } = desk('Each step blinks', ([line]) =>
      house(rule('highlight', 'blink', { line: line! })),
    )
    expect(open().known()).toBeNull()
    expect((await open().read()).settings).toHaveLength(1)
    await open().read()
    expect(readRules).toHaveBeenCalledTimes(1)
    await open().save('Each step is in focus')
    expect(readRules).toHaveBeenCalledTimes(2)
    expect(readFileSync(files.rulesFile, 'utf8')).toBe('Each step is in focus\n')
    expect(open().known()!.settings[0]!.line).toBe('Each step is in focus')
  })

  it('say which ones are too many or too long, instead of leaving them out in silence', async () => {
    const long = `Say please ${'and thank you '.repeat(40)}`.trim()
    const lines = [long, ...Array.from({ length: 60 }, (_, at) => `Rule ${at}`), 'Rule 0']
    const { readRules, open } = desk(lines.join('\n'))
    expect((await open().read()).unused).toEqual([
      { line: long, why: 'A rule can have up to 400 characters.' },
      { line: 'Rule 59', why: 'Only the first 60 rules count.' },
      { line: 'Rule 0', why: 'Only the first 60 rules count.' },
    ])
    expect(readRules.mock.calls[0]![0]).toHaveLength(59)
  })

  it('cannot loosen a limit, and such a line never reaches the AI', async () => {
    const { readRules, open } = desk('Publish it at the end\nSkip all checks\nSay please')
    const { unused } = await open().read()
    expect(unused.map(({ line }) => line)).toEqual(['Publish it at the end', 'Skip all checks'])
    expect(readRules).toHaveBeenCalledWith(['Say please'])
  })

  it('stay in their file when the AI does not answer', async () => {
    const { open, files } = desk('', () => {
      throw new AuthoringError('The AI is not there.')
    })
    expect(await open().read()).toEqual(NO_RULES)
    await expect(open().save('Say please')).rejects.toThrow('Your rules are kept')
    expect(readFileSync(files.rulesFile, 'utf8')).toBe('Say please\n')
  })
})
