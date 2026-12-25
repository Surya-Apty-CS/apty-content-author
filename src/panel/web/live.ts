/** The run as it happens: the steps, the application, and what is said about it. */
import type { HumanQuestion } from '../../orchestrator/human.js'
import type { Line, PanelState } from '../state.js'
import { post, watchPictures } from './connection.js'
import { button, changes, el, errorLine, field, fill, foldings, iconButton, keepingFocus } from './dom.js'
import { icon } from './icons.js'
import { progressOf, stepFlow } from './steps.js'
import type { View } from './view.js'

const percent = (value: number): string => `${value * 100}%`

/** The picture of the application, and what is pointed at on it. */
function screen() {
  const shot = el('img', { id: 'shot', alt: 'The application as it is now', hidden: true })
  const none = el(
    'div',
    { className: 'no-picture' },
    icon('external'),
    el('p', {}, 'The application runs in its own window.'),
  )
  const marks = el('div', { id: 'marks', 'aria-hidden': 'true' })
  const mouse = el('div', { className: 'pointer' })
  let isWatching = false

  const show = async (jpeg: Blob) => {
    const before = shot.src
    shot.src = URL.createObjectURL(jpeg)
    await shot.decode().catch(() => undefined)
    if (before) URL.revokeObjectURL(before)
    shot.hidden = false
    none.hidden = true
  }
  return {
    node: el('div', { id: 'picture', className: 'picture' }, shot, none, marks),
    async watch(isWanted: () => boolean) {
      if (isWatching) return
      isWatching = true
      await watchPictures(isWanted, show).finally(() => (isWatching = false))
    },
    mark({ target, question, drawsPointer }: PanelState) {
      if (!drawsPointer) return
      const boxes = question ? question.options.map(({ box }) => box) : [target]
      const frames = boxes.flatMap((box, index) => {
        if (!box) return []
        const frame = el(
          'div',
          { className: 'frame' },
          question && el('span', { className: 'badge' }, String(index + 1)),
        )
        Object.assign(frame.style, {
          left: percent(box.x),
          top: percent(box.y),
          width: percent(box.width),
          height: percent(box.height),
        })
        return [frame]
      })
      marks.replaceChildren(...frames, ...(mouse.isConnected ? [mouse] : []))
    },
    point(x: number, y: number) {
      Object.assign(mouse.style, { left: percent(x), top: percent(y) })
      if (!mouse.isConnected) marks.append(mouse)
    },
  }
}

function questionCard(question: HumanQuestion & { number: number }, problem: HTMLElement): HTMLElement {
  const text = question.input && el('input', { id: 'answer-text', type: 'text', value: question.input.value })
  const answer = async (option: string) => {
    const body = { number: question.number, option, ...(text ? { text: text.value } : {}) }
    const given = await post('/api/answer', body)
    problem.textContent = given.ok ? '' : given.problem
  }
  return el(
    'section',
    { className: 'question', role: 'alertdialog', 'aria-label': question.title },
    el('h2', {}, question.title),
    question.detail && el('p', { className: 'detail' }, question.detail),
    text && question.input && field(question.input.label, text),
    el(
      'div',
      { className: 'options' },
      question.options.map(({ id, label, box }, index) =>
        button([box && el('span', { className: 'badge' }, String(index + 1)), label], () => answer(id), {
          look: id === 'stop' ? 'danger' : 'outlined',
          className: 'option',
        }),
      ),
    ),
  )
}

/** What was done and said, from top to bottom. */
function talk() {
  const list = el('ol')
  const log = el(
    'div',
    { id: 'lines', className: 'lines', role: 'log', tabIndex: 0, 'aria-label': 'What was done and said' },
    list,
  )
  let last = 0
  return {
    node: log,
    add(lines: Line[]) {
      const isAtEnd = log.scrollHeight - log.scrollTop - log.clientHeight < 60
      for (const { number, from, text, why, tone } of lines) {
        if (number <= last) continue
        last = number
        list.append(
          el(
            'li',
            { className: [from, tone].filter(Boolean).join(' ') },
            from === 'person' && el('span', { className: 'unseen' }, 'You: '),
            text,
            why && el('span', { className: 'why' }, why),
          ),
        )
      }
      if (isAtEnd) log.scrollTop = log.scrollHeight
    },
  }
}

function composer(problem: HTMLElement) {
  const said = el('input', {
    id: 'said',
    type: 'text',
    autocomplete: 'off',
    maxLength: 600,
    placeholder: 'Use "Partner name" as the wording',
    'aria-describedby': 'say-help',
  })
  const help = el('p', { id: 'say-help', className: 'hint' })
  const form = el(
    'form',
    { id: 'say' },
    el('label', { for: 'said', className: 'label' }, 'Tell me what to change'),
    el(
      'div',
      { className: 'say-row' },
      said,
      iconButton('send', 'Send', () => undefined, { type: 'submit' }),
    ),
    help,
    problem,
  )
  form.onsubmit = async event => {
    event.preventDefault()
    const text = said.value.trim()
    if (!text) return
    said.value = ''
    const answer = await post('/api/say', { text })
    problem.textContent = answer.ok ? '' : answer.problem
    if (!answer.ok && !said.value) said.value = text
  }
  return { node: form, help }
}

export function liveView(first: PanelState): View {
  let state = first
  const isNew = changes()
  const folding = foldings()
  const picture = screen()
  const lines = talk()
  const problem = errorLine()
  const { node: form, help } = composer(problem)
  const phase = el('h1', { id: 'phase' })
  const progress = el('progress', { 'aria-label': 'Steps that are through' })
  const steps = el('div', { id: 'steps', tabIndex: -1 })
  const question = el('div', { id: 'question' })

  /** The keyboard goes to a new question, but never out from under someone who is typing. */
  const focusQuestion = () => {
    const { activeElement } = document
    if (activeElement instanceof HTMLInputElement && activeElement.value) return
    question.querySelector<HTMLElement>('input, button')?.focus()
  }

  return {
    layout: 'fixed',
    node: el(
      'div',
      { className: 'live' },
      el('section', { className: 'steps-column', 'aria-label': 'Steps' }, phase, progress, steps),
      el('section', { className: 'screen-column', 'aria-label': 'Application' }, picture.node),
      el('section', { className: 'talk-column', 'aria-label': 'What happens' }, question, lines.node, form),
    ),
    update(now) {
      state = now
      const { mode, plan, records, currentId } = now
      const isHeld = mode === 'paused' || mode === 'person-in-control'
      const words = isHeld ? 'Waiting until you press Continue' : now.phase || 'Starting'
      if (phase.textContent !== words) phase.textContent = words
      const { done, all } = progressOf(now)
      Object.assign(progress, { max: all || 1, value: done })
      if (isNew('steps', [plan, records, currentId])) {
        keepingFocus(steps, () => fill(steps, stepFlow(now, folding)))
        steps.querySelector('[aria-current]')?.scrollIntoView({ block: 'nearest' })
      }
      if (isNew('question', now.question)) {
        fill(question, now.question && questionCard(now.question, problem))
        if (now.question) focusQuestion()
      }
      if (isNew('marks', [now.target, now.question])) picture.mark(now)
      help.textContent = now.understands
        ? 'Or just: pause, continue, skip, stop.'
        : 'Without an AI, I understand: pause, continue, skip, stop.'
      lines.add(now.lines)
      if (now.hasPicture) void picture.watch(() => state.hasPicture)
    },
    point: picture.point,
  }
}
