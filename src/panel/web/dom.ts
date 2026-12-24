/** Small building blocks for the page. Text always goes in as text, never as HTML. */
import { icon, type IconName } from './icons.js'

export type Child = Node | string | null | undefined | false
export type Children = Child | readonly Children[]
type Attributes = Partial<Record<`aria-${string}` | `data-${string}` | 'for', string>>
type Props<K extends keyof HTMLElementTagNameMap> = Partial<
  Omit<HTMLElementTagNameMap[K], 'style' | 'children'>
> &
  Attributes

const flat = (children: readonly Children[]): Array<Node | string> =>
  children.flatMap(child =>
    Array.isArray(child)
      ? flat(child as readonly Children[])
      : child === null || child === undefined || child === false
        ? []
        : [child as Node | string],
  )

export function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  props: Props<K> = {},
  ...children: Children[]
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag)
  for (const [name, value] of Object.entries(props)) {
    if (name in node) Object.assign(node, { [name]: value })
    else node.setAttribute(name, String(value))
  }
  node.append(...flat(children))
  return node
}

export const fill = (node: Element, ...children: Children[]): void => node.replaceChildren(...flat(children))

type Look = 'main' | 'outlined' | 'text' | 'danger'
interface ButtonOptions extends Props<'button'> {
  look?: Look
  icon?: IconName
}

export const button = (
  label: Children,
  onclick: ((event: MouseEvent) => unknown) | null,
  { look = 'outlined', icon: sign, className = '', ...props }: ButtonOptions = {},
): HTMLButtonElement =>
  el(
    'button',
    { type: 'button', className: `button ${look} ${className}`.trim(), onclick, ...props },
    sign && icon(sign),
    label,
  )

/** A button that shows a sign only. Its name is read out, and shown when the mouse rests on it. */
export const iconButton = (
  sign: IconName,
  name: string,
  onclick: () => unknown,
  props: Props<'button'> = {},
): HTMLButtonElement =>
  el(
    'button',
    { type: 'button', className: 'icon-button', title: name, 'aria-label': name, onclick, ...props },
    icon(sign),
  )

let fields = 0
export function field(name: string, control: HTMLElement, hint?: Children): HTMLElement {
  if (!hint) return el('label', { className: 'field' }, el('span', { className: 'label' }, name), control)
  const id = `hint-${++fields}`
  control.setAttribute('aria-describedby', id)
  return el(
    'div',
    { className: 'field' },
    el('label', {}, el('span', { className: 'label' }, name), control),
    el('p', { id, className: 'hint' }, hint),
  )
}

/** `put` gets null for an empty field. */
export function textBox(
  value: string | number | null,
  put: (value: string | null) => void,
  props: Props<'input'> = {},
): HTMLInputElement {
  const box = el('input', { type: 'text', autocomplete: 'off', value: String(value ?? ''), ...props })
  box.oninput = () => put(box.value.trim() || null)
  return box
}

export function textArea(
  value: string,
  put: (value: string) => void,
  props: Props<'textarea'> = {},
): HTMLTextAreaElement {
  const box = el('textarea', { value, ...props })
  box.oninput = () => put(box.value)
  return box
}

export const numberBox = (
  value: number | null,
  put: (value: number | null) => void,
  props: Props<'input'> = {},
): HTMLInputElement =>
  textBox(value, given => put(given === null ? null : Number(given)), { type: 'number', ...props })

export function choice<T extends string>(
  options: Partial<Record<T, string>>,
  value: T,
  choose: (value: T) => void,
): HTMLSelectElement {
  const box = el(
    'select',
    {},
    Object.entries<string | undefined>(options).map(([id, label]) =>
      el('option', { value: id, selected: id === value }, label),
    ),
  )
  box.onchange = () => choose(box.value as T)
  return box
}

export function toggle(name: string, checked: boolean, put: (value: boolean) => void): HTMLElement {
  const box = el('input', { type: 'checkbox', className: 'switch', role: 'switch', checked })
  box.onchange = () => put(box.checked)
  return el('label', { className: 'toggle' }, name, box)
}

/** Tabs that lie side by side. The arrow keys go from one to the next. */
export function tabs<T extends string>(
  name: string,
  options: Record<T, string>,
  selected: T,
  select: (value: T) => void,
): HTMLElement {
  const ids = Object.keys(options) as T[]
  const list = el(
    'div',
    { className: 'tabs', role: 'tablist', 'aria-label': name },
    ids.map(id =>
      el(
        'button',
        {
          type: 'button',
          role: 'tab',
          id: `tab-${id}`,
          'aria-selected': String(id === selected),
          'aria-controls': `panel-${id}`,
          tabIndex: id === selected ? 0 : -1,
          onclick: () => select(id),
        },
        options[id],
      ),
    ),
  )
  list.onkeydown = event => {
    const by = { ArrowRight: 1, ArrowLeft: -1 }[event.key]
    if (!by) return
    event.preventDefault()
    const next = ids[(ids.indexOf(selected) + by + ids.length) % ids.length]!
    select(next)
    document.getElementById(`tab-${next}`)?.focus()
  }
  return list
}

export const tabPanel = (id: string, ...children: Children[]): HTMLElement =>
  el(
    'div',
    { id: `panel-${id}`, role: 'tabpanel', className: 'tab-panel', 'aria-labelledby': `tab-${id}` },
    children,
  )

type Tone = 'info' | 'warn' | 'bad' | 'good'
const SIGNS: Record<Tone, IconName> = { info: 'info', warn: 'warning', bad: 'warning', good: 'check' }
export const notice = (tone: Tone, ...children: Children[]): HTMLElement =>
  el('div', { className: `notice ${tone}` }, icon(SIGNS[tone]), el('div', {}, children))

/** Says what went wrong, and is empty as long as nothing has. */
export const errorLine = (): HTMLElement => el('p', { className: 'error', role: 'alert' })

/**
 * Parts that fold, and stay as they are while the page is drawn again. The press itself is noted, because the
 * browser's own event for it comes too late when something is drawn right after.
 */
export function foldings(): (id: string, title: string, ...children: Children[]) => HTMLElement {
  const opened = new Set<string>()
  return (id, title, ...children) =>
    el(
      'details',
      { open: opened.has(id) },
      el('summary', { onclick: () => void opened[opened.has(id) ? 'delete' : 'add'](id) }, title),
      children,
    )
}

/** Keeps a button from being pressed twice, and says what goes on, while `work` is under way. */
export async function busy<T>(pressed: HTMLButtonElement, words: string, work: () => Promise<T>): Promise<T> {
  const before = [...pressed.childNodes]
  pressed.disabled = true
  fill(pressed, el('span', { className: 'spinner', 'aria-hidden': 'true' }), words)
  try {
    return await work()
  } finally {
    pressed.disabled = false
    fill(pressed, before)
  }
}

/** Tells whether `data` is something else than the last time, so that nothing is drawn again in vain. */
export function changes(): (name: string, data: unknown) => boolean {
  const shown = new Map<string, string>()
  return (name, data) => {
    const now = JSON.stringify(data) ?? ''
    if (shown.get(name) === now) return false
    shown.set(name, now)
    return true
  }
}

const CONTROLS = 'button, input, select, textarea, summary'
const nameOf = (node: Element): string =>
  node.id || node.getAttribute('aria-label') || (node.closest('label') ?? node).textContent
/** Draws a part again without taking the keyboard away from the control it is on. */
export function keepingFocus(part: HTMLElement, draw: () => void): void {
  const before = document.activeElement
  if (!before || !part.contains(before)) return draw()
  const controls = () => [...part.querySelectorAll<HTMLElement>(CONTROLS)]
  const name = nameOf(before)
  const alike = () => controls().filter(node => nameOf(node) === name)
  const rank = alike().indexOf(before as HTMLElement)
  const place = controls().indexOf(before as HTMLElement)
  draw()
  const usable = (node: HTMLElement | undefined) => (node?.matches(':disabled') ? undefined : node)
  const next = usable(alike()[rank]) ?? usable(alike()[0]) ?? usable(controls()[place]) ?? part
  next.focus({ preventScroll: true })
}
