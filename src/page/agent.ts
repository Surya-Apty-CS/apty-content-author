import { normalise, squash } from '../core/text.js'
import type {
  ElementInfo,
  FrameSummary,
  LookupResult,
  SelectorProblem,
  SelectorProposal,
  StoredSelection,
  WatchedEvents,
} from '../core/types.js'
import { BORROWED, isWorse } from '../policy/consequence.js'
import { getProfile, PROFILES, type ProfileOverrides } from '../profiles/index.js'
import type { PersonInput } from '../core/control.js'
import type { AppProfile } from '../profiles/types.js'
import {
  codeOf,
  consequence,
  describe,
  describeExactly,
  expandedState,
  hasValue,
  isCandidate,
  isField,
  kindOf,
  labelOf,
  rowOf,
  inOneGo,
} from './describe.js'
import { lookUp, screenTokenOf } from './lookup.js'
import { hidePointer, showFrames, showPointer, type PointerPlace } from './pointer.js'
import { isPassingFrame, propose, selectorProblems } from './selectors.js'
import {
  ancestors,
  contains,
  isClosedHost,
  isOurs,
  isRendered,
  onShadowRoot,
  queryDeep,
  rememberClosedRoots,
  rootsOf,
  shadowOf,
  visibleText,
  walk,
  type WalkResult,
} from './tree.js'

export interface HitTest {
  /** Of nine points spread over the element, how many reach it. Apty shows its balloon from six. */
  reachable: number
  /** A reachable point, as a fraction of the element's box. */
  point: { x: number; y: number } | null
  coveredBy: string | null
  coveredByApty: boolean
}

export interface ElementState {
  connected: boolean
  rendered: boolean
  enabled: boolean
  expanded: boolean | null
  checked: boolean | null
  hasValue: boolean
  focused: boolean
}

export interface Settings {
  profileId: string | null
  overrides: ProfileOverrides
  samples: string[]
  /** Name of the function through which a frame says that something happened. */
  channel?: string
}

/** What a frame sends by itself. It is a hint to look, never a fact: the application could send it as well. */
export type PageMessage = 'changed' | 'pressed'

export interface Pulse {
  quietFor: number
  busy: boolean
  /** Presses and keys since the last time this was asked. */
  presses: PersonInput[]
}

export interface PageAgent {
  configure(settings: Settings): void
  /** Which application and screen this is. Reads none of the controls, unlike `summary`. */
  identity(): Pick<FrameSummary, 'profileId' | 'screenToken'>
  summary(): FrameSummary
  inventory(): ElementInfo[]
  describe(id: number): ElementInfo | null
  element(id: number): Element | null
  idOf(element: Element): number
  state(id: number): ElementState
  hit(id: number): HitTest
  propose(id: number): SelectorProposal[]
  problems(selector: string): SelectorProblem[]
  hostPath(id: number): string[]
  lookUp(selection: StoredSelection): LookupResult
  watch(id: number): void
  events(id: number): WatchedEvents
  valueMatches(id: number, expected: string): boolean
  /** Which of these say this: all of it, or among other words. One inside another counts once. */
  recordsWith(ids: readonly number[], expected: string): Array<{ id: number; whole: boolean }>
  quietFor(): number
  pulse(): Pulse
  pointer(place: PointerPlace | null): boolean
  framed(boxes: ReadonlyArray<PointerPlace['box']>): void
  scrollList(direction: 'start' | 'next'): boolean
  /** Whether anything had to move. */
  scrollIntoView(id: number): boolean
  frameMatches(element: Element, selector: string): boolean
  frameSelector(element: Element): string
  /** Lets the next press through only if it lands on this element, unchanged. `null` lets none through. */
  arm(id: number | null, expected: Pick<ElementInfo, 'fingerprint' | 'consequence'> | null): void
  disarm(): PressResult
  /**
   * Holds back every press that Studio's picker did not take. The picker listens on the document, before
   * this.
   */
  shield(up: boolean): void
}

/** `interrupted`: it began well and was then held back. `unseen`: no press arrived in this frame. `null`: the page is a new one and knows of no guard. */
export type PressResult = 'passed' | 'blocked' | 'interrupted' | 'unseen' | null

const PRESS_EVENTS = [
  'pointerdown',
  'mousedown',
  'pointerup',
  'mouseup',
  'click',
  'auxclick',
  'contextmenu',
  'keydown',
  'keypress',
  'keyup',
]
/** A press that arrives later than this was not the one that was judged. */
const GUARD_LIFETIME = 5_000

const MODIFIERS = new Set(['Shift', 'Control', 'Alt', 'AltGraph', 'Meta', 'CapsLock', 'NumLock', 'Fn'])
const KEPT_PRESSES = 30
const MESSAGE_PAUSE = 50
const DETECT_AGAIN = 1_000
const ROOM = 20_000

const KEY = Symbol.for('apty-content-author')
type Host = typeof globalThis & { [KEY]?: PageAgent }

const PRESSABLE = new Set(['button', 'link', 'menu-item', 'tab', 'option', 'cell'])
/** Often drawn as a box in a box, where both carry the name and take the press. */
const PRESSED_AS_ONE: ReadonlySet<string> = new Set(['button', 'link', 'menu-item', 'tab'])
const NATIVE: ReadonlySet<string> = new Set(['a', 'button', 'input', 'summary'])

/** A component and the button it is built around: one control for a person, two elements in the page. */
function isSameControl(inner: Element, outer: Element, profile: AppProfile): boolean {
  if (codeOf(inner, profile) !== codeOf(outer, profile)) return false
  if (isWorse(consequence(inner, profile), consequence(outer, profile))) return false
  const nameOf = (element: Element): string => {
    const { label, source } = labelOf(element, profile)
    return BORROWED.has(source) ? '' : normalise(label)
  }
  const name = nameOf(inner)
  if (name !== nameOf(outer)) return false
  let rivals = 0
  const count = (node: Element): void => {
    if (node !== inner && !contains(inner, node) && !contains(node, inner)) {
      if (PRESSABLE.has(kindOf(node, profile)) && (!name || nameOf(node) === name)) rivals++
    }
    for (const child of [...node.children, ...(shadowOf(node)?.children ?? [])]) count(child)
  }
  count(outer)
  if (rivals > 0) return false
  if (name) return true
  // Without names, only a control that fills most of the other one can be the same.
  const [small, large] = [inner, outer].map(element => element.getBoundingClientRect())
  return small!.width * small!.height > (large!.width * large!.height) / 2
}

/** What a click on `found` presses: `element` itself, or another control inside it. */
function pressedInstead(
  found: Element,
  element: Element,
  profile: AppProfile,
): 'nothing' | 'harmless' | 'doubtful' {
  let result: 'nothing' | 'harmless' = 'nothing'
  for (const node of ancestors(found, true)) {
    if (node === element) return result
    if (node.localName !== 'td' && !PRESSABLE.has(kindOf(node, profile)) && !isCandidate(node, profile))
      continue
    if (isSameControl(node, element, profile)) continue
    // The gate and the person judged `element`, so nothing they did not see may be pressed in its place.
    if (consequence(node, profile) !== 'none') return 'doubtful'
    result = 'harmless'
  }
  return result
}

function createAgent(): PageAgent {
  let settings: Settings = { profileId: null, overrides: {}, samples: [] }
  // A reloaded frame must not hand out the numbers of the page before it.
  let nextId = Math.floor(Math.random() * 2 ** 31) * 1_000 + 1
  const ids = new WeakMap<Element, number>()
  const elements = new Map<number, WeakRef<Element>>()
  let roomFor = ROOM
  const watched = new Map<number, WatchedEvents>()
  let lastChange = performance.now()
  let lastWalk: WalkResult = { visited: 0, shadowRoots: 0, closedRoots: 0, truncated: false }

  let presses: PersonInput[] = []

  const send = (message: PageMessage): void => {
    const channel = settings.channel && (Reflect.get(globalThis, settings.channel) as unknown)
    if (typeof channel === 'function') channel(message)
  }
  let announced = -MESSAGE_PAUSE
  let announcing: ReturnType<typeof setTimeout> | null = null
  const announceNow = (): void => {
    announcing = null
    announced = performance.now()
    send('changed')
  }
  const announceChange = (): void => {
    if (announcing) return
    const wait = announced + MESSAGE_PAUSE - performance.now()
    // The first change is told at once, because a timer can be held up by a busy page.
    if (wait <= 0) announceNow()
    else announcing = setTimeout(announceNow, wait)
  }
  const isInOurs = (node: Node): boolean => {
    const element = node instanceof ShadowRoot ? node.host : node
    return element instanceof Element && [...ancestors(element, true)].some(isOurs)
  }
  const onlyOurs = ({ target, addedNodes, removedNodes }: MutationRecord): boolean => {
    if (isInOurs(target)) return true
    const nodes = [...addedNodes, ...removedNodes]
    return nodes.length > 0 && nodes.every(node => node instanceof Element && isOurs(node))
  }
  const observer = new MutationObserver(records => {
    if (records.every(onlyOurs)) return
    lastChange = performance.now()
    announceChange()
  })
  const observe = (root: Node): void =>
    observer.observe(root, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ['class', 'hidden', 'disabled', 'aria-busy', 'aria-hidden', 'aria-expanded'],
    })
  observe(document)
  onShadowRoot(observe)

  const idOf = (element: Element): number => {
    const known = ids.get(element)
    if (known !== undefined) return known
    const id = nextId++
    ids.set(element, id)
    elements.set(id, new WeakRef(element))
    if (elements.size > roomFor) {
      // Pages that redraw themselves all day leave numbers behind that lead nowhere.
      for (const [old, kept] of elements) if (!kept.deref()) elements.delete(old)
      roomFor = Math.max(ROOM, elements.size * 2)
    }
    return id
  }
  const elementOf = (id: number): Element | null => elements.get(id)?.deref() ?? null

  let detected: AppProfile | null = null
  let isRecognised = false
  let detectedAt = -Infinity
  const profile = (): AppProfile => {
    // A mark can still turn up later, on a page that has changed since or in an attribute nobody watches.
    const isFresh = detectedAt > lastChange && performance.now() - detectedAt < DETECT_AGAIN
    if (detected && (isRecognised || isFresh)) return detected
    detectedAt = performance.now()
    const roots = [...rootsOf(document)]
    const marked = PROFILES.find(candidate => queryDeep(candidate.markers, false, roots) !== null)
    const wanted = settings.profileId ? getProfile(settings.profileId) : null
    // The chosen application describes the frame that holds it; the shell around it keeps its own rules.
    const isShell = wanted?.id.startsWith('infor-') && window === window.top
    const found = marked ?? (wanted && !isShell ? wanted : getProfile('generic'))
    isRecognised = marked !== undefined
    detected = getProfile(found.id, settings.overrides)
    return detected
  }

  const deepestAt = (x: number, y: number): Element | null => {
    let found = document.elementFromPoint(x, y)
    for (;;) {
      const shadow = found ? shadowOf(found) : null
      const inner: Element | null = shadow ? shadow.elementFromPoint(x, y) : null
      if (!inner || inner === found) return found
      found = inner
    }
  }

  // Registered before the guard, which can hold a press back from every listener after it.
  const onPerson = (event: Event): void => {
    if (!event.isTrusted) return
    const isKey = event instanceof KeyboardEvent
    if (isKey && (MODIFIERS.has(event.key) || event.repeat)) return
    presses.push({ at: Date.now(), what: isKey ? 'key' : 'press' })
    if (presses.length > KEPT_PRESSES) presses.shift()
    send('pressed')
  }
  /** `document.open()` takes every listener off the window and leaves the reader. Listening twice does nothing. */
  const listen = (): void => {
    for (const type of ['pointerdown', 'keydown'])
      window.addEventListener(type, onPerson, { capture: true, passive: true })
    for (const type of PRESS_EVENTS) window.addEventListener(type, onPress, { capture: true, passive: false })
  }

  let guard: {
    element: Element | null
    expected: Parameters<PageAgent['arm']>[1]
    until: number
    isOver: boolean
    result: PressResult
  } | null = null

  const landing = (event: Event): Element | null => {
    const [target] = event.composedPath()
    // The click after Enter has no place, and one after a move goes to what both places share.
    if (
      event instanceof MouseEvent &&
      (event.type !== 'click' || (target instanceof Element && isClosedHost(target)))
    ) {
      return deepestAt(event.clientX, event.clientY)
    }
    if (event instanceof MouseEvent) return target instanceof Element ? target : null
    let found = document.activeElement
    for (let inner = found; inner; inner = shadowOf(inner)?.activeElement ?? null) found = inner
    return found
  }

  const mayBegin = (event: Event): boolean => {
    const { element, expected } = guard!
    const found = landing(event)
    if (!element?.isConnected || !expected || !found || !contains(element, found)) return false
    const current = profile()
    if (pressedInstead(found, element, current) === 'doubtful') return false
    const now = describeExactly(element, idOf(element), current)
    return now.fingerprint === expected.fingerprint && now.consequence === expected.consequence
  }

  /** Many controls act on the first event and are gone by the next. Only landing on something doubtful is wrong. */
  const mayGoOn = (event: Event): boolean => {
    const { element, expected } = guard!
    const found = landing(event)
    if (!found) return true
    const current = profile()
    if (element && contains(element, found)) {
      if (pressedInstead(found, element, current) === 'doubtful') return false
      if (consequence(element, current) !== expected?.consequence) return false
      // A harmless control may rename itself while pressed. One that a person allowed must stay what it was.
      return (
        expected.consequence === 'none' ||
        !element.isConnected ||
        describeExactly(element, idOf(element), current).fingerprint === expected.fingerprint
      )
    }
    for (const node of ancestors(found, true)) {
      if (PRESSABLE.has(kindOf(node, current)) || isCandidate(node, current)) {
        if (consequence(node, current) !== 'none') return false
      }
    }
    return true
  }

  // Judged inside the event, before the application hears of it, so nothing can change in between.
  const onPress = (event: Event): void => {
    if (!guard || guard.isOver || !event.isTrusted) return
    const isLate = performance.now() > guard.until
    if (guard.result === null) guard.result = !isLate && mayBegin(event) ? 'passed' : 'blocked'
    else if (guard.result === 'passed' && (isLate || !mayGoOn(event))) guard.result = 'interrupted'
    // A guard nobody took down costs a person one press, and then steps aside.
    if (isLate && ['click', 'auxclick', 'contextmenu', 'keyup'].includes(event.type)) guard.isOver = true
    if (guard.result === 'passed') return
    event.preventDefault()
    event.stopImmediatePropagation()
  }
  listen()

  let shielded: Element | null = null
  const holdBack = (event: Event): void => {
    if (!event.isTrusted) return
    event.preventDefault()
    event.stopImmediatePropagation()
  }

  const heading = (current: AppProfile): string => {
    const found = queryDeep(current.headings, true)
    return found && !rowOf(found, current) ? visibleText(found, { limit: 100 }) : ''
  }

  const scrollers = (): Element[] => {
    const found: Element[] = []
    walk(document, element => {
      if (element.scrollHeight <= element.clientHeight + 20 || element.clientHeight < 40) return
      const { overflowY } = getComputedStyle(element)
      if ((overflowY === 'auto' || overflowY === 'scroll') && isRendered(element)) found.push(element)
    })
    const page = document.scrollingElement
    if (page && page.scrollHeight > page.clientHeight + 20 && !found.includes(page)) found.push(page)
    return found
  }

  /** An element inside another one that says and is the same is one control to a person, not two. */
  const isSameThing = (outer: ElementInfo, inner: ElementInfo): boolean =>
    PRESSED_AS_ONE.has(outer.kind) &&
    outer.kind === inner.kind &&
    inner.label !== '' &&
    normalise(outer.label) === normalise(inner.label)
  /** Of the two, the one that is known by a code or is a control by nature is the better one to name. */
  const weightOf = ({ code, tag }: ElementInfo): number => (code ? 2 : 0) + (NATIVE.has(tag) ? 1 : 0)

  return {
    arm(id, expected) {
      const element = id === null ? null : elementOf(id)
      listen()
      guard = { element, expected, until: performance.now() + GUARD_LIFETIME, isOver: false, result: null }
    },

    disarm() {
      const result = guard && (guard.result ?? 'unseen')
      guard = null
      return result
    },

    shield(up) {
      for (const type of PRESS_EVENTS) shielded?.removeEventListener(type, holdBack, true)
      shielded = up ? document.documentElement : null
      for (const type of PRESS_EVENTS) shielded?.addEventListener(type, holdBack, true)
    },

    configure(next) {
      listen()
      settings = next
      detected = null
    },

    identity() {
      const current = profile()
      return { profileId: current.id, screenToken: screenTokenOf(current) }
    },

    summary: inOneGo(() => {
      const current = profile()
      const controls = new Set<string>()
      let interactive = 0
      let canvases = 0
      lastWalk = walk(document, element => {
        if (element.localName === 'canvas' && element.clientWidth > 400 && element.clientHeight > 300)
          canvases++
        if (!isCandidate(element, current) || !isRendered(element)) return
        interactive++
        if (controls.size >= 150 || rowOf(element, current)) return
        const { label, kind } = describe(element, 0, current)
        if (label) controls.add(`${kind}:${normalise(label).replace(/\d+/g, '#')}`)
      })
      return {
        profileId: current.id,
        isRecognised,
        screenToken: screenTokenOf(current),
        heading: heading(current),
        title: squash(document.title),
        busy: queryDeep(current.busy, true) !== null,
        overlayOpen: queryDeep(current.overlays, true) !== null,
        passwordField: queryDeep(['input[type="password"]'], true) !== null,
        shadowRoots: lastWalk.shadowRoots,
        closedShadowRoots: lastWalk.closedRoots,
        elementsSeen: lastWalk.visited,
        truncated: lastWalk.truncated,
        canvasOnly: canvases > 0 && interactive < 3,
        distinctControls: controls.size,
      }
    }),

    inventory: inOneGo(() => {
      const current = profile()
      const found: ElementInfo[] = []
      /** Where each control is in the list, and with it whatever inside of it is the same thing. */
      const places = new Map<Element, number>()
      const placeAround = (element: Element): number => {
        for (const outer of ancestors(element)) if (places.has(outer)) return places.get(outer)!
        return -1
      }
      walk(document, element => {
        if (!isCandidate(element, current)) return
        const info = describe(element, idOf(element), current)
        if (!info.rendered || info.rect.width <= 0 || info.rect.height <= 0) return
        const place = placeAround(element)
        const outer = found[place]
        if (outer && isSameThing(outer, info)) {
          places.set(element, place)
          if (weightOf(info) > weightOf(outer)) found[place] = info
        } else places.set(element, found.push(info) - 1)
      })
      return found
    }),

    describe(id) {
      const element = elementOf(id)
      return element?.isConnected ? describeExactly(element, id, profile()) : null
    },
    element: elementOf,
    idOf,

    state(id) {
      const element = elementOf(id)
      if (!element?.isConnected) {
        return {
          connected: false,
          rendered: false,
          enabled: false,
          expanded: null,
          checked: null,
          hasValue: false,
          focused: false,
        }
      }
      const info = describe(element, id, profile())
      return {
        connected: true,
        rendered: info.rendered,
        enabled: info.enabled,
        expanded: expandedState(element, profile()),
        checked: info.selected,
        hasValue: hasValue(element),
        focused: element.matches(':focus-within'),
      }
    },

    hit(id) {
      const element = elementOf(id)
      const result: HitTest = { reachable: 0, point: null, coveredBy: null, coveredByApty: false }
      if (!element) return result
      const current = profile()
      let onOther: HitTest['point'] = null
      const rect = element.getBoundingClientRect()
      for (const y of [0.5, 0.15, 0.85]) {
        for (const x of [0.5, 0.15, 0.85]) {
          const found = deepestAt(rect.x + rect.width * x, rect.y + rect.height * y)
          if (found && contains(element, found)) {
            const instead = pressedInstead(found, element, current)
            if (instead === 'doubtful') {
              result.coveredBy ??= 'a control that may commit or remove something'
              continue
            }
            result.reachable++
            if (instead === 'nothing') result.point ??= { x, y }
            else onOther ??= { x, y }
          } else if (found && !contains(found, element)) {
            result.coveredBy ??= found.localName + (found.id ? `#${found.id}` : '')
            result.coveredByApty ||= [...ancestors(found, true)].some(isOurs)
          }
        }
      }
      result.point ??= onOther
      return result
    },

    propose(id) {
      const element = elementOf(id)
      const current = profile()
      if (!element) return []
      return propose(element, kindOf(element, current), { profile: current, samples: settings.samples })
    },

    problems: selector => selectorProblems(selector, profile(), settings.samples),

    hostPath(id) {
      const path: string[] = []
      const element = elementOf(id)
      const current = profile()
      for (let root = element?.getRootNode(); root instanceof ShadowRoot; root = root.host.getRootNode()) {
        if (isClosedHost(root.host)) return path
        path.unshift(
          propose(root.host, 'other', { profile: current, samples: settings.samples }, 1)[0]?.selector ??
            root.host.localName,
        )
      }
      return path
    },

    lookUp: selection => lookUp(selection, profile(), idOf),

    watch(id) {
      const element = elementOf(id)
      if (!element) return
      const known = watched.get(id)
      const counts: WatchedEvents = {
        mousedown: 0,
        click: 0,
        change: 0,
        input: 0,
        mouseover: 0,
        contextmenu: 0,
        enterOrSpace: 0,
      }
      if (known) {
        Object.assign(known, counts)
        return
      }
      watched.set(id, counts)
      for (const type of ['mousedown', 'click', 'change', 'input', 'mouseover', 'contextmenu'] as const) {
        element.addEventListener(type, () => counts[type]++, { capture: true, passive: true })
      }
      element.addEventListener(
        'keydown',
        event => {
          const { key } = event as KeyboardEvent
          if (key === 'Enter' || key === ' ') counts.enterOrSpace++
        },
        { capture: true, passive: true },
      )
    },

    events: id => ({
      ...(watched.get(id) ?? {
        mousedown: 0,
        click: 0,
        change: 0,
        input: 0,
        mouseover: 0,
        contextmenu: 0,
        enterOrSpace: 0,
      }),
    }),

    valueMatches(id, expected) {
      const element = elementOf(id)
      if (!element) return false
      const shown = isField(element)
        ? element instanceof HTMLSelectElement
          ? (element.selectedOptions[0]?.label ?? '')
          : ((element as HTMLInputElement).value ?? element.textContent ?? '')
        : visibleText(element)
      const [a, b] = [normalise(shown), normalise(expected)]
      if (!a || !b) return a === b
      const digits = (text: string) => text.replace(/\D/g, '').replace(/^0+/, '')
      return a === b || a.includes(b) || (/^[\d\s]+$/.test(b) && digits(a) === digits(b))
    },

    recordsWith(ids, expected) {
      const wanted = normalise(expected)
      const found: Array<{ element: Element; id: number; whole: boolean }> = []
      for (const id of wanted ? ids : []) {
        const element = elementOf(id)
        if (!element || found.some(outer => contains(outer.element, element))) continue
        const says = (part: Element) =>
          normalise(isField(part) ? (part as HTMLInputElement).value : visibleText(part, { limit: 4_000 }))
        const parts = [element, ...element.querySelectorAll('td, [role="gridcell"], [role="cell"], input')]
        const whole = parts.some(part => says(part) === wanted)
        // In whole words, because "BP10" is not "BP100".
        if (whole || ` ${says(element)} `.includes(` ${wanted} `)) found.push({ element, id, whole })
      }
      return found.map(({ id, whole }) => ({ id, whole }))
    },

    quietFor: () => performance.now() - lastChange,

    pulse() {
      listen()
      const taken = presses
      presses = []
      return {
        quietFor: performance.now() - lastChange,
        busy: queryDeep(profile().busy, true) !== null,
        presses: taken,
      }
    },

    pointer(place) {
      if (place) showPointer(place)
      return place ? true : hidePointer()
    },

    framed: showFrames,

    scrollList(direction) {
      let moved = false
      for (const element of scrollers()) {
        const before = element.scrollTop
        if (direction === 'start') element.scrollTop = 0
        else element.scrollTop += Math.max(40, element.clientHeight * 0.8)
        moved ||= Math.abs(element.scrollTop - before) > 1
      }
      return moved
    },

    scrollIntoView(id) {
      const element = elementOf(id)
      if (!element) return false
      const before = element.getBoundingClientRect()
      const isInView =
        before.top >= 0 &&
        before.left >= 0 &&
        before.bottom <= innerHeight &&
        before.right <= innerWidth &&
        before.height > 0
      const middle = deepestAt(before.x + before.width / 2, before.y + before.height / 2)
      if (isInView && middle && contains(element, middle)) return false
      element.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'instant' })
      const after = element.getBoundingClientRect()
      return before.top !== after.top || before.left !== after.left
    },

    frameMatches(element, selector) {
      try {
        return element.matches(selector)
      } catch {
        return false
      }
    },

    frameSelector: element => {
      const names = propose(
        element,
        'other',
        { profile: { ...profile(), attributePriority: ['name', 'id', 'title', 'data-testid'] }, samples: [] },
        4,
      ).map(({ selector }) => selector)
      return names.find(name => !isPassingFrame(name)) ?? names[0] ?? element.localName
    },
  }
}

const host = globalThis as Host
if (!host[KEY]) {
  rememberClosedRoots()
  Object.defineProperty(host, KEY, { value: createAgent(), enumerable: false })
}
