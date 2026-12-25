import { appendFileSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { allowHost, chooseApplication, loadConfig, parseConfig, readJson } from '../../src/core/config.js'
import { Ledger, redact } from '../../src/core/ledger.js'
import { cleanProcedure, procedureIn } from '../../src/core/procedure.js'
import { outcomeOf } from '../../src/orchestrator/state.js'
import { freshRecord } from '../../src/orchestrator/records.js'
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

  it('sends nothing without encryption, except to this computer', () => {
    const at = (baseUrl: string) => ({ ...settings(), ai: { provider: 'openai', model: 'm', baseUrl } })
    expect(() => parseConfig(at('http://ai.test/v1'), '/')).toThrow('https://')
    expect(parseConfig(at('http://localhost:11434'), '/').ai.baseUrl).toBe('http://localhost:11434')
  })

  it('notices what is misspelled in a profile', () => {
    const withProfile = (servicenow: object) => ({ ...settings(), profiles: { servicenow } })
    expect(() => parseConfig(withProfile({ finalcodes: [] }), '/')).toThrow('finalcodes')
    expect(() => parseConfig(withProfile({ volatileValues: ['('] }), '/')).toThrow('valid pattern')
    const { profiles } = parseConfig(withProfile({ finalCodes: ['sysverb_close'] }), '/')
    expect(profiles.servicenow).toEqual({ finalCodes: ['sysverb_close'] })
  })

  it('always allows the host it starts at', () => {
    const { application } = parseConfig(settings({ allowedHosts: undefined }), '/')
    expect(application.allowedHosts).toEqual(['ln.test'])
  })

  it('keeps what a person decided during a run, and nothing else changes in the file', () => {
    const path = join(mkdtempSync(join(tmpdir(), 'config-')), 'author.config.json')
    writeFileSync(path, JSON.stringify(settings()))
    const config = loadConfig(path)
    expect(allowHost(config, 'inner.ln.test')).toBe(true)
    expect(chooseApplication(config, 'Infor LN')).toBe(true)
    expect(config.application.allowedHosts).toEqual(['ln.test', 'inner.ln.test'])
    expect(readJson(path)).toEqual({
      ...settings({ allowedHosts: ['ln.test', 'inner.ln.test'] }),
      studio: { application: 'Infor LN' },
    })
  })

  it('goes on when the file cannot be written, and says so', () => {
    const config = parseConfig(settings(), '/')
    expect(allowHost(config, 'inner.ln.test')).toBe(false)
    expect(config.application.allowedHosts).toContain('inner.ln.test')
  })

  it('reads a file with an invisible mark, and says where one is broken', () => {
    const path = join(mkdtempSync(join(tmpdir(), 'json-')), 'a.json')
    writeFileSync(path, '\ufeff{"a": 1}')
    expect(readJson(path)).toEqual({ a: 1 })
    writeFileSync(path, '{"a": 1,}')
    expect(() => readJson(path)).toThrow(/not valid JSON\. .*position 8/)
  })
})

describe('procedure text', () => {
  it('drops characters a reviewer cannot see', () => {
    expect(cleanProcedure('Click\u200b New\u{e0041}\r\n\r\n\r\n\r\nThen stop')).toBe('Click New\n\nThen stop')
  })
  it('says so when there is no text', () => {
    expect(() => cleanProcedure('  ')).toThrow('no text')
  })
  it('reads the forms Windows saves text in, and refuses what it would only half understand', async () => {
    const text = '1. Klicken Sie auf Übernehmen'
    const utf16 = Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(text, 'utf16le')])
    expect(await procedureIn('steps.txt', utf16)).toBe(text)
    expect(await procedureIn('steps.txt', Buffer.from(`\ufeff${text}`))).toBe(text)
    await expect(procedureIn('steps.txt', Buffer.from(text, 'latin1'))).rejects.toThrow('cannot be read')
  })
  it.each(['steps.docx', 'steps.pdf'])('explains a damaged %s', async name => {
    await expect(procedureIn(name, Buffer.from('not what it says'))).rejects.toMatchObject({
      message: 'This file cannot be opened.',
      advice: expect.stringContaining('(This is not what its name says.)') as string,
    })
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
    appendFileSync(path, '{"type":"note","te')
    const again = Ledger.open(join(ledger.folder, '..'), ledger.runId)
    again.write({ type: 'note', stepId: null, text: 'x' })
    expect(again.entries().map(({ type }) => type)).toEqual(['step', 'note'])
  })

  it('hides a password that a text names, and leaves the words around it', () => {
    const ledger = Ledger.create(mkdtempSync(join(tmpdir(), 'ledger-')), plan, 'text')
    for (const said of [
      'Password: Ex4mple!',
      "password ex-4m'ple",
      'Passwort lautet "Ex4 ple"',
      'password "Ex4mple',
      `password "Ex4mple'`,
    ])
      expect(ledger.hideSamples(said)).toMatch(/\[hidden\]$/)
    for (const said of ['Enter the password in the field', 'Password required', 'Click "Reset password"'])
      expect(ledger.hideSamples(said)).toBe(said)
  })

  it('leaves nothing over where a sample and a secret overlap', () => {
    expect(redact('password=Ex4mple Office', ['Ex4mple Office'])).toBe('password=[sample]')
    expect(redact('at ?key=abc-Example-123', ['Example'])).toBe('at ?key=[hidden]')
    expect(redact('Example Bikes, Bikes Ltd', ['Bikes Ltd', 'Example Bikes', 'Bikes'])).toBe(
      '[sample], [sample]',
    )
  })

  it('hides samples and secrets in what was said to the AI as well', () => {
    const ledger = Ledger.create(mkdtempSync(join(tmpdir(), 'ledger-')), plan, 'text')
    const usage = { input: 1, output: 1 }
    const call = { name: 'n', provider: 'p', model: 'm', milliseconds: 1, usage }
    ledger.recordAi({ ...call, prompt: 'Enter saved', answer: { steps: [{ sampleData: 'saved' }] } })
    // These are not in the plan yet: the AI is ahead of the run.
    const later = { steps: [{ source: 'Enter Bikes Ltd', sampleData: 'Bikes Ltd', proposedData: null }] }
    ledger.recordAi({ ...call, prompt: 'Enter Bikes Ltd', answer: later })
    ledger.recordAi({ ...call, prompt: 'use Wheels', answer: { kind: 'sample-data', value: 'Wheels' } })
    const log = readFileSync(join(ledger.folder, 'ai-log.jsonl'), 'utf8')
    expect(log).toContain('Enter [sample]')
    expect(log).not.toMatch(/saved|Bikes|Wheels/)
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

  it('does not call a step passed that the run was stopped in the middle of', () => {
    const target = { label: 'New', kind: 'button', section: '', place: 'the page' }
    const trigger = { name: 'trigger' as const, status: 'pass' as const, detail: '' }
    expect(outcomeOf({ ...good, target }, true)).toBe('NEEDS YOU')
    expect(outcomeOf({ ...good, target, checks: [...good.checks, trigger] }, false)).toBe('PASSED')
  })
})
