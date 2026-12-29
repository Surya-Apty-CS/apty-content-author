import type { ElementKind } from '../core/types.js'

export interface KindRule {
  /** CSS an element must match. */
  match: string
  kind: ElementKind
}

export interface RecordedCode {
  /** CSS of elements that carry a code. */
  match: string
  attribute: string
  /** The first capture group is the code. */
  pattern: string
}

export interface SelectorRule {
  kinds?: ElementKind[]
  match: string
  attribute: string
  pattern: string
  /** `$1`, `$2` … are the pattern's groups, already escaped for CSS. */
  template: string
  reason: string
}

/**
 * What is known about one application, as data. Profiles are imported both by Node and by the code that
 * runs in the page, so they hold strings and plain patterns only.
 */
export interface AppProfile {
  id: string
  name: string
  /** Any of these present in a frame means the frame belongs to this application. */
  markers: string[]
  attributePriority: string[]
  /** Values that change between visits, on top of the general ones. */
  volatileValues: string[]
  /** Values known to stay the same although they look generated. They win over every other rule. */
  steadyValues: string[]
  /** Classes that show a passing state, on top of the general ones. */
  stateClasses: string[]
  selectorRules: SelectorRule[]
  kindRules: KindRule[]
  codes: RecordedCode[]
  /** Codes of buttons that commit something, whatever language the screen is in. */
  finalCodes: string[]
  /**
   * Whole labels of buttons and pop-up entries that start or carry on something here, and are harmless elsewhere.
   * A person is asked. Settings cannot change them.
   */
  doubtfulLabels: string[]
  /** CSS inside or beside a field that marks it as required. */
  requiredMarkers: string[]
  busy: string[]
  overlays: string[]
  headings: string[]
  screenToken: 'infor-ln' | 'infor-m3' | null
  /** The menu item and what tells its folders apart, for matching a full path. */
  menu: { item: string; openWhen: string | null; closedWhen: string | null } | null
  /** Inactive screens stay in the page, so hidden copies of a field are normal. */
  keepsHiddenCopies: boolean
  /** Lists hold records: their text never leaves the computer. */
  recordRows: string[]
  dataEntry: 'fill' | 'type'
}
