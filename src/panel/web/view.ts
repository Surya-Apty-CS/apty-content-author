import type { PanelState } from '../state.js'

/** One part of the way from a document to a draft. It is made once, and then told of every change. */
export interface View {
  /** `scroll` moves as a whole. `fixed` fills the window, and its parts scroll by themselves. */
  layout: 'scroll' | 'fixed'
  node: HTMLElement
  update(state: PanelState): void
  /** Where the mouse is on the picture of the application, from 0 to 1. */
  point?(x: number, y: number): void
  /** The last thing a page is told before it is closed, loaded again or put away by the browser. */
  leave?(): void
}
