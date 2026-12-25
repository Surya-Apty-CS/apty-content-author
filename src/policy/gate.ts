import { isDrawn, type PlanStep } from '../core/plan.js'
import type { ElementInfo } from '../core/types.js'
import type { AppProfile } from '../profiles/types.js'
import { consequenceOf, isPlainSave } from './consequence.js'

export type Verdict =
  | { kind: 'allow' }
  /** The step is captured, checked and saved, and its element is never pressed. */
  | { kind: 'capture-only'; reason: string }
  | { kind: 'ask'; reason: string }
  | { kind: 'refuse'; reason: string }

const PRESSED = new Set(['button', 'link', 'menu-item', 'tab', 'option', 'other', 'row', 'cell'])

export const hostOf = (url: string): string => (URL.canParse(url) ? new URL(url).host : '')

export function hostAllowed(url: string, allowed: readonly string[]): boolean {
  const host = hostOf(url)
  if (!host) return false
  return allowed.some(entry =>
    entry.startsWith('*.') ? host.endsWith(entry.slice(1)) && host.length > entry.length - 1 : host === entry,
  )
}

export interface GateInput {
  step: Pick<PlanStep, 'action' | 'final' | 'sampleData'>
  info: ElementInfo
  profile: AppProfile
  pageUrl: string
  /** Where the frame with the control comes from: a page can hold frames of other places. Empty when that is not known. */
  frameUrl: string
  allowedHosts: readonly string[]
  /** A person has just allowed this one press. It covers a plain "Save" button and nothing else. */
  saveAllowed?: boolean
}

/** The last word before anything happens in the application. No answer of an AI can change it. */
export function judge({
  step,
  info,
  profile,
  pageUrl,
  frameUrl,
  allowedHosts,
  saveAllowed = false,
}: GateInput): Verdict {
  if (isDrawn(step))
    return { kind: 'refuse', reason: 'This step has no control, so there is nothing to press.' }
  if (!hostAllowed(pageUrl, allowedHosts)) {
    return { kind: 'refuse', reason: 'The browser has left the application this run is allowed to use.' }
  }
  if (!hostAllowed(frameUrl, allowedHosts)) {
    const host = hostOf(frameUrl)
    const why = host
      ? `comes from ${host}, which nobody has allowed.`
      : 'is cut off from the application, so it is not known whose it is. Add this step in Studio yourself.'
    return { kind: 'refuse', reason: `"${info.label}" is in a part of the page that ${why}` }
  }
  if (info.type === 'password') return { kind: 'refuse', reason: 'This tool never fills in passwords.' }
  if (info.type === 'file') return { kind: 'capture-only', reason: 'Choosing a file is left to the user.' }
  if (saveAllowed && step.action === 'click' && isPlainSave(info, profile)) return { kind: 'allow' }
  if (step.final) return { kind: 'capture-only', reason: 'The plan marks this step as final.' }
  const presses = ['click', 'check', 'uncheck', 'right-click', 'press-enter'].includes(step.action)
  if (presses && PRESSED.has(info.kind)) {
    // The page judged the real label. The one here can be a stand-in for record data.
    const both = [info.consequence, consequenceOf(info, profile)]
    if (both.includes('final')) {
      return { kind: 'capture-only', reason: `"${info.label}" commits or removes something.` }
    }
    if (both.includes('unclear')) {
      return { kind: 'ask', reason: `"${info.label}" may commit or remove something.` }
    }
  }
  // The words of a record are withheld, so the ones the plan looks for stand for them.
  if (presses && info.isRecordData && step.sampleData) {
    const words = { ...info, kind: 'link' as const, label: step.sampleData, labelSource: 'text', code: null }
    if (consequenceOf(words, profile) !== 'none') {
      return { kind: 'ask', reason: `Pressing "${step.sampleData}" may commit or remove something.` }
    }
  }
  // A switch acts at once. A box to tick only fills in a form, whatever its label says.
  if (presses && info.role === 'switch' && info.consequence !== 'none') {
    return { kind: 'ask', reason: `Switching "${info.label}" may commit or remove something.` }
  }
  if (step.action === 'select' && step.sampleData) {
    const choice = { ...info, kind: 'option' as const, label: step.sampleData, code: null }
    if (consequenceOf(choice, profile) !== 'none') {
      return { kind: 'ask', reason: `Choosing "${step.sampleData}" may commit or remove something.` }
    }
  }
  if (step.action === 'press-enter' && !['filter', 'lookup', 'combobox'].includes(info.kind)) {
    return { kind: 'ask', reason: `Pressing Enter in "${info.label}" may submit the form.` }
  }
  return { kind: 'allow' }
}
