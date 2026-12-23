import { z } from 'zod'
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

const StepSchema = z.object({
  id: z.string(),
  order: z.number(),
  stepType: z.string().optional(),
  advanceOn: z.array(z.string()).default([]),
  enableOptional: z.boolean().default(false),
  autoPosition: z.boolean().nullish(),
  toolPosition: z.string().nullish(),
  locales: z.array(z.object({ name: z.string().nullish(), contentHTML: z.string().nullish() })).default([]),
  element: ElementSchema.nullish(),
})

const WorkflowSchema = z.object({
  id: z.string(),
  locales: z.array(z.object({ name: z.string().nullish() })).default([]),
  steps: z.array(StepSchema),
})

export interface StoredStep {
  id: string
  order: number
  name: string
  text: string
  triggers: string[]
  optional: boolean
  /** Null while Apty places the balloon itself. */
  position?: string | null
  selection: StoredSelection | null
}

export interface StoredWorkflow {
  id: string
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

/** Studio's own answer to a save or an open, as the facts this tool checks. */
export function readStoredWorkflow(body: unknown): StoredWorkflow | null {
  const parsed = WorkflowSchema.safeParse(body)
  if (!parsed.success) return null
  const { id, locales, steps } = parsed.data
  return {
    id,
    name: locales[0]?.name ?? '',
    steps: steps
      .toSorted((a, b) => a.order - b.order)
      .map(step => ({
        id: step.id,
        order: step.order,
        name: step.locales[0]?.name ?? '',
        text: plainText(step.locales[0]?.contentHTML ?? ''),
        triggers: step.advanceOn,
        optional: step.enableOptional,
        position: step.autoPosition === false ? (step.toolPosition ?? null) : null,
        selection: step.element ? selectionOf(step.element) : null,
      })),
  }
}
