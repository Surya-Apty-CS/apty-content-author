import { isReadInOneGo, remembering } from './memo.js'
import { rootsOf } from './tree.js'

export const BUTTON_INPUTS = new Set(['button', 'submit', 'reset', 'image'])

const FIELDS = 'input, select, textarea, [contenteditable=""], [contenteditable="true"], [role="textbox"]'
export const isField = (element: Element): boolean => element.matches(FIELDS)

export const VALUES = `${FIELDS}, [role="combobox"], [role="listbox"], [role="spinbutton"], [role="searchbox"]`
/** Shows what was chosen or typed as its own text. That is a value, and never a name. */
export const showsValue = (element: Element): boolean => element.matches(VALUES)

const NOT_TYPED_IN = new Set([...BUTTON_INPUTS, 'checkbox', 'radio', 'file', 'color', 'range'])
/** Whether a key writes a letter into it. The space key presses other inputs. */
export const takesText = (element: Element): boolean =>
  element instanceof HTMLInputElement
    ? !NOT_TYPED_IN.has(element.type)
    : element.matches('textarea, [role="textbox"]') ||
      (element instanceof HTMLElement && element.isContentEditable)

/** What stands in a field, for comparing it in the page. A password is never read. */
export function valueOf(node: Node): string {
  if (node instanceof HTMLInputElement)
    return ['checkbox', 'radio', 'password'].includes(node.type) ? '' : node.value
  return node instanceof HTMLTextAreaElement || node instanceof HTMLSelectElement ? node.value : ''
}

/** What a person sees in a field. The first line of a dropdown, such as "Country", is no value when it stands for none. */
export function shownIn(field: Element): string {
  if (field instanceof HTMLSelectElement) return field.value ? (field.selectedOptions[0]?.label ?? '') : ''
  return field instanceof HTMLInputElement ? valueOf(field) : valueOf(field) || (field.textContent ?? '')
}

/** The browser searches the whole page each time it is asked for the labels of a field. */
const labelsByField = remembering(() => {
  const labels = new Map<Element, HTMLLabelElement[]>()
  for (const root of rootsOf(document)) {
    for (const label of root.querySelectorAll('label')) {
      const field = label.control
      if (field) labels.set(field, [...(labels.get(field) ?? []), label])
    }
  }
  return labels
})
export const labelsOf = (element: Element): HTMLLabelElement[] =>
  isReadInOneGo()
    ? (labelsByField(document.documentElement).get(element) ?? [])
    : [...((element as HTMLInputElement).labels ?? [])]
