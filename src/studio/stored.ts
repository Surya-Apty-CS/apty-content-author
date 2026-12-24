import { z } from 'zod'
import { SIDES, type BalloonSide, type Highlight, type Launch } from '../core/settings.js'
import { squash } from '../core/text.js'
import type { StoredSelection } from '../core/types.js'

const ElementSchema = z.object({
  identificationType: z.string(),
  pickedSelector: z.string().nullish(),
  cssSelector: z.string().nullish(),
  xPath: z.string().nullish(),
  jquerySelector: z.string().nullish(),
  customScript: z.string().nullish(),
  iframesPath: z.array(z.string()).nullish(),
  shadowRootSelectors: z.array(z.string()).nullish(),
  screenToken: z.string().nullish(),
})

const LocalesSchema = z
  .array(
    z.object({ name: z.string().nullish(), label: z.string().nullish(), contentHTML: z.string().nullish() }),
  )
  .default([])

const ActionSchema = z.object({
  launcherType: z.string().nullish(),
  displayAs: z.string().nullish(),
  order: z.number().nullish(),
  target: z.object({ toolId: z.string().nullish(), stepId: z.string().nullish() }).nullish(),
  locales: LocalesSchema,
})

/** What only settings rely on may be missing or new: then those settings fail their check, and nothing else does. */
const StepSchema = z.object({
  id: z.string(),
  sourceId: z.string().nullish(),
  order: z.number(),
  stepType: z.string().optional(),
  advanceOn: z.array(z.string()).nullish(),
  enableOptional: z.boolean().default(false),
  optionalTimeOut: z.number().nullish().catch(null),
  autoPosition: z.boolean().nullish(),
  toolPosition: z.string().nullish(),
  distance: z.number().nullish().catch(null),
  highlightType: z.string().nullish().catch(null),
  highlightColor: z.string().nullish().catch(null),
  scrollToElement: z.boolean().nullish().catch(null),
  showWhenOutsideViewPort: z.boolean().nullish().catch(null),
  enableEntryPoint: z.boolean().nullish().catch(null),
  entryPointRuleId: z.string().nullish().catch(null),
  autoTriggerRuleId: z.string().nullish().catch(null),
  popupPosition: z.object({ x: z.number(), y: z.number() }).nullish().catch(null),
  ctas: z.array(ActionSchema).nullish().catch(null),
  splitStep: z
    .object({
      ruleId: z.string().nullish(),
      flowId: z.string().nullish(),
      stepId: z.string().nullish(),
      endWorkflow: z.boolean().nullish(),
    })
    .nullish()
    .catch(null),
  locales: LocalesSchema,
  element: ElementSchema.nullish(),
})

const WorkflowSchema = z.object({
  id: z.string(),
  sourceId: z.string().nullish(),
  locales: LocalesSchema,
  steps: z.array(StepSchema),
})

export interface StoredButton {
  label: string
  as: 'button' | 'link'
  opens: Launch | null
  hasTarget: boolean
}

/** What the server keeps of a step's settings. Rules and content are IDs there, so only their being set shows. */
export interface StoredLook {
  highlight: Highlight | null
  colour: number | null
  /** Null while Apty places the balloon itself. */
  side: BalloonSide | null
  distance: number
  scroll: boolean
  offScreen: boolean
  wait: number | null
  hasEntryRule: boolean
  hasStartRule: boolean
  buttons: StoredButton[]
  /** Where a message stands, in hundredths of the screen. */
  at: { x: number; y: number }
}

export interface StoredBranch {
  hasRule: boolean
  to: 'step' | 'end' | 'workflow' | null
  /** The number of the step it leads to, when that is in this workflow. */
  order: number | null
}

export interface StoredStep {
  id: string
  kind: 'control' | 'message' | 'branch'
  order: number
  name: string
  text: string
  triggers: string[]
  optional: boolean
  look: StoredLook
  branch: StoredBranch | null
  selection: StoredSelection | null
}

export interface StoredWorkflow {
  id: string
  /** Stays the same when Studio starts a new version. Null where the server does not say. */
  sourceId: string | null
  name: string
  steps: StoredStep[]
}

const plainText = (html: string): string =>
  squash(
    html
      .replace(/<[^>]+>/g, ' ')
      .replace(/&nbsp;/g, ' ')
      .replace(/&lt;/g, '<')
      .replace(/&gt;/g, '>')
      .replace(/&quot;/g, '"')
      .replace(/&#39;/g, "'")
      .replace(/&amp;/g, '&'),
  )

function selectionOf(element: z.infer<typeof ElementSchema>): StoredSelection {
  const fields: Record<string, string | null | undefined> = {
    ELEMENT_PICKER: element.pickedSelector,
    CSS: element.cssSelector,
    XPATH: element.xPath,
    JQUERY_SELECTION: element.jquerySelector,
    CUSTOM_SCRIPT: element.customScript,
  }
  return {
    method: element.identificationType,
    selector: fields[element.identificationType] ?? '',
    framePath: element.iframesPath ?? [],
    shadowHosts: element.shadowRootSelectors ?? [],
    screenToken: element.screenToken ?? null,
  }
}

const HIGHLIGHT_TYPES: Record<string, Highlight> = {
  NONE: 'none',
  HIGHLIGHT_ELEMENT: 'highlight',
  BLINK_ELEMENT: 'blink',
  FOCUS_ELEMENT: 'focus',
}
const LAUNCH_TYPES: Record<string, Launch> = {
  WORKFLOW_STEP: 'workflow',
  VIDEO: 'video',
  URL: 'link',
  IMAGE: 'image',
  DOCUMENT: 'document',
  POPUP: 'layout',
}

type RawStep = z.infer<typeof StepSchema>

function lookOf(step: RawStep): StoredLook {
  const side = SIDES.find(name => name === step.toolPosition) ?? null
  const colour = /^COLOR_(\d)$/.exec(step.highlightColor ?? '')?.[1]
  return {
    highlight: HIGHLIGHT_TYPES[step.highlightType ?? 'NONE'] ?? null,
    colour: colour ? Number(colour) : null,
    side: step.autoPosition === false ? side : null,
    distance: step.distance ?? 0,
    scroll: step.scrollToElement ?? true,
    offScreen: step.showWhenOutsideViewPort ?? false,
    wait: step.optionalTimeOut ?? null,
    hasEntryRule: Boolean(step.enableEntryPoint && step.entryPointRuleId),
    hasStartRule: Boolean(step.autoTriggerRuleId),
    buttons: (step.ctas ?? [])
      .toSorted((a, b) => (a.order ?? 0) - (b.order ?? 0))
      .map(({ locales, displayAs, launcherType, target }) => ({
        label: locales[0]?.label ?? '',
        as: displayAs === 'BUTTON' ? 'button' : 'link',
        opens: LAUNCH_TYPES[launcherType ?? ''] ?? null,
        hasTarget: Boolean(target?.toolId),
      })),
    at: step.popupPosition ?? { x: 50, y: 50 },
  }
}

function branchOf(split: RawStep['splitStep'], steps: readonly RawStep[]): StoredBranch {
  if (!split) return { hasRule: false, to: null, order: null }
  const target = steps.find(({ id, sourceId }) => split.stepId === (sourceId ?? id) || split.stepId === id)
  return {
    hasRule: Boolean(split.ruleId),
    to: split.endWorkflow ? 'end' : target ? 'step' : split.stepId && split.flowId ? 'workflow' : null,
    order: target?.order ?? null,
  }
}

const kindOf = (step: RawStep): StoredStep['kind'] =>
  step.stepType === 'SPLIT' ? 'branch' : step.stepType === 'FLOATING' ? 'message' : 'control'

/** Studio's own answer to a save or an open, as the facts this tool checks. */
export function readStoredWorkflow(body: unknown): StoredWorkflow | null {
  const parsed = WorkflowSchema.safeParse(body)
  if (!parsed.success) return null
  const { id, sourceId, locales, steps } = parsed.data
  return {
    id,
    sourceId: sourceId ?? null,
    name: locales[0]?.name ?? '',
    steps: steps
      .toSorted((a, b) => a.order - b.order)
      .map(step => ({
        id: step.id,
        kind: kindOf(step),
        order: step.order,
        name: step.locales[0]?.name ?? '',
        text: plainText(step.locales[0]?.contentHTML ?? ''),
        triggers: step.advanceOn ?? [],
        optional: step.enableOptional,
        look: lookOf(step),
        branch: step.stepType === 'SPLIT' ? branchOf(step.splitStep, steps) : null,
        selection: step.element ? selectionOf(step.element) : null,
      })),
  }
}
