import { existsSync, readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { z } from 'zod'
import { SPEEDS } from './live.js'
import { isKnownProfile, type ProfileOverrides } from '../profiles/index.js'
import { StyleSchema } from './settings.js'
import { AuthoringError } from './types.js'

const AiSchema = z.strictObject({
  provider: z.enum(['anthropic', 'openai', 'groq', 'ollama', 'gemini']),
  model: z.string().min(1),
  apiKeyEnv: z
    .string()
    .regex(/^[A-Z][A-Z0-9_]*$/, 'This is the NAME of an environment variable, never the key itself.')
    .nullable()
    .default(null),
  baseUrl: z.url().nullable().default(null),
  timeoutSeconds: z.number().positive().default(180),
})
export type AiConfig = z.infer<typeof AiSchema>

const ConfigSchema = z.strictObject({
  ai: AiSchema,
  studio: z.strictObject({
    /** Folder of the unpacked Studio 5.x extension. */
    extensionPath: z.string().nullable().default(null),
    /** The application's name exactly as Studio's list shows it. */
    application: z.string().min(1),
  }),
  application: z.strictObject({
    startUrl: z.url(),
    /** Hosts the run may stay on. `*.example.com` covers every host below example.com. */
    allowedHosts: z.array(z.string().min(1)).min(1),
    profile: z
      .string()
      .refine(isKnownProfile, 'There is no application profile with this name.')
      .nullable()
      .default(null),
    /** Typed by hand on purpose: this tool is for test systems only. */
    testSystem: z.literal(true, 'Set this to true to confirm that the address is a test system.'),
    /** `once` lets a person allow one press of one Save button per run. Nothing else that is final is pressed. */
    allowSave: z.enum(['never', 'once']).default('never'),
  }),
  live: z
    .strictObject({
      speed: z.enum(SPEEDS).default('normal'),
      /** `panel` draws the pointer on the panel's picture only and leaves the application's page alone. */
      pointer: z.enum(['page', 'panel']).default('page'),
      /** A live picture of the application in the panel. It stays on this computer and is not saved. */
      picture: z.boolean().default(true),
    })
    .prefault({}),
  /** The house style: how every step looks and behaves unless its plan says otherwise. */
  steps: StyleSchema.prefault({}),
  browser: z
    .strictObject({ profileDir: z.string().default('.browser'), headless: z.boolean().default(false) })
    .default({ profileDir: '.browser', headless: false }),
  timing: z
    .strictObject({
      settleSeconds: z.number().positive().default(30),
      quietMilliseconds: z.number().min(100).default(400),
      findSeconds: z.number().positive().default(15),
      studioSeconds: z.number().positive().default(60),
      saveSeconds: z.number().positive().default(90),
      previewSeconds: z.number().positive().default(25),
    })
    .prefault({}),
  profiles: z.record(z.string(), z.record(z.string(), z.unknown())).default({}),
  runsDir: z.string().default('runs'),
})

export type Config = Omit<z.infer<typeof ConfigSchema>, 'profiles'> & { profiles: ProfileOverrides }

export function parseConfig(value: unknown, folder: string): Config {
  const parsed = ConfigSchema.safeParse(value)
  if (!parsed.success) {
    const problems = parsed.error.issues.map(issue => `  ${issue.path.join('.') || 'file'}: ${issue.message}`)
    throw new AuthoringError(`The settings file has problems:\n${problems.join('\n')}`)
  }
  const config = parsed.data
  for (const id of Object.keys(config.profiles)) {
    if (!isKnownProfile(id))
      throw new AuthoringError(`The settings change a profile that does not exist: ${id}`)
  }
  const at = (path: string) => resolve(folder, path)
  return {
    ...config,
    profiles: config.profiles as ProfileOverrides,
    runsDir: at(config.runsDir),
    browser: { ...config.browser, profileDir: at(config.browser.profileDir) },
    studio: {
      ...config.studio,
      extensionPath: config.studio.extensionPath && at(config.studio.extensionPath),
    },
  }
}

export function loadConfig(path: string): Config {
  if (!existsSync(path)) {
    throw new AuthoringError(`There is no settings file at ${path}.`, 'Run "apty-author init" to make one.')
  }
  let value: unknown
  try {
    value = JSON.parse(readFileSync(path, 'utf8'))
  } catch {
    throw new AuthoringError(`${path} is not valid JSON.`)
  }
  return parseConfig(value, dirname(resolve(path)))
}
