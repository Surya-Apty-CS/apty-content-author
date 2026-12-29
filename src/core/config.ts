import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { z } from 'zod'
import { SPEEDS } from './live.js'
import { isKnownProfile, type ProfileOverrides } from '../profiles/index.js'
import { StyleSchema } from './settings.js'
import { AuthoringError, KINDS } from './types.js'

/** Without encryption, anybody on the way could read the procedure and the key. */
const isSafeUrl = (url: string): boolean => {
  const { protocol, hostname } = new URL(url)
  return protocol === 'https:' || ['localhost', '127.0.0.1', '[::1]'].includes(hostname)
}

/** What the name of an environment variable looks like, and no key does. */
export const VARIABLE = /^[A-Z][A-Z0-9_]*$/

const AiSchema = z.strictObject({
  provider: z.enum(['anthropic', 'openai', 'groq', 'ollama', 'gemini']),
  model: z.string().min(1),
  apiKeyEnv: z
    .string()
    .regex(VARIABLE, 'This is the NAME of an environment variable, never the key itself.')
    .nullable()
    .default(null),
  baseUrl: z
    .url()
    .refine(isSafeUrl, 'This has to start with https://, except for this computer itself.')
    .nullable()
    .default(null),
  /** For one answer to begin. Node itself gives up after 300. */
  timeoutSeconds: z.number().positive().max(300).default(180),
})
export type AiConfig = z.infer<typeof AiSchema>

const texts = z.array(z.string())
const PatternSchema = z.string().refine(text => {
  try {
    return Boolean(new RegExp(text))
  } catch {
    return false
  }
}, 'This is not a valid pattern.')
/** What settings may change about an application. Anything misspelled would go unnoticed otherwise. */
const ProfileSchema = z.strictObject({
  name: z.string().optional(),
  markers: texts.optional(),
  attributePriority: texts.optional(),
  volatileValues: z.array(PatternSchema).optional(),
  steadyValues: z.array(PatternSchema).optional(),
  stateClasses: texts.optional(),
  selectorRules: z
    .array(
      z.strictObject({
        kinds: z.array(z.enum(KINDS)).optional(),
        match: z.string(),
        attribute: z.string(),
        pattern: PatternSchema,
        template: z.string(),
        reason: z.string(),
      }),
    )
    .optional(),
  kindRules: z.array(z.strictObject({ match: z.string(), kind: z.enum(KINDS) })).optional(),
  codes: z
    .array(z.strictObject({ match: z.string(), attribute: z.string(), pattern: PatternSchema }))
    .optional(),
  finalCodes: texts.optional(),
  requiredMarkers: texts.optional(),
  busy: texts.optional(),
  overlays: texts.optional(),
  headings: texts.optional(),
  menu: z
    .strictObject({ item: z.string(), openWhen: z.string().nullable(), closedWhen: z.string().nullable() })
    .nullable()
    .optional(),
  keepsHiddenCopies: z.boolean().optional(),
  recordRows: texts.optional(),
  dataEntry: z.enum(['fill', 'type']).optional(),
}) satisfies z.ZodType<ProfileOverrides[string]>

const ConfigSchema = z.strictObject({
  ai: AiSchema,
  studio: z.strictObject({
    /** Folder of the unpacked Studio 5.x extension. */
    extensionPath: z.string().nullable().default(null),
    /** The application's name exactly as Studio's list shows it. As long as it is empty, a person is asked. */
    application: z.string().default(''),
  }),
  application: z.strictObject({
    startUrl: z.url(),
    /** Hosts the run may stay on, besides the one it starts at. `*.example.com` covers every host below example.com. */
    allowedHosts: z.array(z.string().min(1)).default([]),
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
      /** How long the preview leaves a balloon up before it goes on, as a user who reads it does. */
      readSeconds: z.number().nonnegative().default(1),
      /** How long Studio can take no other pick in a frame within a frame, because it misses its own answer. */
      pickHoldSeconds: z.number().positive().default(10.4),
    })
    .prefault({}),
  profiles: z.record(z.string(), ProfileSchema).default({}),
  runsDir: z.string().default('runs'),
  /** The rules a person writes for every step, one per line. */
  rulesFile: z.string().default('author.rules.txt'),
})

export type Config = Omit<z.infer<typeof ConfigSchema>, 'profiles'> & {
  profiles: ProfileOverrides
  /** Where the settings came from, so that what a person decides during a run can be kept there. */
  file: string | null
}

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
  const { startUrl, allowedHosts } = config.application
  return {
    ...config,
    file: null,
    application: {
      ...config.application,
      allowedHosts: [...new Set([new URL(startUrl).host, ...allowedHosts])],
    },
    profiles: config.profiles as ProfileOverrides,
    runsDir: at(config.runsDir),
    rulesFile: at(config.rulesFile),
    browser: { ...config.browser, profileDir: at(config.browser.profileDir) },
    studio: {
      ...config.studio,
      extensionPath: config.studio.extensionPath && at(config.studio.extensionPath),
    },
  }
}

export function loadConfig(path: string): Config {
  if (!existsSync(path)) {
    throw new AuthoringError(
      `There is no settings file at ${path}.`,
      'Run "npm run author -- init" to make one.',
    )
  }
  const file = resolve(path)
  return { ...parseConfig(readJson(file), dirname(file)), file }
}

/** Writes one change into the settings file and leaves the rest of it as it is. Returns whether it could. */
function keep(
  file: string | null,
  change: (settings: Record<string, Record<string, unknown>>) => void,
): boolean {
  if (!file) return false
  try {
    const settings = readJson(file) as Record<string, Record<string, unknown>>
    change(settings)
    writeFileSync(`${file}.new`, `${JSON.stringify(settings, null, 2)}\n`)
    renameSync(`${file}.new`, file)
    return true
  } catch {
    return false
  }
}

/** A person said that this host belongs to the application. It counts from now on, and in later runs if it can be kept. */
export function allowHost(config: Config, host: string): boolean {
  config.application.allowedHosts.push(host)
  return keep(config.file, ({ application }) => {
    const listed = application?.allowedHosts
    application!.allowedHosts = [...new Set([...(Array.isArray(listed) ? (listed as unknown[]) : []), host])]
  })
}

/** A person chose the application from Studio's own list. */
export function chooseApplication(config: Config, name: string): boolean {
  config.studio.application = name
  return keep(config.file, ({ studio }) => void (studio!.application = name))
}

export function readJson(path: string): unknown {
  let text: string
  try {
    // Some editors put an invisible mark at the start.
    text = readFileSync(path, 'utf8').replace(/^\ufeff/, '')
  } catch {
    throw new AuthoringError(`${path} cannot be read.`)
  }
  try {
    return JSON.parse(text)
  } catch (error) {
    throw new AuthoringError(`${path} is not valid JSON. ${error instanceof Error ? error.message : ''}`)
  }
}
