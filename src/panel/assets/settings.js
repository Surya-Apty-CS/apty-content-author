/** The parts of the plan that say how a step looks and behaves, and the cards of branches. */
const { el, field, folding } = await import(`./elements.js${new URL(import.meta.url).search}`)

const HIGHLIGHTS = {
  none: 'None',
  highlight: 'Highlighted',
  blink: 'Blinking',
  focus: 'In focus, the rest is dark',
}
const ADVANCES = {
  auto: 'By the kind of control',
  next: 'With the "Next" button',
  click: 'With the click on the control',
  change: 'When the value changes',
}
const SIDES = ['TOP', 'BOTTOM', 'LEFT', 'RIGHT'].flatMap(side =>
  ['TOP', 'BOTTOM'].includes(side)
    ? [side, `${side}_LEFT`, `${side}_RIGHT`]
    : [side, `${side}_TOP`, `${side}_BOTTOM`],
)
const PLACES = [
  'center',
  'top-left',
  'top-center',
  'top-right',
  'middle-left',
  'middle-right',
  'bottom-left',
  'bottom-center',
  'bottom-right',
]
const OPENS = ['workflow', 'video', 'link', 'image', 'document', 'layout']

const spoken = name => {
  const words = name.toLowerCase().replace(/[-_]/g, ' ')
  return words[0].toUpperCase() + words.slice(1)
}
const choice = (options, value, choose) =>
  el(
    'select',
    { onchange: event => choose(event.target.value) },
    Object.entries(options).map(([id, label]) => el('option', { value: id, selected: id === value }, label)),
  )
const spokenChoice = names => Object.fromEntries(names.map(name => [name, spoken(name)]))
const text = (value, put, more = {}) =>
  el('input', { value: value ?? '', oninput: event => put(event.target.value.trim() || null), ...more })
const number = (value, put, more = {}) =>
  text(value, given => put(given === null ? null : Number(given)), { type: 'number', ...more })
const tick = (label, checked, put) =>
  el(
    'label',
    { className: 'row' },
    el('input', { type: 'checkbox', checked, onchange: event => put(event.target.checked) }),
    label,
  )

function buttonRow(settings, button, redraw) {
  const { buttons } = settings
  return el(
    'div',
    { className: 'grid part' },
    field(
      'Label',
      text(button.label, value => (button.label = value ?? '')),
    ),
    field(
      'Shown as',
      choice({ button: 'Button', link: 'Link' }, button.as, value => (button.as = value)),
    ),
    field(
      'Opens',
      choice(spokenChoice(OPENS), button.opens, value => {
        Object.assign(button, { opens: value, step: null })
        redraw()
      }),
    ),
    field(
      'Its name in Studio',
      text(button.target, value => (button.target = value ?? '')),
    ),
    button.opens === 'workflow' &&
      field(
        'Starts at its step',
        text(button.step, value => (button.step = value)),
      ),
    el(
      'button',
      {
        className: 'low',
        onclick: () => {
          buttons.splice(buttons.indexOf(button), 1)
          redraw()
        },
      },
      'Take it out',
    ),
  )
}

const buttonsOf = (settings, redraw) => [
  settings.buttons.map(button => buttonRow(settings, button, redraw)),
  el(
    'button',
    {
      onclick: () => {
        settings.buttons.push({ label: '', as: 'button', opens: 'video', target: '', step: null })
        redraw()
      },
    },
    'Add a button or link to the balloon',
  ),
]

const startRule = settings =>
  field(
    'Starts by itself by this rule',
    text(settings.startRule, value => (settings.startRule = value)),
  )

function controlSettings(step, redraw) {
  const { settings } = step
  const hasColour = ['highlight', 'blink'].includes(settings.highlight)
  return [
    el(
      'div',
      { className: 'grid' },
      field(
        'Goes on',
        choice(ADVANCES, settings.advance, value => (settings.advance = value)),
      ),
      field(
        'Highlight',
        choice(HIGHLIGHTS, settings.highlight, value => {
          settings.highlight = value
          redraw()
        }),
      ),
      hasColour &&
        field(
          "Colour, in Studio's order",
          choice(
            Object.fromEntries([1, 2, 3, 4, 5].map(at => [at, `Colour ${at}`])),
            String(settings.colour),
            value => (settings.colour = Number(value)),
          ),
        ),
      field(
        'Balloon stands',
        choice(
          { '': 'Where Apty finds room', ...spokenChoice(SIDES) },
          settings.side ?? '',
          value => (settings.side = value || null),
        ),
      ),
      field(
        'Distance in pixels',
        number(settings.distance, value => (settings.distance = value ?? 0)),
      ),
      step.optional &&
        field(
          'Seconds to wait for its control',
          number(settings.wait, value => (settings.wait = value), { min: 1 }),
        ),
      field(
        'Can start here by this rule',
        text(settings.entryRule, value => (settings.entryRule = value)),
      ),
      startRule(settings),
    ),
    el(
      'div',
      { className: 'row' },
      tick('Scroll to the control', settings.scroll, value => (settings.scroll = value)),
      tick('Show the balloon while the control is off the screen', settings.offScreen, value => {
        settings.offScreen = value
      }),
    ),
  ]
}

const messageSettings = ({ settings }) =>
  el(
    'div',
    { className: 'grid' },
    field(
      'Place on the screen',
      choice(spokenChoice(PLACES), settings.place, value => (settings.place = value)),
    ),
    startRule(settings),
  )

const opened = new Set()
/** Everything beyond the words of a step. It stays open or closed while the plan is drawn again. */
export const settingsView = (step, redraw) =>
  folding(
    opened,
    step.id,
    {},
    'How it looks and behaves',
    step.action === 'message' ? messageSettings(step) : controlSettings(step, redraw),
    buttonsOf(step.settings, redraw),
    el(
      'p',
      { className: 'muted' },
      'Rules and content must be in Studio already. This tool uses them by name and never makes or changes any.',
    ),
  )

/** Studio gives a branch neither name nor text, so these only say in the lists here what it does. */
function nameBranch(step, steps) {
  const { rule, to, stepId, workflow } = step.branch
  const target = steps.find(({ id }) => id === stepId)?.name ?? '…'
  const leads =
    to === 'end'
      ? 'ends the workflow'
      : to === 'step'
        ? `goes to "${target}"`
        : `goes to "${workflow ?? '…'}"`
  step.label = rule || 'Branch'
  step.name = `If "${rule}"`.slice(0, 80)
  step.text = `While "${rule}" holds, it ${leads}.`.slice(0, 300)
}

export function branchFields(step, steps, redraw) {
  const { branch } = step
  const later = steps.slice(steps.indexOf(step) + 2).filter(({ action }) => action !== 'branch')
  const put = (changes, isBig = false) => {
    Object.assign(branch, changes)
    nameBranch(step, steps)
    if (isBig) redraw()
  }
  return el(
    'div',
    { className: 'grid' },
    field(
      "While this rule in Studio's library holds",
      text(branch.rule, value => put({ rule: value ?? '' })),
    ),
    field(
      'The workflow',
      choice(
        { step: 'goes to a later step', end: 'ends', workflow: 'goes on in another workflow' },
        branch.to,
        value => put({ to: value, stepId: null, workflow: null, step: null }, true),
      ),
    ),
    branch.to === 'step' &&
      field(
        'Step',
        choice(
          { '': 'Choose', ...Object.fromEntries(later.map(({ id, name }) => [id, name])) },
          branch.stepId ?? '',
          value => put({ stepId: value || null }),
        ),
      ),
    branch.to === 'workflow' &&
      field(
        'Name of the workflow',
        text(branch.workflow, value => put({ workflow: value })),
      ),
    branch.to === 'workflow' &&
      field(
        'Its step to start at',
        text(branch.step, value => put({ step: value })),
      ),
  )
}

const LOOK = {
  advance: 'auto',
  highlight: 'none',
  colour: 1,
  side: null,
  distance: 0,
  scroll: true,
  offScreen: false,
  wait: null,
  entryRule: null,
  startRule: null,
  buttons: [],
  place: 'center',
}
const newStep = (steps, changes) => {
  let number = 1
  while (steps.some(({ id }) => id === `p${number}`)) number++
  return {
    id: `p${number}`,
    source: 'Added while checking the plan',
    origin: 'person',
    kind: null,
    section: null,
    menuPath: [],
    sampleData: null,
    optional: false,
    final: false,
    settings: structuredClone(LOOK),
    ...changes,
  }
}

export const newMessage = steps =>
  newStep(steps, { action: 'message', label: 'Message', name: '', text: '', branch: null })

/** `line` is the line of the procedure this branch is for. */
export function newBranch(steps, line) {
  const branch = { rule: '', to: 'step', stepId: null, workflow: null, step: null }
  const step = newStep(steps, { action: 'branch', branch, ...(line ? { source: line } : {}) })
  nameBranch(step, steps)
  return step
}
