import type { PlanStep } from '../../src/core/plan.js'
import type { ElementInfo } from '../../src/core/types.js'

export const info = (changes: Partial<ElementInfo> = {}): ElementInfo => ({
  id: 1,
  tag: 'button',
  type: '',
  role: '',
  kind: 'button',
  label: 'New',
  labelSource: 'text',
  section: '',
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
  rect: { x: 0, y: 0, width: 10, height: 10 },
  ...changes,
})

export const planStep = (changes: Partial<PlanStep> = {}): PlanStep => ({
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
  ...changes,
})
