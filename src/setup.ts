import { existsSync, readdirSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { KEY_VARIABLES } from './ai/index.js'
import { VARIABLE, type AiConfig } from './core/config.js'
import { AuthoringError } from './core/types.js'
import { choose, type Terminal } from './terminal.js'

export interface SetupDeps {
  /** Where the settings file will be. */
  folder: string
  env: NodeJS.ProcessEnv
  models(ai: Pick<AiConfig, 'provider' | 'apiKeyEnv'>, signal: AbortSignal): Promise<string[]>
}

const PROVIDERS: Record<AiConfig['provider'], string> = {
  anthropic: 'Anthropic (Claude)',
  openai: 'OpenAI',
  gemini: 'Google Gemini',
  groq: 'Groq',
  ollama: 'Ollama, on this computer',
}
const STUDIO = './studio-5'

/** Asks until the answer can be used, and says each time what is wrong with it. */
async function askFor<Answer>(
  { ask }: Terminal,
  question: string,
  read: (answer: string) => Answer,
): Promise<Answer> {
  let text = question
  for (;;) {
    const answer = await ask(`${text}\n> `)
    try {
      return read(answer.replace(/^>\s*/, '').trim())
    } catch (error) {
      if (!(error instanceof AuthoringError)) throw error
      text = error.message
    }
  }
}

function readVariable(answer: string, usual: string, env: NodeJS.ProcessEnv): string {
  const name = answer || usual
  if (!VARIABLE.test(name))
    throw new AuthoringError('That is not the name of a variable. Never type or paste a key here.')
  if (!env[name])
    throw new AuthoringError(
      `This terminal has no ${name}. Press Ctrl+C, set it, and run "init" again. Or type the name of another one.`,
    )
  return name
}

function readAddress(answer: string): string {
  const text = /^https?:\/\//i.test(answer) ? answer : `https://${answer}`
  const url = URL.canParse(text) ? new URL(text) : null
  if (!url || !/[.:]|^localhost$/.test(url.host) || url.username)
    throw new AuthoringError('That is not an address. Copy it from the address bar of your browser.')
  return url.href
}

function readStudio(answer: string, folder: string): string {
  const typed = answer.replace(/^(['"])(.*)\1$/, '$2') || STUDIO
  const has = (at: string) => existsSync(join(resolve(folder, at), 'manifest.json'))
  if (has(typed)) return typed
  // A folder dragged into the terminal has a backslash before each space and bracket. On Windows it is what it says.
  const plain = typed.replace(/\\(.)/g, '$1')
  const isThere = (at: string) => existsSync(resolve(folder, at))
  // When neither is there, what was typed is named, so that a wrong letter in it can be seen.
  const path = !isThere(typed) && isThere(plain) ? plain : typed
  if (has(path)) return path
  const inside = existsSync(resolve(folder, path))
    ? readdirSync(resolve(folder, path), { withFileTypes: true }).filter(entry => entry.isDirectory())
    : []
  const [found, ...others] = inside.map(({ name }) => join(path, name)).filter(has)
  if (found && others.length === 0) return found
  throw new AuthoringError(
    `There is no extension in ${resolve(folder, path)}. Unpack the Studio zip, and give the folder with "manifest.json" in it.`,
  )
}

/** Asks for what the tool has to know, checks each answer at once, and returns the settings. */
export async function setUp(terminal: Terminal, { folder, env, models }: SetupDeps): Promise<object> {
  const provider = (await choose(terminal, {
    stepId: null,
    title: 'Which AI should read the documents?',
    detail: 'It gets the document, your rules and the labels of controls. It never gets values or passwords.',
    options: Object.entries(PROVIDERS).map(([id, label]) => ({ id, label })),
  })) as AiConfig['provider']
  const usual = KEY_VARIABLES[provider]
  const apiKeyEnv =
    usual &&
    (await askFor(
      terminal,
      `Which environment variable holds your key? Press Enter for ${usual}.\nType its name only, never the key.`,
      answer => readVariable(answer, usual, env),
    ))
  const offered = await models({ provider, apiKeyEnv }, terminal.signal)
  if (offered.length === 0) throw new AuthoringError(`${PROVIDERS[provider]} offers no models.`)
  const model = await choose(terminal, {
    stepId: null,
    title: 'Which model?',
    detail: 'Your key works. These are the models it can use.',
    options: offered.map(name => ({ id: name, label: name })),
  })
  const startUrl = await askFor(
    terminal,
    'What is the address of the test system? Copy it from your browser.',
    readAddress,
  )
  await askFor(
    terminal,
    `Is ${new URL(startUrl).host} a test system, and not one that people work in? Type yes. If it is not, press Ctrl+C.`,
    answer => {
      if (answer.toLowerCase() !== 'yes')
        throw new AuthoringError('This tool is for test systems only. Type yes, or press Ctrl+C.')
    },
  )
  const extensionPath = await askFor(
    terminal,
    `Where is the unpacked Studio extension? Press Enter for ${STUDIO}, or drag the folder in here.`,
    answer => readStudio(answer, folder),
  )
  return {
    ai: { provider, model, apiKeyEnv },
    studio: { extensionPath },
    application: { startUrl, testSystem: true },
  }
}
