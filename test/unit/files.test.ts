import { mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { parseConfig } from '../../src/core/config.js'
import { Ledger } from '../../src/core/ledger.js'
import { cleanProcedure } from '../../src/core/procedure.js'
import { freshRecord, outcomeOf } from '../../src/orchestrator/state.js'
import { planStep } from './make.js'

const settings = (application: Record<string, unknown> = {}) => ({
  ai: { provider: 'ollama', model: 'm' },
  studio: { application: 'LN' },
  application: { startUrl: 'https://ln.test/', allowedHosts: ['ln.test'], testSystem: true, ...application },
})

describe('settings', () => {
  it('fills in the rest and reads paths from the file', () => {
    expect(parseConfig(settings(), '/work')).toMatchObject({
      runsDir: '/work/runs',
      timing: { findSeconds: 15 },
    })
  })

  it('insists on a test system and never takes a key', () => {
    expect(() => parseConfig(settings({ testSystem: false }), '/')).toThrow('test system')
    const withKey = { ...settings(), ai: { provider: 'openai', model: 'm', apiKeyEnv: 'sk-abc' } }
    expect(() => parseConfig(withKey, '/')).toThrow('never the key itself')
  })
})

describe('procedure text', () => {
  it('drops characters a reviewer cannot see', () => {
    expect(cleanProcedure('Click\u200b New\u{e0041}\r\n\r\n\r\n\r\nThen stop')).toBe('Click New\n\nThen stop')
  })
  it('says so when there is no text', () => {
    expect(() => cleanProcedure('  ')).toThrow('no text')
  })
})

describe('ledger', () => {
  const plan = {
    workflowName: 'W',
    questions: [],
    steps: [planStep({ action: 'type', sampleData: 'saved' })],
  }

  it('hides samples and secrets in text, keeps its own words, and survives a cut-off line', () => {
    const ledger = Ledger.create(mkdtempSync(join(tmpdir(), 'ledger-')), plan, 'text')
    ledger.write({
      type: 'step',
      record: { ...freshRecord('s1'), state: 'saved', note: 'typed saved at ?token=abc123' },
    })
    const path = join(ledger.folder, 'ledger.jsonl')
    expect(readFileSync(path, 'utf8')).toContain('typed [sample] at ?token=[hidden]')
    expect(ledger.steps().get('s1')?.state).toBe('saved')
    ledger.write({ type: 'note', stepId: null, text: 'x' })
    expect(ledger.entries()).toHaveLength(2)
  })

  it('does not open a run outside its folder', () => {
    expect(() => Ledger.open(tmpdir(), '../etc')).toThrow('no run')
  })
})

describe('outcomeOf', () => {
  const good = {
    ...freshRecord('s1'),
    order: 1,
    state: 'previewed' as const,
    checks: [{ name: 'preview' as const, status: 'pass' as const, detail: '' }],
  }
  it('calls a step passed only when the preview showed it', () => {
    expect(outcomeOf(good, false)).toBe('PASSED')
    expect(outcomeOf({ ...good, repairs: ['x'] }, false)).toBe('REPAIRED')
    expect(outcomeOf({ ...good, checks: [] }, false)).toBe('NEEDS YOU')
    expect(
      outcomeOf(
        { ...good, checks: [...good.checks, { name: 'lasting', status: 'fail', detail: '' }] },
        false,
      ),
    ).toBe('NEEDS YOU')
    expect(outcomeOf(freshRecord('s2'), false)).toBe('NEEDS YOU')
  })
})
