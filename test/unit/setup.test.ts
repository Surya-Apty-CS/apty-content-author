import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { parseConfig } from '../../src/core/config.js'
import { setUp, type SetupDeps } from '../../src/setup.js'

/** A person who types `answers` one after the other. */
async function setUpWith(answers: string[], changes: Partial<SetupDeps> = {}) {
  const folder = mkdtempSync(join(tmpdir(), 'setup-'))
  for (const studio of ['my studio/chrome', 'studio (1)']) {
    mkdirSync(join(folder, studio), { recursive: true })
    writeFileSync(join(folder, studio, 'manifest.json'), '{}')
  }
  const asked: string[] = []
  const { signal } = new AbortController()
  const ask = async (text: string) => {
    asked.push(text)
    if (answers.length === 0) throw new Error(`No answer to: ${text}`)
    return answers.shift()!
  }
  const env = { ANTHROPIC_API_KEY: 'secret' }
  const models = async () => ['large', 'small']
  const settings = await setUp({ signal, ask }, { folder, env, models, ...changes })
  return { settings, asked, folder }
}

it('asks for all it needs, and makes settings the tool can work with', async () => {
  const { settings, folder } = await setUpWith([
    '1',
    '',
    '2',
    'test.example.com/portal',
    'yes',
    String.raw`my\ studio`,
  ])
  expect(settings).toEqual({
    ai: { provider: 'anthropic', model: 'small', apiKeyEnv: 'ANTHROPIC_API_KEY' },
    studio: { extensionPath: 'my studio/chrome' },
    application: { startUrl: 'https://test.example.com/portal', testSystem: true },
  })
  expect(parseConfig(settings, folder).application.allowedHosts).toEqual(['test.example.com'])
})

it('says what is wrong with an answer and asks again, and never shows a key', async () => {
  const { asked } = await setUpWith([
    '1',
    'sk-ant-0123',
    'OTHER_KEY',
    'ANTHROPIC_API_KEY',
    '1',
    'my system',
    'https://test.example.com',
    'maybe',
    'yes',
    'nowhere',
    "'my studio/chrome'",
  ])
  const said = asked.join('\n')
  expect(said).toContain('Never type or paste a key here.')
  expect(said).toContain('This terminal has no OTHER_KEY.')
  expect(said).toContain('That is not an address.')
  expect(said).toContain('This tool is for test systems only.')
  expect(said).toContain('There is no extension in')
  expect(said).not.toContain('sk-ant')
  expect(said).not.toContain('secret')
})

it.each([String.raw`studio\ \(1\)`, String.raw`'studio (1)'`, 'studio (1)'])(
  'finds a folder with a bracket in its name, as %s',
  async answer => {
    const { settings } = await setUpWith(['5', '1', 'localhost:8080', 'YES', answer])
    expect(settings).toMatchObject({ studio: { extensionPath: 'studio (1)' } })
  },
)

it('needs no key for an AI on this computer', async () => {
  const { settings } = await setUpWith(['5', '1', 'localhost:8080', 'YES', 'my studio'])
  expect(settings).toMatchObject({ ai: { provider: 'ollama', apiKeyEnv: null } })
})

it('names a folder that is not there as it was typed, also with backslashes', async () => {
  const typed = String.raw`C:\Users\anna\Downloads\studio 5`
  const { asked } = await setUpWith(['5', '1', 'https://test.example.com', 'yes', typed, 'studio (1)'])
  expect(asked.join('\n')).toContain(typed)
})
