const { key } = document.body.dataset
const main = document.getElementById('main')
const stop = document.getElementById('stop')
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
]
let draft = null
let shownStage = null
let error = ''

const el = (tag, props = {}, ...children) => {
  const node = document.createElement(tag)
  for (const [name, value] of Object.entries(props)) {
    if (name.startsWith('on')) node.addEventListener(name.slice(2), value)
    else if (name in node) node[name] = value
    else node.setAttribute(name, value)
  }
  node.append(...children.flat().filter(child => child !== null && child !== undefined && child !== false))
  return node
}

async function post(path, body = {}) {
  const answer = await fetch(`${path}?key=${key}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  })
  error = answer.ok ? '' : await answer.text()
  const place = document.getElementById('error')
  if (place) place.textContent = error
}

const errorLine = () => el('p', { id: 'error', className: 'bad', role: 'alert' }, error)

function procedureView() {
  const text = el('textarea', { className: 'long', id: 'procedure' })
  return [
    el('h2', {}, 'Paste the procedure'),
    el(
      'p',
      { className: 'muted' },
      'One task, step by step, with a made-up sample value for every field. The text is sent to the AI you chose in the settings.',
    ),
    el(
      'div',
      { className: 'card' },
      el('label', { htmlFor: 'procedure' }, 'Procedure'),
      text,
      errorLine(),
      el(
        'button',
        { className: 'main', onclick: () => post('/api/procedure', { text: text.value }) },
        'Make the plan',
      ),
    ),
  ]
}

const field = (label, control, wide) => el('label', wide ? { className: 'wide' } : {}, label, control)
const input = (step, name) =>
  el('input', {
    value: step[name] ?? '',
    oninput: event => {
      step[name] = event.target.value || (['name', 'text', 'label'].includes(name) ? '' : null)
    },
  })
const tick = (step, name, label) =>
  el(
    'label',
    { className: 'row' },
    el('input', {
      type: 'checkbox',
      checked: step[name],
      onchange: event => {
        step[name] = event.target.checked
      },
    }),
    label,
  )

function planView(state) {
  const problemsOf = id =>
    state.problems
      .filter(problem => problem.stepId === id)
      .map(({ problem, blocking }) => el('p', { className: blocking ? 'bad' : 'warn' }, problem))
  const redraw = () => draw(state, true)
  const move = (index, by) => {
    const [step] = draft.steps.splice(index, 1)
    draft.steps.splice(index + by, 0, step)
    redraw()
  }
  return [
    el('h2', {}, 'Check the plan'),
    el('p', { className: 'muted' }, 'Nothing happens in the application until you approve it.'),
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
    ),
    draft.steps.map((step, index) =>
      el(
        'section',
        { className: 'card', 'aria-label': `Step ${index + 1}` },
        el('p', { className: 'source' }, `${index + 1}. ${step.source}`),
        el(
          'div',
          { className: 'grid' },
          field(
            'Action',
            el(
              'select',
              {
                onchange: event => {
                  step.action = event.target.value
                },
              },
              ACTIONS.map(action =>
                el('option', { value: action, selected: action === step.action }, action),
              ),
            ),
          ),
          field('Control on the screen', input(step, 'label')),
          field('Sample value', input(step, 'sampleData')),
          field('Panel or group', input(step, 'section')),
          field(
            'Menu path',
            el('input', {
              value: step.menuPath.join(' > '),
              oninput: event => {
                step.menuPath = event.target.value
                  .split('>')
                  .map(part => part.trim())
                  .filter(Boolean)
              },
            }),
          ),
          field('Step name', input(step, 'name')),
          field('What the user reads', input(step, 'text'), true),
        ),
        problemsOf(step.id),
        el(
          'div',
          { className: 'row' },
          tick(step, 'final', 'Never press it'),
          tick(step, 'optional', 'Optional'),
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

function questionView({ question }) {
  if (!question) return null
  return el(
    'section',
    { className: 'card question', role: 'alertdialog', 'aria-label': question.title },
    el('h2', {}, question.title),
    el('p', { className: 'detail' }, question.detail),
    el(
      'div',
      { className: 'options' },
      question.options.map(({ id, label }) =>
        el(
          'button',
          {
            className: id === 'stop' ? 'danger' : '',
            onclick: () => post('/api/answer', { number: question.number, option: id }),
          },
          label,
        ),
      ),
    ),
  )
}

function stepList(state) {
  const records = new Map(state.records.map(record => [record.stepId, record]))
  return el(
    'ol',
    { className: 'steps' },
    (state.plan?.steps ?? []).map((step, index) => {
      const record = records.get(step.id)
      const failed = record?.checks.filter(({ status }) => status === 'fail') ?? []
      const tone =
        record?.outcome === 'NEEDS YOU' || record?.state === 'blocked'
          ? 'bad'
          : ['saved', 'previewed'].includes(record?.state)
            ? 'good'
            : 'muted'
      return el(
        'li',
        {},
        el('span', { className: 'muted' }, String(index + 1)),
        el(
          'div',
          {},
          step.name,
          failed.map(({ detail }) => el('div', { className: 'bad' }, detail)),
          record?.repairs.map(text => el('div', { className: 'muted' }, text)),
          record?.note && el('div', { className: 'muted' }, record.note),
        ),
        el('span', { className: tone }, record?.outcome ?? STATES[record?.state ?? 'planned']),
      )
    }),
  )
}

const messages = state =>
  state.messages.length > 0 &&
  el(
    'div',
    { className: 'card' },
    state.messages.slice(-3).map(text => el('p', {}, text)),
  )

const views = {
  procedure: procedureView,
  planning: () => [
    el('h2', {}, 'Reading the procedure'),
    el('p', { className: 'muted' }, 'This can take a minute.'),
  ],
  plan: planView,
  running: state => [
    questionView(state),
    el('h2', {}, state.phase || 'Starting'),
    messages(state),
    el('div', { className: 'card' }, stepList(state)),
  ],
  done: state => [
    el('h2', {}, state.headline),
    state.records.length > 0 && el('p', {}, el('a', { href: `/report?key=${key}` }, 'Open the full report')),
    el('p', { className: 'muted' }, 'The workflow is a draft. Review it in Studio and publish it there.'),
    messages(state),
    el('div', { className: 'card' }, stepList(state)),
  ],
}

function draw(state, force = false) {
  if (state.stage === 'plan' && !force) draft = structuredClone(state.plan)
  // Typing in the first form must survive messages that arrive meanwhile.
  if (state.stage === 'procedure' && shownStage === 'procedure') return
  const asked = document.querySelector('.question')?.getAttribute('aria-label')
  shownStage = state.stage
  stop.hidden = !['running', 'planning'].includes(state.stage)
  main.replaceChildren(...views[state.stage](state).flat().filter(Boolean))
  document.title = state.question ? `Needs you: ${state.question.title}` : 'Apty content author'
  if (state.question && state.question.title !== asked) main.querySelector('.question button')?.focus()
}

stop.addEventListener('click', () => post('/api/stop'))
const events = new EventSource(`/api/events?key=${key}`)
events.onmessage = event => draw(JSON.parse(event.data))
events.onerror = () => {
  stop.hidden = true
  document.title = 'Disconnected'
}
