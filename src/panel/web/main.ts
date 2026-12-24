import type { PanelState } from '../state.js'
import { bar } from './bar.js'
import { listen } from './connection.js'
import { doneView } from './done.js'
import { liveView } from './live.js'
import { planView } from './plan.js'
import { planningView, startView } from './start.js'
import type { View } from './view.js'

const VIEWS: Record<PanelState['stage'], (state: PanelState) => View> = {
  procedure: startView,
  planning: planningView,
  plan: planView,
  running: liveView,
  done: doneView,
}

const main = document.getElementById('main')!
const top = bar()
let state: PanelState | null = null
let view: View | null = null
let stage: PanelState['stage'] | null = null

listen({
  changed(parts) {
    state = { ...state, ...parts } as PanelState
    top.update(state)
    if (state.stage !== stage) {
      const isFirst = stage === null
      stage = state.stage
      view = VIEWS[stage](state)
      main.className = view.layout
      main.replaceChildren(view.node)
      // A new part starts at its beginning, for the eye and for the keyboard.
      main.scrollTo(0, 0)
      if (!isFirst) main.focus({ preventScroll: true })
    }
    view?.update(state)
  },
  pointer: (x, y) => view?.point?.(x, y),
  lost: top.lost,
})
document.addEventListener('visibilitychange', () => {
  if (document.hidden) view?.leave?.()
})
