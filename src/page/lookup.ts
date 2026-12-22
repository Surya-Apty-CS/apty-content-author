import type { LookupResult, StoredSelection } from '../core/types.js'
import type { AppProfile } from '../profiles/types.js'
import { isRendered } from './tree.js'

/** Which screen is on display, read the way the application's Apty preset reads it. */
export function screenTokenOf(profile: AppProfile): string | null {
  if (profile.screenToken === 'infor-ln') {
    let best: { depth: number; token: string } | null = null
    for (const win of document.querySelectorAll('div.WindowBase.FramedWindow')) {
      const style = getComputedStyle(win)
      if (win.getClientRects().length === 0 || style.visibility === 'hidden') continue
      const token = [...win.querySelectorAll('[id*="-status-td-"]')]
        .map(cell => (cell.textContent ?? '').trim())
        .find(text => /^[a-z]{4,6}\d{4}.\d{3}$/.test(text))
      if (!token) continue
      const depth = Number.parseInt(style.zIndex, 10) || 0
      if (!best || depth >= best.depth) best = { depth, token }
    }
    return best?.token ?? null
  }
  if (profile.screenToken === 'infor-m3') {
    for (const header of document.querySelectorAll('[id="panel-header"]')) {
      if (header.getClientRects().length === 0) continue
      const code = /^([A-Za-z]{2,4}\d{3}[A-Za-z0-9]*(?:\/[A-Za-z0-9]+)?)/.exec(
        (header.textContent ?? '').trim(),
      )
      if (code?.[1]) return code[1].toLowerCase()
    }
  }
  return null
}

/** Only `shadowRoot` counts here: a closed root is out of Apty's reach even though we can read it. */
function searchRoot(hosts: string[]): { root: Document | ShadowRoot; hostMissing: boolean } {
  let root: Document | ShadowRoot = document
  for (const host of hosts) {
    let next: ShadowRoot | null
    try {
      next = root.querySelector(host)?.shadowRoot ?? null
    } catch {
      next = null
    }
    if (!next) return { root: document, hostMissing: true }
    root = next
  }
  return { root, hostMissing: false }
}

function find(selection: StoredSelection, root: Document | ShadowRoot): Element[] | string {
  if (selection.method === 'XPATH') {
    try {
      const result = document.evaluate(selection.selector, root, null, XPathResult.ORDERED_NODE_SNAPSHOT_TYPE)
      return Array.from({ length: result.snapshotLength }, (_, i) => result.snapshotItem(i)).filter(
        (node): node is Element => node instanceof Element,
      )
    } catch {
      return 'the XPath is not valid'
    }
  }
  if (selection.method === 'CUSTOM_SCRIPT' || selection.method === 'JQUERY_SELECTION') {
    return `a "${selection.method}" selection can only be tested by Studio itself`
  }
  if (!selection.selector.trim()) return 'the selector is empty'
  try {
    return [...root.querySelectorAll(selection.selector)]
  } catch {
    return 'the selector is not valid CSS'
  }
}

/** Finds an element the way Apty does during playback. */
export function lookUp(
  selection: StoredSelection,
  profile: AppProfile,
  idFor: (element: Element) => number,
): LookupResult {
  const token = screenTokenOf(profile)
  const onCapturedScreen = !selection.screenToken || !profile.screenToken || token === selection.screenToken
  const { root, hostMissing } = searchRoot(selection.shadowHosts)
  const found = find(selection, root)
  const empty = { matches: 0, rendered: 0, chosenId: null, chosenRendered: false }
  if (typeof found === 'string') {
    return { problem: found, ...empty, shadowHostMissing: hostMissing, onCapturedScreen }
  }
  const shown = found.filter(isRendered)
  const chosen = selection.method === 'XPATH' ? found[0] : (shown[0] ?? found[0])
  return {
    problem: onCapturedScreen
      ? null
      : `this step belongs to screen ${selection.screenToken}, and ${token ?? 'no known screen'} is open`,
    matches: found.length,
    rendered: shown.length,
    chosenId: onCapturedScreen && chosen ? idFor(chosen) : null,
    chosenRendered: chosen !== undefined && shown.includes(chosen),
    shadowHostMissing: hostMissing,
    onCapturedScreen,
  }
}
