/** What a step has the user do. */
export const ACTIONS = [
  'click',
  'type',
  'select',
  'check',
  'uncheck',
  'date',
  'lookup',
  'press-enter',
  'hover',
  'right-click',
  /** A balloon that belongs to no control. */
  'message',
] as const
/** `branch` is a fork, decided by a rule. */
export type ActionKind = (typeof ACTIONS)[number] | 'branch'

export const KINDS = [
  'button',
  'link',
  'menu-item',
  'tab',
  'text',
  'lookup',
  'date',
  'select',
  'combobox',
  'checkbox',
  'radio',
  'option',
  'row',
  'cell',
  'filter',
  'other',
] as const
export type ElementKind = (typeof KINDS)[number]

/** What Apty waits for before it shows the next step. */
export const TRIGGERS = [
  'CLICK_NEXT',
  'CLICK_ELEMENT',
  'CHANGE_ELEMENT',
  'MOUSEOVER_ELEMENT',
  'MOUSE_RIGHT_CLICK',
] as const
export type Trigger = (typeof TRIGGERS)[number]

export const STEP_STATES = [
  'planned',
  'target-found',
  'captured',
  'configured',
  'verified',
  'saved',
  'previewed',
  'blocked',
] as const
export type StepState = (typeof STEP_STATES)[number]

export type Outcome = 'PASSED' | 'REPAIRED' | 'NEEDS YOU'

export const CHECK_NAMES = [
  'meaning',
  'identity',
  'only-one',
  'right-place',
  'lasting',
  'trigger',
  'saved',
  'preview',
  'balloon',
  'next-screen',
  'look',
] as const
export type CheckName = (typeof CHECK_NAMES)[number]
export type CheckStatus = 'pass' | 'caution' | 'fail' | 'not-tested'

export interface CheckResult {
  name: CheckName
  status: CheckStatus
  detail: string
}

/** `unclear` is for a person to decide. */
export type Consequence = 'none' | 'unclear' | 'final'

/** Where the label of a dropdown comes from that shows nothing but what was chosen. */
export const CHOSEN_VALUE = 'chosen value'
/** Where a label comes from that names a field, or the record of its row: nothing in the table says which. */
export const MAYBE_RECORD = 'nearby text in a table'
/** The words of a control that can belong to a record. They name it like any others, but only on this computer. */
export const IN_A_RECORD = 'words in a record'
/** Labels from here must not leave the computer. */
export const WITHHELD: ReadonlySet<string> = new Set([CHOSEN_VALUE, MAYBE_RECORD, IN_A_RECORD])

/** Lets a key into a field. Its label and row can change with every key, so only the place counts. */
export const TYPING = 'typing'

/** One element of one frame, as the page agent reports it. Never carries a field's value. */
export interface ElementInfo {
  id: number
  tag: string
  type: string
  role: string
  kind: ElementKind
  label: string
  /** Where the label came from, so a guess (a nearby text) can be told from a real label. */
  labelSource: string
  /** For a button that belongs to a field, such as the magnifying glass beside it: the label of that field. */
  beside: string
  /** That label can be the record of the row, and must not leave the computer. */
  besideIsWithheld: boolean
  section: string
  /** The section as the AI is told: without the title of the page, which often is the name of a record. */
  sectionForAi: string
  menuPath: string[]
  code: string | null
  rendered: boolean
  inViewport: boolean
  enabled: boolean
  readOnly: boolean
  required: boolean
  expanded: boolean | null
  selected: boolean | null
  hasValue: boolean
  shadowDepth: number
  /** An ancestor shadow root is closed, which Apty's own lookup cannot enter. */
  behindClosedShadow: boolean
  /** The label is record data (a list row or cell) and must not leave the computer. */
  isRecordData: boolean
  /** What pressing it would do. Judged by its real label, also when that label is withheld. */
  consequence: Consequence
  /** Part of a navigation tree or bar, where an entry names a screen. */
  inNavigation: boolean
  /** Tells whether this is still the control a person allowed, without giving away its text. Empty in lists. */
  fingerprint: string
  rect: { x: number; y: number; width: number; height: number }
}

export interface FrameSummary {
  profileId: string
  /** Whether the frame carries a mark of that application. Without one, the profile comes from the settings. */
  isRecognised: boolean
  screenToken: string | null
  heading: string
  title: string
  busy: boolean
  overlayOpen: boolean
  passwordField: boolean
  shadowRoots: number
  closedShadowRoots: number
  elementsSeen: number
  truncated: boolean
  canvasOnly: boolean
  /** How many different controls there are, up to a limit. The part of the page with most is the main one. */
  distinctControls: number
}

export interface SelectorProposal {
  selector: string
  reason: string
  /** Position in the layout is part of the selector, so it can move. */
  positional: boolean
}

export interface SelectorProblem {
  part: string
  problem: string
}

/** The same fields Studio stores for a step's element. */
export interface StoredSelection {
  method: 'ELEMENT_PICKER' | 'CSS' | 'XPATH' | 'JQUERY_SELECTION' | 'CUSTOM_SCRIPT' | (string & {})
  selector: string
  framePath: string[]
  shadowHosts: string[]
  screenToken: string | null
}

export interface LookupResult {
  /** Why nothing can be looked up here, or null. */
  problem: string | null
  matches: number
  rendered: number
  /** The element Apty would attach to. */
  chosenId: number | null
  chosenRendered: boolean
  /** A shadow host was missing, so the search fell back to the whole page. */
  shadowHostMissing: boolean
  onCapturedScreen: boolean
}

export interface WatchedEvents {
  mousedown: number
  click: number
  change: number
  input: number
  mouseover: number
  contextmenu: number
  enterOrSpace: number
}

export class AuthoringError extends Error {
  constructor(
    message: string,
    /** What a person can do about it. */
    readonly advice?: string,
  ) {
    super(message)
    this.name = 'AuthoringError'
  }
}

/** The application is fine, but a field does not take the value it was given. */
export class ValueRefused extends AuthoringError {}

/** Doing it again would only change more of somebody else's work, so the run ends here. */
export class OtherWorkflow extends AuthoringError {
  constructor(readonly workflowId: string | null) {
    super(
      'Another workflow is open in Studio than the one this run made.',
      'Nothing in it was saved. Leave it in Studio without saving, then resume the run.',
    )
  }
}

export class StoppedError extends Error {
  constructor() {
    super('The run was stopped.')
    this.name = 'StoppedError'
  }
}
