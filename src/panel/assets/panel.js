// Nothing is served without the key, not even a script, so a plain import would be refused.
const { search } = new URL(import.meta.url)
const { el, field, folding } = await import(`./elements.js${search}`)
const { branchFields, newBranch, newMessage, settingsView } = await import(`./settings.js${search}`)

const { key } = document.body.dataset
const at = id => document.getElementById(id)
const main = at('main')
const STATES = {
  planned: 'Waiting',
  'target-found': 'Found',
  captured: 'Captured',
  configured: 'Settings entered',
  verified: 'Checked',
  saved: 'Saved',
  previewed: 'Previewed',
  blocked: 'Left out',
}
const ACTIONS = [
  'click',
  'type',
  'select',
  'check',
  'uncheck',
  'date',
  'lookup',
  'press-enter',
  'hover',
  'right-click',
  'message',
]
const MODES = {
  running: 'I am working',
  pausing: 'Finishing this one action',
  paused: 'Paused',
  'person-in-control': 'You are in control',
  stopping: 'Stopping',
}
let latest = null
let draft = null
let shownStage = null
let error = ''

async function post(path, body = {}, place = 'error') {
  const answer = await fetch(`${path}?key=${key}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  }).catch(() => null)
  error = answer?.ok ? '' : answer ? await answer.text() : 'The tool does not answer. It may have ended.'
  const line = at(place)
  if (line) line.textContent = error
  return answer?.status === 200 ? answer.json() : null
}

const errorLine = () => el('p', { id: 'error', className: 'bad', role: 'alert' }, error)

async function readFile(file, into) {
  if (!file) return
  const data = await new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result).split(',')[1] ?? '')
    reader.onerror = reject
    reader.readAsDataURL(file)
  })
  const read = await post('/api/file', { name: file.name, data })
  if (read) into.value = read.text
}

function procedureView() {
  const text = el('textarea', { className: 'long', id: 'procedure' })
  const wish = el('input', { id: 'wish', maxLength: 600, autocomplete: 'off' })
  const sent = 'The text is sent to the AI you chose in the settings.'
  return [
    el('h2', {}, 'Say what you want'),
    el(
      'form',
      {
        className: 'card',
        onsubmit: event => {
          event.preventDefault()
          post('/api/wish', { text: wish.value }, 'wish-error')
        },
      },
      el('label', { htmlFor: 'wish' }, 'What should the workflow show?'),
      wish,
      el('p', { className: 'muted' }, `Such as: show how to create a business partner. ${sent}`),
      el('p', { id: 'wish-error', className: 'bad', role: 'alert' }),
      el('button', { className: 'main' }, 'Make an outline'),
    ),
    el('h2', {}, 'Or paste a procedure'),
    el(
      'div',
      {
        className: 'card',
        ondragover: event => event.preventDefault(),
        ondrop: event => {
          event.preventDefault()
          readFile(event.dataTransfer.files[0], text)
        },
      },
      el('label', { htmlFor: 'procedure' }, 'Procedure'),
      text,
      el(
        'label',
        {},
        'Or open a file (.txt, .md, .docx or .pdf). You can also drop it here.',
        el('input', {
          type: 'file',
          accept: '.txt,.md,.docx,.pdf',
          onchange: event => readFile(event.target.files[0], text),
        }),
      ),
      el(
        'p',
        { className: 'muted' },
        `One task, step by step, with a made-up sample value for every field. ${sent}`,
      ),
      errorLine(),
      el(
        'button',
        { className: 'main', onclick: () => post('/api/procedure', { text: text.value }) },
        'Make the plan',
      ),
    ),
  ]
}

const input = (step, name) =>
  el('input', {
    value: step[name] ?? '',
    oninput: event => {
      step[name] = event.target.value || (['name', 'text', 'label'].includes(name) ? '' : null)
    },
  })
const tick = (step, name, label, then = () => undefined) =>
  el(
    'label',
    { className: 'row' },
    el('input', {
      type: 'checkbox',
      checked: step[name],
      onchange: event => {
        step[name] = event.target.checked
        then()
      },
    }),
    label,
  )

/** Where a step comes from, so that nobody has to guess what was asked for and what was added. */
function sourceOf({ origin, source, reason }, procedure) {
  if (origin === 'screen') return `Added. ${reason ?? ''}`
  const isQuoted = /^Added /.test(source) || procedure.includes(source)
  if (origin === 'person' && !isQuoted) return `You said: ${source}`
  if (origin === 'wish') return reason ? `For your wish: ${reason}` : 'For your wish'
  return source
}

/** A message has no control, so there is nothing to find or to fill in. */
function stepFields(step, redraw) {
  const hasControl = step.action !== 'message'
  const action = el(
    'select',
    {
      onchange: event => {
        step.action = event.target.value
        redraw()
      },
    },
    ACTIONS.map(name =>
      el(
        'option',
        { value: name, selected: name === step.action },
        name === 'message' ? 'message only' : name,
      ),
    ),
  )
  const path = el('input', {
    value: step.menuPath.join(' > '),
    oninput: event => {
      step.menuPath = event.target.value
        .split('>')
        .map(part => part.trim())
        .filter(Boolean)
    },
  })
  return el(
    'div',
    { className: 'grid' },
    field('Action', action),
    hasControl && [
      field('Control on the screen', input(step, 'label')),
      field('Sample value', input(step, 'sampleData')),
      field('Panel or group', input(step, 'section')),
      field('Menu path', path),
    ],
    field('Step name', input(step, 'name')),
    field('What the user reads', input(step, 'text'), true),
  )
}

function planView(state) {
  const problemsOf = id =>
    state.problems
      .filter(problem => problem.stepId === id)
      .map(({ problem, blocking }) => el('p', { className: blocking ? 'bad' : 'warn' }, problem))
  const redraw = () => {
    error = ''
    draw(state, true)
  }
  const insert = (index, step) => {
    draft.steps.splice(index, 0, step)
    redraw()
  }
  /** After the last step that comes before this line of the procedure, but never as the last one. */
  const placeFor = line => {
    const at = state.procedure.indexOf(line)
    const before = draft.steps.findLastIndex(({ source }) => {
      const found = state.procedure.indexOf(source)
      return source && found >= 0 && found < at
    })
    return Math.min(before + 1, draft.steps.length - 1)
  }
  const branching = state.problems.filter(({ line }) => line)
  const move = (index, by) => {
    const [step] = draft.steps.splice(index, 1)
    draft.steps.splice(index + by, 0, step)
    redraw()
  }
  const isWish = state.basis === 'wish'
  const proposed = draft.steps.filter(step => step.proposedData && !step.sampleData)
  const take = steps => {
    for (const step of steps) step.sampleData = step.proposedData
    redraw()
  }
  return [
    el('h2', {}, isWish ? 'Is this what you want?' : 'Check the plan'),
    el('p', { className: 'muted' }, 'Nothing happens in the application until you approve it.'),
    isWish &&
      el(
        'p',
        { className: 'muted' },
        'This is an outline for: "',
        state.procedure,
        '". Nobody has looked at the screens yet. Steps they make necessary are added on the way, and you see the finished list before it is played.',
      ),
    proposed.length > 1 &&
      el(
        'p',
        {},
        el('button', { onclick: () => take(proposed) }, `Use all ${proposed.length} proposed sample values`),
      ),
    el(
      'div',
      { className: 'card' },
      field('Workflow name', input(draft, 'workflowName')),
      draft.questions.map((question, index) =>
        el(
          'div',
          { className: 'row' },
          el('p', { className: 'bad' }, question),
          el(
            'button',
            {
              onclick: () => {
                draft.questions.splice(index, 1)
                redraw()
              },
            },
            'Settled',
          ),
        ),
      ),
      problemsOf(null).filter(node => !state.plan.questions.includes(node.textContent)),
      branching
        .filter(({ line }) => !draft.steps.some(step => step.action === 'branch' && step.source === line))
        .map(({ line }) =>
          el(
            'button',
            { onclick: () => insert(placeFor(line), newBranch(draft.steps, line)) },
            `Add a branch for "${line}"`,
          ),
        ),
    ),
    draft.steps.map((step, index) =>
      el(
        'section',
        { className: 'card', 'aria-label': `Step ${index + 1}` },
        el('p', { className: 'source' }, `${index + 1}. ${sourceOf(step, state.procedure)}`),
        step.action === 'branch' ? branchFields(step, draft.steps, redraw) : stepFields(step, redraw),
        proposed.includes(step) &&
          el(
            'p',
            { className: 'row' },
            `Proposed sample value: "${step.proposedData}"`,
            el('button', { onclick: () => take([step]) }, 'Use it'),
          ),
        step.action !== 'branch' && settingsView(step, redraw),
        problemsOf(step.id),
        el(
          'div',
          { className: 'row' },
          !['branch', 'message'].includes(step.action) && [
            tick(step, 'final', 'Never press it'),
            tick(step, 'optional', 'Optional', redraw),
          ],
          el('button', { disabled: index === 0, onclick: () => move(index, -1) }, 'Move up'),
          el(
            'button',
            { disabled: index === draft.steps.length - 1, onclick: () => move(index, 1) },
            'Move down',
          ),
          el(
            'button',
            {
              disabled: draft.steps.length === 1,
              onclick: () => {
                draft.steps.splice(index, 1)
                redraw()
              },
            },
            'Remove',
          ),
          el('button', { onclick: () => insert(index + 1, newMessage(draft.steps)) }, 'Add message below'),
          index < draft.steps.length - 1 &&
            el('button', { onclick: () => insert(index + 1, newBranch(draft.steps)) }, 'Add branch below'),
        ),
      ),
    ),
    errorLine(),
    el(
      'div',
      { className: 'row' },
      el('button', { onclick: () => post('/api/plan', { plan: draft }) }, 'Check again'),
      el(
        'button',
        { className: 'main', onclick: () => post('/api/plan', { plan: draft, approve: true }) },
        'Approve and start',
      ),
    ),
  ]
}

function questionView(question) {
  const text = question.input && el('input', { id: 'answer-text', value: question.input.value })
  return el(
    'section',
    { className: 'card question', role: 'alertdialog', 'aria-label': question.title },
    el('h2', {}, question.title),
    el('p', { className: 'detail' }, question.detail),
    text && field(question.input.label, text),
    el(
      'div',
      { className: 'options' },
      question.options.map(({ id, label, box }, index) =>
        el(
          'button',
          {
            className: id === 'stop' ? 'danger' : '',
            onclick: () =>
              post(
                '/api/answer',
                { number: question.number, option: id, ...(text ? { text: text.value } : {}) },
                'say-error',
              ),
          },
          box && el('span', { className: 'badge' }, String(index + 1)),
          label,
        ),
      ),
    ),
  )
}

const opened = new Set()
const MARKS = { pass: '✓', caution: '!', fail: '✗', 'not-tested': '–' }

function checksOf({ stepId, checks }) {
  if (checks.length === 0) return null
  const passed = checks.filter(({ status }) => status === 'pass').length
  return folding(
    opened,
    stepId,
    { className: 'muted' },
    `${passed} of ${checks.length} checks passed`,
    el(
      'ul',
      { className: 'checks' },
      checks.map(({ status, detail }) => el('li', { className: status }, `${MARKS[status]} ${detail}`)),
    ),
  )
}

function stepList({ plan, records, currentId }) {
  const byId = new Map(records.map(record => [record.stepId, record]))
  return el(
    'ol',
    { className: 'steps' },
    (plan?.steps ?? []).map((step, index) => {
      const record = byId.get(step.id)
      const failed = record?.checks.filter(({ status }) => status === 'fail') ?? []
      const tone =
        record?.outcome === 'NEEDS YOU' || record?.state === 'blocked'
          ? 'bad'
          : ['saved', 'previewed'].includes(record?.state)
            ? 'good'
            : 'muted'
      return el(
        'li',
        step.id === currentId ? { 'aria-current': 'step' } : {},
        el('span', { className: 'muted' }, String(index + 1)),
        el(
          'div',
          {},
          step.name,
          step.origin === 'screen' && el('div', { className: 'muted' }, `Added. ${step.reason ?? ''}`),
          failed.map(({ detail }) => el('div', { className: 'bad' }, detail)),
          record?.repairs.map(text => el('div', { className: 'muted' }, text)),
          record?.note && el('div', { className: 'muted' }, record.note),
          record && checksOf(record),
        ),
        el('span', { className: tone }, record?.outcome ?? STATES[record?.state ?? 'planned']),
      )
    }),
  )
}

const views = {
  procedure: procedureView,
  planning: ({ basis }) => [
    el('h2', {}, basis === 'wish' ? 'Making an outline' : 'Reading the procedure'),
    el('p', { className: 'muted' }, 'This can take a minute.'),
  ],
  plan: planView,
  done: state => [
    el('h2', {}, state.headline),
    state.records.length > 0 && el('p', {}, el('a', { href: `/report?key=${key}` }, 'Open the full report')),
    el('p', { className: 'muted' }, 'The workflow is a draft. Review it in Studio and publish it there.'),
    el('div', { className: 'card' }, stepList({ ...state, currentId: null })),
  ],
}

/** Draws a part only when what it shows has changed, so that nothing jumps while someone reads or types. */
const shown = new Map()
function part(name, data, render) {
  const now = JSON.stringify(data)
  if (shown.get(name) === now) return
  shown.set(name, now)
  render()
}

let lastLine = 0
function drawLines(lines) {
  const list = at('lines')
  const isAtEnd = list.scrollHeight - list.scrollTop - list.clientHeight < 60
  for (const { number, from, text, why, tone } of lines) {
    if (number <= lastLine) continue
    lastLine = number
    list.append(
      el(
        'li',
        { className: [from, tone].filter(Boolean).join(' ') },
        from === 'person' && el('b', {}, 'You: '),
        text,
        why && el('div', { className: 'muted' }, why),
      ),
    )
  }
  if (isAtEnd) list.scrollTop = list.scrollHeight
}

const percent = value => `${value * 100}%`
let pointer = null
function drawMarks({ target, question, drawsPointer }) {
  if (!drawsPointer) return
  const boxes = question ? question.options.map(({ box }) => box) : [target]
  at('marks').replaceChildren(
    ...boxes.flatMap((box, index) => {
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
    }),
    ...(pointer ? [pointer] : []),
  )
}

let isWatching = false
async function watchPicture() {
  if (isWatching) return
  isWatching = true
  const shot = at('shot')
  let after = 0
  while (latest.hasPicture) {
    // Nobody looks at it, and the browser allows only a few open requests for all tabs together.
    if (document.hidden) {
      await new Promise(resolve => document.addEventListener('visibilitychange', resolve, { once: true }))
      continue
    }
    const answer = await fetch(`/picture?key=${key}&after=${after}`).catch(() => null)
    if (!answer?.ok) break
    if (answer.status === 204) continue
    after = Number(answer.headers.get('x-picture'))
    const url = URL.createObjectURL(await answer.blob())
    const before = shot.src
    shot.src = url
    await shot.decode().catch(() => undefined)
    if (before) URL.revokeObjectURL(before)
    shot.hidden = false
    at('no-picture').hidden = true
  }
  isWatching = false
}

/** The keyboard goes to a new question, but never out from under someone who is typing. */
function focusQuestion() {
  const { activeElement } = document
  if (activeElement?.matches('input, textarea') && activeElement.value) return
  at('question').querySelector('input, button')?.focus()
}

function drawLive(state) {
  const { question, plan, records, currentId, mode, understands } = state
  const isHeld = mode === 'paused' || mode === 'person-in-control'
  at('phase').textContent = isHeld ? 'Waiting until you press Continue' : state.phase || 'Starting'
  part('steps', [plan, records, currentId], () => {
    at('steps').replaceChildren(stepList(state))
    at('steps').querySelector('[aria-current]')?.scrollIntoView({ block: 'nearest' })
  })
  part('question', question, () => {
    at('question').replaceChildren(...(question ? [questionView(question)] : []))
    if (question) focusQuestion()
  })
  part('marks', [state.target, question], () => drawMarks(state))
  at('say-help').textContent = understands
    ? 'Such as: use "Partner name" as the wording. Or just: pause, continue, skip, stop.'
    : 'Without an AI, I understand: pause, continue, skip, stop.'
  drawLines(state.lines)
  if (state.hasPicture) void watchPicture()

  part('pause', isHeld, () =>
    at('pause').replaceChildren(isHeld ? 'Continue ' : 'Pause ', el('kbd', {}, 'F8')),
  )
  at('pause').disabled = mode === 'pausing' || mode === 'stopping'
  at('speed').value = state.speed
}

/** Changes to the plan that nobody has sent yet. They survive a reload, and go with this tab. */
const keepDraft = () =>
  sessionStorage.setItem('draft', JSON.stringify({ of: JSON.stringify(latest.plan), draft }))
function draftOf(plan) {
  const kept = JSON.parse(sessionStorage.getItem('draft') ?? 'null')
  sessionStorage.removeItem('draft')
  return kept?.of === JSON.stringify(plan) ? kept.draft : structuredClone(plan)
}
// The last thing a tab is told before it is closed, loaded again or put away by the browser.
document.addEventListener('visibilitychange', () => {
  if (document.hidden && latest?.stage === 'plan') keepDraft()
  else sessionStorage.removeItem('draft')
})

function draw(state, force = false) {
  const isOtherPlan = !draft || state.plan !== latest?.plan
  latest = state
  const { stage, question, mode } = state
  const isLive = stage === 'running'
  const isNew = stage !== shownStage
  if (stage === 'plan' && !force && isOtherPlan) draft = draftOf(state.plan)
  at('live').hidden = !isLive
  main.hidden = isLive
  at('controls').hidden = !['running', 'planning'].includes(stage)
  at('pause').hidden = !isLive
  at('speed').parentElement.hidden = !isLive
  const status = at('mode')
  const says = !isLive ? '' : question && mode === 'running' ? 'I need an answer' : MODES[mode]
  if (status.textContent !== says) status.textContent = says
  status.className = question || ['paused', 'person-in-control'].includes(mode) ? 'warn' : ''
  if (isLive) drawLive(state)
  // Typing in the first form must survive messages that arrive meanwhile.
  else if (stage !== 'procedure' || isNew) main.replaceChildren(...views[stage](state).flat().filter(Boolean))
  // A new part starts at its heading, not where the part before was scrolled to.
  if (isNew) scrollTo(0, 0)
  shownStage = stage
  document.title = question ? `Needs you: ${question.title}` : 'Apty content author'
}

const pause = () => post(at('pause').textContent.startsWith('Continue') ? '/api/resume' : '/api/pause')
const stop = () => post('/api/stop')
at('pause').addEventListener('click', pause)
at('stop').addEventListener('click', stop)
at('speed').addEventListener('change', event => post('/api/speed', { speed: event.target.value }))
document.addEventListener('keydown', event => {
  if (at('controls').hidden) return
  if (event.key === 'F8' && !at('pause').hidden && !at('pause').disabled) void pause()
  else if (event.key === 'F9') void stop()
  else return
  event.preventDefault()
})
at('say').addEventListener('submit', async event => {
  event.preventDefault()
  const said = at('said')
  const text = said.value.trim()
  if (!text) return
  said.value = ''
  await post('/api/say', { text }, 'say-error')
  if (error && !said.value) said.value = text
})

const events = new EventSource(`/api/events?key=${key}`)
// Only what has changed is sent. A new connection starts with all of it.
events.onmessage = event => draw({ ...latest, ...JSON.parse(event.data) })
events.addEventListener('pointer', event => {
  const { x, y } = JSON.parse(event.data)
  pointer ??= el('div', { className: 'pointer' })
  Object.assign(pointer.style, { left: percent(x), top: percent(y) })
  if (!pointer.isConnected) at('marks').append(pointer)
})
events.onerror = () => {
  at('controls').hidden = true
  at('mode').textContent = 'Disconnected'
  document.title = 'Disconnected'
}
