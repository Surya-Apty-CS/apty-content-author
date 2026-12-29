import { normalise, squash } from '../core/text.js'
import type {
  ElementInfo,
  FrameSummary,
  LookupResult,
  SelectorProblem,
  SelectorProposal,
  StoredSelection,
  TYPING,
  WatchedEvents,
} from '../core/types.js'
import { getProfile, PROFILES, type ProfileOverrides } from '../profiles/index.js'
import type { PersonInput } from '../core/control.js'
import type { AppProfile } from '../profiles/types.js'
import { describe, describeExactly, expandedState, hasValue, isCandidate, kindOf } from './describe.js'
import { isField, valueOf } from './fields.js'
import { createGuard, pressedInstead, type Judged, type PressResult } from './guard.js'
import { allDrawn, standsAlone, wordsNear, wordsOf } from './layout.js'
import { lookUp, screenTokenOf } from './lookup.js'
import { inOneGo } from './memo.js'
import { hidePointer, showFrames, showPointer, type PointerPlace } from './pointer.js'
import { isDoubtfulRow, isFormRow, isInnerRow, isOpenedForm, isRowLike, rowOf } from './records.js'
import { isPassingFrame, propose, selectorProblems } from './selectors.js'
import {
  ancestors,
  contains,
  deepestAt,
  isClosedHost,
  isOurs,
  isOpaque,
  isRendered,
  onShadowRoot,
  queryDeep,
  rememberClosedRoots,
  rootsOf,
  safeQuery,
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
  /** Whether a window of the application lies in front of it, so that nobody can use it now. */
  isBehindWindow(id: number): boolean
  /** What gives the chosen record of the window in front back to the form behind it. */
  returnArrow(): number | null
  /** What the window in front says, if it holds nothing but words and buttons. For the person only. */
  message(): string
  propose(id: number): SelectorProposal[]
  problems(selector: string): SelectorProblem[]
  hostPath(id: number): string[]
  lookUp(selection: StoredSelection): LookupResult
  watch(id: number): void
  /** Null when this page never watched it, as after the frame has loaded another one. */
  events(id: number): WatchedEvents | null
  valueMatches(id: number, expected: string): boolean
  /** Whether a field holds exactly this. */
  holds(id: number, text: string): boolean
  /** Which of these say this: all of it, or among other words. One inside another counts once. */
  recordsWith(
    ids: readonly number[],
    expected: string,
  ): Array<{ id: number; whole: boolean; isDoubtful: boolean }>
  quietFor(): number
  pulse(): Pulse
  pointer(place: PointerPlace | null): boolean
  framed(boxes: ReadonlyArray<PointerPlace['box']>): void
  /** `next` goes to the end at once when the last pages came into view as they were, and all rows are there already. */
  scrollList(direction: 'start' | 'next'): boolean
  /** Whether anything had to move. */
  scrollIntoView(id: number): boolean
  frameMatches(element: Element, selector: string): boolean
  frameSelector(element: Element): string
  /** Lets the next press through only if it lands on this element, unchanged. `null` lets none through. */
  arm(id: number | null, expected: Judged | typeof TYPING | null): void
  disarm(): PressResult
  /**
   * Holds back every press that Studio's picker did not take. The picker listens on the document, before
   * this.
   */
  shield(up: boolean): void
}

const MODIFIERS = new Set(['Shift', 'Control', 'Alt', 'AltGraph', 'Meta', 'CapsLock', 'NumLock', 'Fn'])
const KEPT_PRESSES = 30
const MESSAGE_PAUSE = 50
const DETECT_AGAIN = 1_000
const ROOM = 20_000
/** After so many pages of a list that came into view as they were, it is worth a look whether all of it is there. */
const STEADY_PAGES = 3

const KEY = Symbol.for('apty-content-author')
type Host = typeof globalThis & { [KEY]?: PageAgent }

/** Often drawn as a box in a box, where both carry the name and take the press. */
const PRESSED_AS_ONE: ReadonlySet<string> = new Set(['button', 'link', 'menu-item', 'tab'])
/** The title of a window, and the code of its session. */
const NOT_SAID = '.WindowTitle, [id*="-status-td-"]'
const NATIVE: ReadonlySet<string> = new Set(['a', 'button', 'input', 'summary'])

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
  const noted = new Map<Element, string>()
  let steadyPages = 0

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
    const marked = PROFILES.find(candidate => queryDeep(candidate.markers, undefined, roots) !== null)
    const wanted = settings.profileId ? getProfile(settings.profileId) : null
    // The chosen application describes the frame that holds it; the shell around it keeps its own rules.
    const isShell = wanted?.id.startsWith('infor-') && window === window.top
    const found = marked ?? (wanted && !isShell ? wanted : getProfile('generic'))
    isRecognised = marked !== undefined
    detected = getProfile(found.id, settings.overrides)
    return detected
  }

  const guard = createGuard(profile, idOf)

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
    guard.listen()
  }

  listen()

  const heading = (current: AppProfile): string => {
    const found = queryDeep(current.headings, isRendered)
    return found && !rowOf(found, current) ? visibleText(found, { limit: 100 }) : ''
  }

  const scrollers = (): Element[] => {
    const found: Element[] = []
    walk(document, element => {
      if (element.scrollHeight <= element.clientHeight + 20 || element.clientHeight < 40) return
      const { overflowY } = getComputedStyle(element)
      if ((overflowY === 'auto' || overflowY === 'scroll') && isRendered(element) && !isField(element))
        found.push(element)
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

  /** The window in front of the others, if there are several. LN keeps every session in a window of its own. */
  const windowInFront = (): Element | null => {
    const { overlays } = profile()
    const depthOf = (found: Element): number => Number.parseInt(getComputedStyle(found).zIndex, 10) || 0
    const windows = [...rootsOf(document)]
      .flatMap(root => safeQuery(root, [...overlays, '.WindowBase'].join(', ')))
      .filter(found => !isOurs(found) && isRendered(found) && found.getClientRects().length > 0)
    if (windows.length < 2 && !windows.some(found => overlays.some(overlay => found.matches(overlay))))
      return null
    // Of two that are equally high, the one opened last stands last in the page.
    return windows.reduce<Element | null>(
      (front, next) => (front && depthOf(front) > depthOf(next) ? front : next),
      null,
    )
  }

  return {
    arm(id, expected) {
      listen()
      guard.arm(id === null ? null : elementOf(id), expected)
    },
    disarm: guard.disarm,
    shield: guard.shield,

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
        busy: queryDeep(current.busy, isOpaque) !== null,
        overlayOpen: queryDeep(current.overlays, isRendered) !== null,
        passwordField: queryDeep(['input[type="password"]'], isRendered) !== null,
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

    isBehindWindow(id) {
      const element = elementOf(id)
      const inFront = element && windowInFront()
      if (!inFront || contains(inFront, element)) return false
      const { x, y, width, height } = element.getBoundingClientRect()
      // Some windows cover only a part of the page and lay a pane of glass over the rest.
      return [0.15, 0.5, 0.85].every(share => {
        const found = deepestAt(x + width * share, y + height / 2)
        return found !== null && !contains(element, found) && !contains(found, element)
      })
    },

    returnArrow() {
      const { returnsChoice } = profile()
      const inFront = returnsChoice && windowInFront()
      const [arrow] = inFront ? safeQuery(inFront, returnsChoice).filter(isRendered) : []
      return arrow ? idOf(arrow) : null
    },

    message() {
      const current = profile()
      const inFront = windowInFront()
      if (
        !inFront ||
        [...inFront.querySelectorAll('*')].some(part => isField(part) || isRowLike(part, current))
      )
        return ''
      return visibleText(inFront, {
        limit: 300,
        skip: part => part.matches(NOT_SAID) || kindOf(part, current) === 'button',
      })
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

    events(id) {
      const counts = watched.get(id)
      return counts ? { ...counts } : null
    },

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

    holds(id, text) {
      const element = elementOf(id)
      return element !== null && ((element as HTMLInputElement).value ?? element.textContent) === text
    },

    recordsWith: inOneGo((ids, expected) => {
      const wanted = normalise(expected)
      const current = profile()
      const found: Array<{ element: Element; id: number; whole: boolean }> = []
      const outside: typeof found = []
      const says = (part: Element) =>
        normalise(isField(part) ? valueOf(part) : visibleText(part, { limit: 4_000 }))
      /** Whether an element says it outside the records that are inside it, and outside what is left out. */
      const saysItself = (element: Element, without = ':not(*)'): boolean => {
        const row = rowOf(element, current)
        const own = visibleText(element, {
          limit: 4_000,
          skip: part => part.matches(without) || isInnerRow(part, row, current),
        })
        return (
          ` ${normalise(own)} `.includes(` ${wanted} `) ||
          [...element.querySelectorAll('input')].some(
            field => says(field) === wanted && rowOf(field, current) === row,
          )
        )
      }
      for (const id of wanted ? ids : []) {
        const element = elementOf(id)
        if (!element || found.some(outer => contains(outer.element, element))) continue
        const text = says(element)
        // In whole words, because "BP10" is not "BP100".
        const isPart = ` ${text} `.includes(` ${wanted} `)
        // One column says it, and not just any part: a search result marks what was looked for.
        const isColumn = (part: Element) =>
          part.matches('td, [role="gridcell"], [role="cell"]') || kindOf(part, current) === 'cell'
        const whole =
          text === wanted ||
          [...element.querySelectorAll('input')].some(field => says(field) === wanted) ||
          (isPart &&
            [...element.querySelectorAll('*')].some(
              part =>
                says(part) === wanted && isRendered(part) && (isColumn(part) || standsAlone(part, element)),
            ))
        if (!whole && !isPart) continue
        // The words can be those of a record in a list inside this one.
        ;(isField(element) || saysItself(element) ? found : outside).push({ element, id, whole })
      }
      for (const outer of outside.reverse())
        if (!found.some(({ element }) => contains(outer.element, element))) found.push(outer)
      /** Whether the words stand before a field, in a form that is inside a record. */
      const namesField = (inner: Element): boolean =>
        isDoubtfulRow(inner, current) &&
        safeQuery(inner, 'input:not([type="hidden"]), select, textarea').length > 0 &&
        ` ${says(inner)} `.includes(` ${wanted} `)
      // The name of a field in a form, or of a button in a table for the layout, is not that of a record.
      const isDoubtful = (element: Element): boolean => {
        if (safeQuery(element, 'tr, [role="row"]').some(namesField)) return true
        const row = rowOf(element, current)
        if (row && isOpenedForm(row)) return true
        if (!row || !isDoubtfulRow(row, current)) return false
        return isFormRow(row) || !saysItself(row, 'button, [role="button"]')
      }
      return found
        .sort((a, b) => ids.indexOf(a.id) - ids.indexOf(b.id))
        .map(({ element, id, whole }) => ({ id, whole, isDoubtful: isDoubtful(element) }))
    }),

    quietFor: () => performance.now() - lastChange,

    pulse() {
      listen()
      const taken = presses
      presses = []
      return {
        quietFor: performance.now() - lastChange,
        busy: queryDeep(profile().busy, isOpaque) !== null,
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
      const found = scrollers()
      // Only the rows on the way count, all since the count began, because some are filled late or beside words that
      // were there. A clock, or new rows at the end, say nothing about them.
      const isSteady =
        noted.size === 0 ||
        ([...noted].every(([element, words]) => element.isConnected && wordsOf(element) === words) &&
          [...wordsNear(found)].every(([element, isInView]) => !isInView || noted.has(element)))
      steadyPages = direction === 'next' && isSteady ? steadyPages + 1 : 0
      const full = steadyPages < STEADY_PAGES ? null : allDrawn(found)
      if (steadyPages === 0 || full?.size) noted.clear()
      for (const element of found) {
        const before = element.scrollTop
        if (direction === 'start') element.scrollTop = 0
        else if (full?.has(element)) element.scrollTop = element.scrollHeight
        else element.scrollTop += Math.max(40, element.clientHeight * 0.8)
        moved ||= Math.abs(element.scrollTop - before) > 1
      }
      // As they are before the application has seen that they were scrolled.
      if (!full?.size) for (const element of wordsNear(found).keys()) noted.set(element, wordsOf(element))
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
