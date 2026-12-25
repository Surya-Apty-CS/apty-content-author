/** The bar at the top: how far things are, and how to hold or stop them. */
import { SPEEDS, type RunMode, type Speed } from '../../core/live.js'
import type { PanelState } from '../state.js'
import { post } from './connection.js'
import { choice, el, fill } from './dom.js'
import { icon } from './icons.js'

const STAGES: Array<[string, ReadonlyArray<PanelState['stage']>]> = [
  ['Describe', ['procedure']],
  ['Look through', ['planning', 'plan']],
  ['Build', ['running']],
  ['Review', ['done']],
]
const MODES: Record<RunMode, string> = {
  running: 'I am working',
  pausing: 'Finishing this one action',
  paused: 'Paused',
  'person-in-control': 'You are in control',
  stopping: 'Stopping',
}
const PACE: Record<Speed, string> = { watch: 'Slow, to watch', normal: 'Normal', fast: 'Fast' }

const at = (id: string): HTMLElement => document.getElementById(id)!

export function bar(): { update: (state: PanelState) => void; lost: () => void } {
  const stages = at('stages')
  const controls = at('controls')
  const mode = at('mode')
  let isHeld = false

  const pause = el('button', { type: 'button', id: 'pause', className: 'button bar-button' })
  pause.setAttribute('aria-keyshortcuts', 'F8')
  const stop = el('button', { type: 'button', id: 'stop', className: 'button bar-button stop' })
  stop.setAttribute('aria-keyshortcuts', 'F9')
  const speeds = Object.fromEntries(SPEEDS.map(name => [name, PACE[name]]))
  const speed = choice<string>(speeds, 'normal', value => void post('/api/speed', { speed: value }))
  speed.id = 'speed'
  const speedField = el('label', { className: 'speed' }, 'Speed', speed)
  fill(stop, icon('stop'), 'Stop', el('kbd', {}, 'F9'))
  fill(controls, speedField, pause, stop)

  pause.onclick = () => void post(isHeld ? '/api/resume' : '/api/pause')
  stop.onclick = () => void post('/api/stop')
  document.addEventListener('keydown', event => {
    if (controls.hidden) return
    if (event.key === 'F8' && !pause.hidden && !pause.disabled) pause.click()
    else if (event.key === 'F9') stop.click()
    else return
    event.preventDefault()
  })

  const say = (words: string, tone = '') => {
    if (mode.textContent !== words) mode.textContent = words
    mode.className = `mode ${tone}`
    mode.hidden = !words
  }
  return {
    update({ stage, check, question, mode: now, speed: pace, result }) {
      const isLive = stage === 'running'
      const shown = STAGES.filter(([, parts]) => check || !parts.includes('plan'))
      const current = shown.findIndex(([, parts]) => parts.includes(stage))
      fill(
        stages,
        shown.map(([name, parts], index) => {
          const isDone = index < current || stage === 'done'
          return el(
            'li',
            { className: isDone ? 'done' : '', ...(parts.includes(stage) ? { 'aria-current': 'step' } : {}) },
            el('span', { className: 'marker' }, isDone ? icon('check') : String(index + 1)),
            name,
          )
        }),
      )
      // A run that ended early did not get through these parts.
      stages.hidden = result !== null && !result.hasDraft
      controls.hidden = !['running', 'planning'].includes(stage)
      pause.hidden = !isLive
      speedField.hidden = !isLive
      speed.value = pace
      isHeld = now === 'paused' || now === 'person-in-control'
      const label = isHeld ? 'Continue' : 'Pause'
      if (!pause.textContent.startsWith(label))
        fill(pause, icon(isHeld ? 'play' : 'pause'), label, el('kbd', {}, 'F8'))
      pause.disabled = now === 'pausing' || now === 'stopping'
      if (!isLive) say('')
      else if (question && now === 'running') say('I need an answer', 'open')
      else say(MODES[now], isHeld ? 'open' : now === 'running' ? 'busy' : '')
      document.title = question ? `Needs you: ${question.title}` : 'Apty Content Author'
    },
    lost() {
      controls.hidden = true
      say('Disconnected', 'open')
      document.title = 'Disconnected'
    },
  }
}
