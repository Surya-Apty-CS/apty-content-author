import { DraftStepSchema, type DraftStep, type PlanStep } from '../../src/core/plan.js'
import { STUDIO_DEFAULTS, type Settings } from '../../src/core/settings.js'
import type { ElementInfo } from '../../src/core/types.js'

export const info = (changes: Partial<ElementInfo> = {}): ElementInfo => ({
  id: 1,
  tag: 'button',
  type: '',
  role: '',
  kind: 'button',
  label: 'New',
  labelSource: 'text',
  beside: '',
  besideIsWithheld: false,
  section: '',
  sectionForAi: '',
  menuPath: [],
  code: null,
  rendered: true,
  inViewport: true,
  enabled: true,
  readOnly: false,
  required: false,
  expanded: null,
  selected: null,
  hasValue: false,
  shadowDepth: 0,
  behindClosedShadow: false,
  isRecordData: false,
  consequence: 'none',
  inNavigation: false,
  fingerprint: 'a',
  rect: { x: 0, y: 0, width: 10, height: 10 },
  ...changes,
})

type Changes = Omit<Partial<PlanStep>, 'settings'> & { settings?: Partial<Settings> }

export const planStep = ({ settings, ...changes }: Changes = {}): PlanStep => ({
  id: 's1',
  source: 'Click New',
  action: 'click',
  label: 'New',
  kind: null,
  section: null,
  menuPath: [],
  sampleData: null,
  name: 'Start a new record',
  text: 'Click New.',
  optional: false,
  final: false,
  origin: 'procedure',
  reason: null,
  proposedData: null,
  branch: null,
  own: [],
  ...changes,
  settings: { ...STUDIO_DEFAULTS, ...settings },
})

/** A step as an AI drafts it. */
export const draftStep = (changes: Partial<DraftStep> = {}): DraftStep =>
  DraftStepSchema.parse(planStep(changes))
