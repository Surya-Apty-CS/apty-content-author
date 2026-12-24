/** The plan as a flow, beside everything that can be set for the chosen step. */
import type { PlanProblem, PlanStep } from '../../core/plan.js'
import type { PanelState } from '../state.js'
import { post } from './connection.js'
import {
  button,
  busy,
  changes,
  el,
  errorLine,
  field,
  fill,
  foldings,
  iconButton,
  keepingFocus,
  notice,
  textBox,
} from './dom.js'
import { draftOf, keepDraft, newBranch, newMessage, placeFor } from './draft.js'
import { stepEditor, type EditorTab } from './editor.js'
import { ACTIONS, flow } from './flow.js'
import { icon } from './icons.js'
import { rulesRead } from './rules.js'
import type { View } from './view.js'

/** How long nothing is typed before the plan is checked again. */
const PAUSE = 350

/** What is set for a step beyond Studio's defaults, in a few words. */
function traits({ action, settings, optional, final }: PlanStep): string[] {
  const { highlight, advance, startRule, entryRule, buttons } = settings
  if (action === 'branch') return []
  return [
    final && 'Never pressed',
    optional && 'Optional',
    { none: '', highlight: 'Highlighted', blink: 'Blinking', focus: 'In focus' }[highlight],
    {
      auto: '',
      next: 'Goes on with Next',
      click: 'Goes on with the click',
      change: 'Goes on with the value',
    }[advance],
    startRule && 'Starts by itself',
    entryRule && 'Can start here',
    buttons.length > 0 && (buttons.length === 1 ? '1 button' : `${buttons.length} buttons`),
  ].filter((word): word is string => Boolean(word))
}

function card(
  step: PlanStep,
  number: number,
  problems: PlanProblem[],
  isChosen: boolean,
  choose: () => void,
) {
  const [word, sign] = ACTIONS[step.action]
  const hasControl = step.action !== 'message' && step.action !== 'branch'
  const worst = problems.find(({ blocking }) => blocking) ?? problems[0]
  return el(
    'button',
    {
      type: 'button',
      id: `card-${step.id}`,
      className: `step-card ${worst ? (worst.blocking ? 'bad' : 'warn') : ''}`,
      'aria-label': `Step ${number}: ${step.name || 'no name yet'}${worst ? `. ${worst.problem}` : ''}`,
      'aria-pressed': String(isChosen),
      onclick: choose,
    },
    el(
      'span',
      { className: 'step-top' },
      el('span', { className: 'pill' }, icon(sign), word),
      hasControl && el('span', { className: 'control' }, step.label),
      hasControl && step.sampleData && el('span', { className: 'value' }, step.sampleData),
    ),
    el('span', { className: 'step-name' }, `${number}. ${step.name || 'No name yet'}`),
    step.text && el('span', { className: 'step-text' }, step.text),
    traits(step).length > 0 &&
      el(
        'span',
        { className: 'traits' },
        traits(step).map(trait => el('span', {}, trait)),
      ),
    worst && el('span', { className: 'step-problem' }, icon('warning'), worst.problem),
  )
}

export function planView(first: PanelState): View {
  let state = first
  let plan = first.plan!
  let draft = draftOf(plan)
  let problems = first.problems
  let chosen: string | null = null
  let tab: EditorTab = 'general'
  /** After which step something is being added. */
  let adding: number | null = null
  const folding = foldings()

  const canvas = el('div', { className: 'canvas-content', tabIndex: -1 })
  const editor = el('aside', { className: 'editor', tabIndex: -1, 'aria-label': 'The chosen step' })
  const status = el('p', { className: 'plan-status', role: 'status' })
  const showOpen = button('Show it', () => showNext(), { look: 'text' })
  const problem = errorLine()
  const approve = button('Approve and start', () => busy(approve, 'One moment', start), { look: 'main' })

  const of = (step: PlanStep) =>
    problems.filter(({ stepId, lacks }) => stepId === step.id && lacks !== 'step')
  const blocking = () => problems.filter(({ blocking }) => blocking)
  const step = () => draft.steps.find(({ id }) => id === chosen)
  const chooseFirst = () => {
    const [open] = blocking().filter(({ stepId }) => draft.steps.some(({ id }) => id === stepId))
    chosen = open?.stepId ?? step()?.id ?? draft.steps[0]!.id
  }

  /** Whether "Show it" led to what concerns the plan as a whole. */
  let isAtGeneral = false
  /** Goes to what has to be settled, and from there to the next. */
  const showNext = () => {
    const open = draft.steps.filter(one => of(one).some(({ blocking: isBad }) => isBad))
    const general = canvas.querySelector('.overall .notice.bad')
    const following = open[isAtGeneral ? 0 : open.findIndex(({ id }) => id === chosen) + 1]
    isAtGeneral = !following && general !== null
    if (isAtGeneral) return general?.scrollIntoView({ block: 'center' })
    const next = following ?? open[0]
    if (next) choose(next.id)
  }

  let checks = 0
  let timer = 0
  /** Only asks. The plan itself stays here until it is approved. */
  const check = async (): Promise<void> => {
    const number = ++checks
    const answer = await post<{ problems: PlanProblem[] }>('/api/check', { plan: draft })
    if (number !== checks) return
    problem.textContent = answer.ok ? '' : answer.problem
    if (!answer.ok) return
    problems = answer.value.problems
    drawCanvas()
    drawStatus()
    drawProblems()
  }
  const checkSoon = () => {
    clearTimeout(timer)
    timer = window.setTimeout(() => void check(), PAUSE)
  }
  const start = async (): Promise<void> => {
    clearTimeout(timer)
    checks++
    const answer = await post<{ problems: PlanProblem[] }>('/api/approve', { plan: draft })
    problem.textContent = answer.ok ? '' : answer.problem
    if (!answer.ok) return
    problems = answer.value.problems
    if (blocking().length === 0) return
    chooseFirst()
    draw()
    document.getElementById(`card-${chosen}`)?.scrollIntoView({ block: 'nearest' })
  }

  const changed = () => {
    drawCanvas()
    checkSoon()
  }
  const redraw = () => {
    draw()
    checkSoon()
  }
  const choose = (id: string, isNew = false) => {
    chosen = id
    if (isNew) tab = 'general'
    draw()
    document.getElementById(`card-${id}`)?.scrollIntoView({ block: 'nearest' })
  }
  const insert = (index: number, added: PlanStep) => {
    draft.steps.splice(index, 0, added)
    adding = null
    choose(added.id, true)
    editor.querySelector<HTMLElement>('.editor-body input, .editor-body select')?.focus()
    checkSoon()
  }

  /** The line between two steps, where something can be added. */
  const between = (index: number): HTMLElement => {
    const isLast = index === draft.steps.length - 1
    const set = (at: number | null) => {
      adding = at
      drawCanvas()
      document.getElementById(at === null ? `add-${index}` : `add-message-${index}`)?.focus()
    }
    if (adding !== index)
      return el(
        'div',
        { className: 'between' },
        iconButton('plus', `Add after step ${index + 1}`, () => set(index), { id: `add-${index}` }),
      )
    return el(
      'div',
      { className: 'between open', role: 'group', 'aria-label': `Add after step ${index + 1}` },
      button('Message', () => insert(index + 1, newMessage(draft, state.defaults)), {
        icon: 'message',
        id: `add-message-${index}`,
      }),
      !isLast &&
        button('Branch', () => insert(index + 1, newBranch(draft, state.defaults)), { icon: 'branch' }),
      iconButton('close', 'Do not add anything', () => set(null)),
    )
  }

  /** What concerns the plan as a whole, and not one step of it. */
  const overall = () => {
    const isAsked = new Set(draft.questions)
    const others = problems.filter(
      ({ stepId, lacks, problem: words }) => stepId === null && !lacks && !isAsked.has(words),
    )
    const branches = problems.filter(
      ({ lacks, line }) =>
        lacks === 'branch' &&
        !draft.steps.some(({ action, source }) => action === 'branch' && source === line),
    )
    const uncovered = problems.filter(({ lacks }) => lacks === 'step')
    const proposed = draft.steps.filter(({ proposedData, sampleData }) => proposedData && !sampleData)
    return [
      draft.questions.map((question, index) =>
        notice(
          'bad',
          el('p', {}, question),
          button('Settled', () => {
            draft.questions.splice(index, 1)
            redraw()
          }),
        ),
      ),
      others.map(({ problem: words, blocking: isBad }) => notice(isBad ? 'bad' : 'warn', words)),
      branches.map(({ line = '', problem: words }) =>
        notice(
          'warn',
          el('p', {}, words),
          button(`Add a branch for "${line}"`, () =>
            insert(placeFor(line, draft, state.procedure), newBranch(draft, state.defaults, line)),
          ),
        ),
      ),
      proposed.length > 1 &&
        notice(
          'info',
          el('p', {}, `${proposed.length} fields have a proposed sample value.`),
          button(`Use all ${proposed.length} proposed sample values`, () => {
            for (const one of proposed) one.sampleData = one.proposedData
            redraw()
          }),
        ),
      uncovered.length > 0 &&
        folding(
          'uncovered',
          uncovered.length === 1
            ? 'One line of the text has no step'
            : `${uncovered.length} lines of the text have no step`,
          el(
            'ul',
            { className: 'plain-list' },
            uncovered.map(({ line }) => el('li', {}, line)),
          ),
          el(
            'p',
            { className: 'hint' },
            'That is fine for titles and explanations. A step must not be here.',
          ),
        ),
      state.rules.read !== null &&
        state.rules.read.length > 0 &&
        folding('rules', 'Your rules', rulesRead(state.rules.read)),
    ]
  }

  const name = textBox(
    draft.workflowName,
    value => {
      draft.workflowName = value ?? ''
      checkSoon()
    },
    { className: 'title', maxLength: 255 },
  )
  const isWish = first.basis === 'wish'
  const head = el(
    'header',
    { className: 'plan-head' },
    el('h1', {}, isWish ? 'Is this what you want?' : 'Check the plan'),
    el(
      'p',
      { className: 'hint' },
      isWish
        ? `An outline for: "${first.procedure}". Nobody has looked at the screens yet. Steps they make necessary are added on the way.`
        : 'Choose a step to change it. Nothing happens in the application until you approve.',
    ),
    field('Workflow name', name),
  )

  function drawCanvas(): void {
    keepingFocus(canvas, () =>
      fill(
        canvas,
        el('div', { className: 'overall' }, overall()),
        flow(
          'plan-flow',
          draft.steps.map((one, index) =>
            card(one, index + 1, of(one), one.id === chosen, () => choose(one.id)),
          ),
          between,
        ),
      ),
    )
  }
  function drawEditor(): void {
    const current = step()
    if (!current) return
    const body = editor.querySelector('.editor-body')
    const scrolled = editor.dataset.shows === `${chosen} ${tab}` ? (body?.scrollTop ?? 0) : 0
    keepingFocus(editor, () =>
      fill(
        editor,
        stepEditor({
          draft,
          step: current,
          procedure: state.procedure,
          problems: of(current),
          tab,
          show: which => {
            tab = which
            drawEditor()
          },
          typed: changed,
          redraw,
          move: by => {
            const index = draft.steps.indexOf(current)
            draft.steps.splice(index, 1)
            draft.steps.splice(index + by, 0, current)
            redraw()
            document.getElementById(`card-${current.id}`)?.scrollIntoView({ block: 'nearest' })
          },
          remove: () => {
            const index = draft.steps.indexOf(current)
            draft.steps.splice(index, 1)
            chosen = draft.steps[Math.min(index, draft.steps.length - 1)]!.id
            redraw()
          },
        }),
      ),
    )
    editor.dataset.shows = `${chosen} ${tab}`
    editor.querySelector('.editor-body')?.scrollTo(0, scrolled)
  }
  /** Only the words about what is wrong, so that nobody is disturbed while typing. */
  function drawProblems(): void {
    const current = step()
    const body = editor.querySelector('.editor-body')
    if (!current || !body) return
    for (const old of body.querySelectorAll(':scope > .notice')) old.remove()
    body.prepend(
      ...of(current).map(({ problem: words, blocking: isBad }) => notice(isBad ? 'bad' : 'warn', words)),
    )
  }
  function drawStatus(): void {
    const { length } = blocking()
    const steps = draft.steps.length === 1 ? '1 step' : `${draft.steps.length} steps`
    status.className = `plan-status ${length > 0 ? 'open' : 'ready'}`
    fill(
      status,
      icon(length > 0 ? 'warning' : 'check'),
      length > 0
        ? `${length === 1 ? '1 thing' : `${length} things`} to settle before it can start`
        : `${steps}, ready to start`,
    )
    showOpen.hidden = length === 0
  }
  function draw(): void {
    drawCanvas()
    drawEditor()
    drawStatus()
  }

  chooseFirst()
  draw()
  if (JSON.stringify(draft) !== JSON.stringify(plan)) void check()

  const isNew = changes()
  isNew('plan', plan)
  isNew('rules', state.rules)
  return {
    layout: 'fixed',
    node: el(
      'div',
      { className: 'plan' },
      el('div', { className: 'canvas' }, el('div', { className: 'canvas-width' }, head, canvas)),
      editor,
      el('footer', { className: 'plan-bar' }, status, showOpen, problem, approve),
    ),
    update(now) {
      state = now
      if (now.plan && isNew('plan', now.plan)) {
        plan = now.plan
        draft = draftOf(plan)
        problems = now.problems
        name.value = draft.workflowName
        chosen = null
        chooseFirst()
        draw()
      } else if (isNew('rules', now.rules)) drawCanvas()
    },
    leave: () => keepDraft(plan, draft),
  }
}
