import { z } from 'zod'
import { normalise } from './text.js'

/** How a step looks and behaves in Studio, beyond its words. The defaults are what Studio gives a new step. */
export const HIGHLIGHTS = ['none', 'highlight', 'blink', 'focus'] as const
export type Highlight = (typeof HIGHLIGHTS)[number]

export const COLOURS = 5

export const SIDES = [
  'TOP_LEFT',
  'TOP',
  'TOP_RIGHT',
  'BOTTOM_LEFT',
  'BOTTOM',
  'BOTTOM_RIGHT',
  'LEFT_TOP',
  'LEFT',
  'LEFT_BOTTOM',
  'RIGHT_TOP',
  'RIGHT',
  'RIGHT_BOTTOM',
] as const
export type BalloonSide = (typeof SIDES)[number]
/** The ones tried for a balloon that cannot be seen, the likeliest first. */
export const MAIN_SIDES = ['BOTTOM', 'TOP', 'RIGHT', 'LEFT'] as const satisfies readonly BalloonSide[]

/** When the next step appears. `auto` goes by the kind of control, and by what it did when it was used. */
export const ADVANCES = ['auto', 'next', 'click', 'change'] as const
export type Advance = (typeof ADVANCES)[number]
/** The words people have for it, the ones that decide first. */
const ADVANCE_WORDS: ReadonlyArray<[RegExp, Advance]> = [
  [/auto/, 'auto'],
  [/next|button of the balloon/, 'next'],
  [/chang/, 'change'],
  [/click|press/, 'click'],
]

/** Where a message without a control stands on the screen. */
export const PLACES = [
  'top-left',
  'top-center',
  'top-right',
  'middle-left',
  'center',
  'middle-right',
  'bottom-left',
  'bottom-center',
  'bottom-right',
] as const
export type Place = (typeof PLACES)[number]

/** What a button in a balloon may open. A script is left out on purpose: this tool never runs or adds code. */
export const LAUNCHES = ['workflow', 'video', 'link', 'image', 'document', 'layout'] as const
export type Launch = (typeof LAUNCHES)[number]

/** Studio shows no more than this many as buttons. Any others have to be links. */
export const MAX_BUTTONS = 3

export const ButtonSchema = z.object({
  label: z.string().trim().min(1).max(60),
  as: z.enum(['button', 'link']).default('button'),
  opens: z.enum(LAUNCHES),
  /** The name of content that is in Studio already. */
  target: z.string().trim().min(1),
  /** For a workflow: the name of the step it starts at. */
  step: z.string().trim().min(1).nullable().default(null),
})
export type BalloonButton = z.infer<typeof ButtonSchema>

const LookSchema = z.object({
  advance: z.enum(ADVANCES).default('auto'),
  highlight: z.enum(HIGHLIGHTS).default('none'),
  colour: z.number().int().min(1).max(COLOURS).default(1),
  /** Null leaves it to Apty, which is right nearly always. */
  side: z.enum(SIDES).nullable().default(null),
  distance: z.number().int().min(-2048).max(2048).default(0),
  /** Brings the element into view. */
  scroll: z.boolean().default(true),
  /** Shows the balloon also while the element is outside the visible part of the page. */
  offScreen: z.boolean().default(false),
  /** Seconds Apty looks for the control of an optional step before it goes on with the next one. */
  wait: z.number().int().min(1).max(3600).nullable().default(null),
})

/** What the settings file can set for all steps at once: a house style. */
export const StyleSchema = z.strictObject(LookSchema.omit({ distance: true }).shape)
export type Style = z.infer<typeof StyleSchema>

export const SettingsSchema = LookSchema.extend({
  /** The name of a rule in Studio's library. While it holds, the workflow can start at this step. */
  entryRule: z.string().trim().min(1).nullable().default(null),
  /** The name of a rule in Studio's library that starts the workflow by itself. */
  startRule: z.string().trim().min(1).nullable().default(null),
  buttons: z.array(ButtonSchema).default([]),
  /** For a message without a control. */
  place: z.enum(PLACES).default('center'),
})
export type Settings = z.infer<typeof SettingsSchema>

export const STUDIO_DEFAULTS: Settings = SettingsSchema.parse({})

/** Fills in the house style where a plan says nothing about a step. */
export function withStyle<
  P extends { steps: ReadonlyArray<{ settings?: Partial<Settings> | undefined; own?: string[] }> },
>(plan: P, style: Partial<Settings>): P {
  return {
    ...plan,
    steps: plan.steps.map(step => ({
      ...step,
      settings: { ...STUDIO_DEFAULTS, ...style, ...step.settings },
      own: step.own ?? Object.keys(step.settings ?? {}),
    })),
  }
}

/** The names under which a person or the AI can say a setting. */
export const SETTING_NAMES = [
  'advance',
  'highlight',
  'colour',
  'side',
  'distance',
  'scroll',
  'off-screen',
  'optional',
  'wait',
  'entry-rule',
  'start-rule',
  'button',
  'link',
  'place',
] as const
export type SettingName = (typeof SETTING_NAMES)[number]

/** What of a step a setting can change. */
export interface Adjustable {
  optional: boolean
  settings: Settings
}

/** `touched` names what was set, also when it was like that before. */
export type Applied =
  ({ ok: true; names: string[]; touched: string[] } & Adjustable) | { ok: false; reason: string }

/** A message has no control, so nothing about one can be set. A branch has no balloon at all. */
export const settingFits = (action: string, name: SettingName): boolean =>
  action === 'message'
    ? ['start-rule', 'button', 'link', 'place'].includes(name)
    : action !== 'branch' && name !== 'place'

const YES = ['yes', 'on', 'true']
const NO = ['no', 'off', 'false', 'none']
const isNone = (value: string): boolean => ['none', 'no', 'off', 'remove', ''].includes(normalise(value))

const oneOf = <T extends string>(all: readonly T[], value: string): T | undefined =>
  all.find(item => normalise(item.replace(/[-_]/g, ' ')) === normalise(value.replace(/[-_]/g, ' ')))

/**
 * Turns one setting, written as words, into settings. `names` are the names of rules and content it relies
 * on: whoever calls has to see to it that they were said by a person, because an AI makes such names up.
 */
export function applySetting(step: Adjustable, name: SettingName, given: string): Applied {
  const { settings } = step
  const value = given.trim()
  const done = (changes: Partial<Settings>, names: string[] = [], optional = step.optional): Applied => {
    const parsed = SettingsSchema.safeParse({ ...settings, ...changes })
    return parsed.success
      ? {
          ok: true,
          optional,
          settings: parsed.data,
          names,
          touched: [...Object.keys(changes), ...(['optional', 'wait'].includes(name) ? ['optional'] : [])],
        }
      : { ok: false, reason: `"${value}" does not fit: ${parsed.error.issues[0]?.message ?? ''}` }
  }
  const no = (reason: string): Applied => ({ ok: false, reason })
  const flag = (): boolean | null =>
    YES.includes(normalise(value)) ? true : NO.includes(normalise(value)) ? false : null

  switch (name) {
    case 'advance': {
      const [, advance] = ADVANCE_WORDS.find(([words]) => words.test(value.toLowerCase())) ?? []
      return advance
        ? done({ advance })
        : no('A step goes on by the "Next" button, by a click on its control, or when its value changes.')
    }
    case 'highlight': {
      const highlight = isNone(value) ? 'none' : oneOf(HIGHLIGHTS, value)
      return highlight ? done({ highlight }) : no('The highlight is none, highlight, blink or focus.')
    }
    case 'colour': {
      const colour = Number(value)
      return colour >= 1 && colour <= COLOURS
        ? done({ colour, ...(settings.highlight === 'none' ? { highlight: 'highlight' as const } : {}) })
        : no(`The colour is a number from 1 to ${COLOURS}, in the order Studio shows them.`)
    }
    case 'side': {
      if (['auto', 'automatic'].includes(normalise(value)) || isNone(value)) return done({ side: null })
      const side = oneOf(SIDES, value)
      return side ? done({ side }) : no('The side is automatic, top, bottom, left or right.')
    }
    case 'distance':
      return /^-?\d+$/.test(value)
        ? done({ distance: Number(value) })
        : no('The distance is a number of pixels.')
    case 'scroll': {
      const scroll = flag()
      return scroll === null ? no('Scrolling to the element is on or off.') : done({ scroll })
    }
    case 'off-screen': {
      const offScreen = flag()
      return offScreen === null
        ? no('Showing the balloon while the element is off the screen is on or off.')
        : done({ offScreen })
    }
    case 'optional': {
      const optional = flag()
      if (optional === null) return no('A step is optional or not.')
      return done(optional ? {} : { wait: null }, [], optional)
    }
    case 'wait':
      if (isNone(value)) return done({ wait: null })
      // Only an optional step gives way to the next one.
      return /^\d+$/.test(value)
        ? done({ wait: Number(value) }, [], true)
        : no('The waiting time is a number of seconds.')
    case 'entry-rule':
      return isNone(value) ? done({ entryRule: null }) : done({ entryRule: value }, [value])
    case 'start-rule':
      return isNone(value) ? done({ startRule: null }) : done({ startRule: value }, [value])
    case 'place': {
      const place = oneOf(PLACES, value)
      return place ? done({ place }) : no(`The place is one of: ${PLACES.join(', ')}.`)
    }
    case 'button':
    case 'link': {
      if (isNone(value)) return done({ buttons: [] })
      const [label = '', what = '', target = '', step] = value.split('>').map(part => part.trim())
      const others = settings.buttons.filter(button => normalise(button.label) !== normalise(label))
      if (isNone(what) && what !== '') return done({ buttons: others })
      const opens = oneOf(LAUNCHES, what)
      if (!label || !opens || !target)
        return no(
          `Say what the ${name} is called, what it opens (${LAUNCHES.join(', ')}) and its name in Studio.`,
        )
      const button = { label, as: name, opens, target, step: step || null }
      return done({ buttons: [...others, button] }, [target, ...(step ? [step] : [])])
    }
  }
}

/** What does not add up in a step's settings. */
export function settingProblems(settings: Settings, isOptional: boolean): Array<[string, boolean]> {
  const { buttons, wait } = settings
  const problems: Array<[string, boolean]> = []
  if (wait !== null && !isOptional)
    problems.push(['The waiting time only counts for an optional step, and this one is not optional.', false])
  if (buttons.filter(({ as }) => as === 'button').length > MAX_BUTTONS)
    problems.push([`Studio shows at most ${MAX_BUTTONS} buttons in a balloon. Make the others links.`, true])
  const labels = buttons.map(({ label }) => normalise(label))
  if (new Set(labels).size < labels.length) problems.push(['Two of its buttons have the same label.', true])
  for (const { label, opens, step } of buttons)
    if (opens === 'workflow' && !step)
      problems.push([`"${label}" opens a workflow, so it needs the step it starts at.`, true])
  return problems
}

const HIGHLIGHT_WORDS: Record<Highlight, string> = {
  none: 'no highlight',
  highlight: 'highlighted',
  blink: 'blinking',
  focus: 'in focus',
}

const ADVANCE_NAMES: Record<Advance, string> = {
  auto: '',
  next: 'goes on with "Next"',
  click: 'goes on with the click',
  change: 'goes on when the value changes',
}

/** What differs from Studio's defaults, in a few words. */
export function describeSettings(settings: Settings): string {
  const { highlight, colour, side, distance, scroll, offScreen, wait, entryRule, startRule, buttons } =
    settings
  const parts = [
    ADVANCE_NAMES[settings.advance],
    highlight !== 'none' &&
      `${HIGHLIGHT_WORDS[highlight]}${highlight === 'focus' ? '' : ` in colour ${colour}`}`,
    side && `balloon ${side.toLowerCase().replace('_', ' ')}`,
    distance !== 0 && `${distance} px away`,
    !scroll && 'no scrolling',
    offScreen && 'shown off the screen, too',
    wait !== null && `waits ${wait} s for it`,
    entryRule && `can start here by "${entryRule}"`,
    startRule && `starts by itself by "${startRule}"`,
    ...buttons.map(({ label, as }) => `${as} "${label}"`),
  ]
  return parts.filter(Boolean).join(', ')
}
