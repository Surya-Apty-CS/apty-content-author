/** The panel beside the flow: everything about one step, in the two parts Studio has as well. */
import type { Plan, PlanProblem, PlanStep } from '../../core/plan.js'
import type {
  Advance,
  BalloonButton,
  BalloonSide,
  Highlight,
  Launch,
  Place,
  Settings,
} from '../../core/settings.js'
import {
  button,
  choice,
  el,
  field,
  iconButton,
  notice,
  numberBox,
  tabPanel,
  tabs,
  textArea,
  textBox,
  toggle,
} from './dom.js'
import { nameBranch, sourceOf } from './draft.js'
import { ACTIONS } from './flow.js'

const HIGHLIGHTS: Record<Highlight, string> = {
  none: 'None',
  highlight: 'Highlighted',
  blink: 'Blinking',
  focus: 'In focus, the rest is dark',
}
const ADVANCES: Record<Advance, string> = {
  auto: 'By the kind of control',
  next: 'With the "Next" button',
  click: 'With the click on the control',
  change: 'When the value changes',
}
const SIDES: Record<BalloonSide, string> = {
  TOP: 'Top',
  TOP_LEFT: 'Top left',
  TOP_RIGHT: 'Top right',
  BOTTOM: 'Bottom',
  BOTTOM_LEFT: 'Bottom left',
  BOTTOM_RIGHT: 'Bottom right',
  LEFT: 'Left',
  LEFT_TOP: 'Left top',
  LEFT_BOTTOM: 'Left bottom',
  RIGHT: 'Right',
  RIGHT_TOP: 'Right top',
  RIGHT_BOTTOM: 'Right bottom',
}
const PLACES: Record<Place, string> = {
  center: 'Center',
  'top-left': 'Top left',
  'top-center': 'Top center',
  'top-right': 'Top right',
  'middle-left': 'Middle left',
  'middle-right': 'Middle right',
  'bottom-left': 'Bottom left',
  'bottom-center': 'Bottom center',
  'bottom-right': 'Bottom right',
}
const OPENS: Record<Launch, string> = {
  workflow: 'Workflow',
  video: 'Video',
  link: 'Link',
  image: 'Image',
  document: 'Document',
  layout: 'Layout',
}
const COLOURS = { 1: 'Colour 1', 2: 'Colour 2', 3: 'Colour 3', 4: 'Colour 4', 5: 'Colour 5' }
const LONGEST_TEXT = 300

export type EditorTab = 'general' | 'settings'
export interface EditorOptions {
  draft: Plan
  step: PlanStep
  procedure: string
  problems: PlanProblem[]
  tab: EditorTab
  show: (tab: EditorTab) => void
  /** Something was typed. The editor itself can stay as it is. */
  typed: () => void
  /** Something was chosen that changes which fields there are. */
  redraw: () => void
  move: (by: -1 | 1) => void
  remove: () => void
}

function general({ step, typed, redraw }: EditorOptions): HTMLElement[] {
  const hasControl = step.action !== 'message'
  const words = Object.fromEntries(
    Object.entries(ACTIONS)
      .filter(([id]) => id !== 'branch')
      .map(([id, [label]]) => [id, label]),
  )
  const proposed = step.proposedData
  const count = el('span', {}, String(LONGEST_TEXT - step.text.length))
  return [
    field(
      'Action',
      choice(words, step.action, value => {
        step.action = value as PlanStep['action']
        redraw()
      }),
    ),
    ...(hasControl
      ? [
          field(
            'Control on the screen',
            textBox(step.label, value => {
              step.label = value ?? ''
              typed()
            }),
          ),
          field(
            'Sample value',
            textBox(step.sampleData, value => {
              step.sampleData = value
              typed()
            }),
          ),
          ...(proposed && !step.sampleData
            ? [
                el(
                  'div',
                  { className: 'proposed' },
                  el('span', {}, 'Proposed: ', el('b', {}, proposed)),
                  button(
                    'Use it',
                    () => {
                      step.sampleData = proposed
                      redraw()
                    },
                    { look: 'text' },
                  ),
                ),
              ]
            : []),
        ]
      : []),
    field(
      'Step name',
      textBox(
        step.name,
        value => {
          step.name = value ?? ''
          typed()
        },
        { maxLength: 80 },
      ),
    ),
    field(
      'What the user reads',
      textArea(
        step.text,
        value => {
          step.text = value.trim()
          count.textContent = String(LONGEST_TEXT - value.length)
          typed()
        },
        { rows: 3, maxLength: LONGEST_TEXT },
      ),
      [count, ' characters left'],
    ),
    ...(hasControl
      ? [
          el(
            'fieldset',
            {},
            el('legend', {}, 'If several controls have this name'),
            field(
              'Panel or group',
              textBox(step.section, value => {
                step.section = value
                typed()
              }),
            ),
            field(
              'Menu path',
              textBox(
                step.menuPath.join(' > '),
                value => {
                  step.menuPath = (value ?? '')
                    .split('>')
                    .map(part => part.trim())
                    .filter(Boolean)
                  typed()
                },
                { placeholder: 'Common > Master Data' },
              ),
            ),
          ),
          toggle('Never press it', step.final, value => {
            step.final = value
            redraw()
          }),
          toggle('Optional step', step.optional, value => {
            step.optional = value
            redraw()
          }),
        ]
      : []),
  ]
}

function balloonButton(
  settings: Settings,
  one: BalloonButton,
  { typed, redraw }: EditorOptions,
): HTMLElement {
  return el(
    'div',
    { className: 'balloon-button' },
    field(
      'Label',
      textBox(one.label, value => {
        one.label = value ?? ''
        typed()
      }),
    ),
    field(
      'Shown as',
      choice({ button: 'Button', link: 'Link' }, one.as, value => {
        one.as = value
        typed()
      }),
    ),
    field(
      'Opens',
      choice(OPENS, one.opens, value => {
        Object.assign(one, { opens: value, step: null })
        redraw()
      }),
    ),
    field(
      'Its name in Studio',
      textBox(one.target, value => {
        one.target = value ?? ''
        typed()
      }),
    ),
    one.opens === 'workflow' &&
      field(
        'Starts at its step',
        textBox(one.step, value => {
          one.step = value
          typed()
        }),
      ),
    button(
      'Remove this button',
      () => {
        settings.buttons.splice(settings.buttons.indexOf(one), 1)
        redraw()
      },
      { look: 'text', icon: 'trash' },
    ),
  )
}

function look(options: EditorOptions): HTMLElement[] {
  const { step, typed, redraw } = options
  const { settings } = step
  const put =
    <K extends keyof Settings>(name: K, then = typed) =>
    (value: Settings[K]) => {
      settings[name] = value
      then()
    }
  const isMessage = step.action === 'message'
  const hasColour = settings.highlight === 'highlight' || settings.highlight === 'blink'
  const forControl = [
    field(
      'Goes on',
      choice(ADVANCES, settings.advance, put('advance')),
      'By kind: buttons, links and menus go on with the click, fields with "Next".',
    ),
    field('Highlight', choice(HIGHLIGHTS, settings.highlight, put('highlight', redraw))),
    hasColour &&
      field(
        "Colour, in Studio's order",
        choice(COLOURS, String(settings.colour) as '1', value => put('colour')(Number(value))),
      ),
    field(
      'Balloon stands',
      choice({ '': 'Where Apty finds room', ...SIDES }, settings.side ?? '', value =>
        put('side')(value === '' ? null : value),
      ),
    ),
    field(
      'Distance in pixels',
      numberBox(settings.distance, value => put('distance')(value ?? 0)),
    ),
    step.optional &&
      field('Seconds to wait for its control', numberBox(settings.wait, put('wait'), { min: '1' })),
    toggle('Scroll to the control', settings.scroll, put('scroll')),
    toggle('Show the balloon while the control is off the screen', settings.offScreen, put('offScreen')),
  ]
  return [
    ...(isMessage
      ? [field('Place on the screen', choice(PLACES, settings.place, put('place')))]
      : forControl),
    el(
      'fieldset',
      {},
      el('legend', {}, 'Rules in Studio'),
      !isMessage && field('Can start here by this rule', textBox(settings.entryRule, put('entryRule'))),
      field('Starts by itself by this rule', textBox(settings.startRule, put('startRule'))),
    ),
    el(
      'fieldset',
      {},
      el('legend', {}, 'Buttons in the balloon'),
      settings.buttons.map(one => balloonButton(settings, one, options)),
      button(
        'Add a button or link to the balloon',
        () => {
          settings.buttons.push({ label: '', as: 'button', opens: 'video', target: '', step: null })
          redraw()
        },
        { look: 'text', icon: 'plus' },
      ),
    ),
    el(
      'p',
      { className: 'hint' },
      'Rules and content must be in Studio already. This tool only uses them by name.',
    ),
  ].filter((node): node is HTMLElement => node !== false)
}

function branchFields({ draft, step, typed, redraw }: EditorOptions): HTMLElement[] {
  const { branch } = step
  if (!branch) return []
  const later = draft.steps
    .slice(draft.steps.indexOf(step) + 2)
    .filter(({ action }) => action !== 'branch')
    .map(({ id, name }) => [id, name] as const)
  const put = (changes: Partial<typeof branch>, then = typed) => {
    Object.assign(branch, changes)
    nameBranch(step, draft)
    then()
  }
  return [
    field(
      "While this rule in Studio's library holds",
      textBox(branch.rule, value => put({ rule: value ?? '' })),
    ),
    field(
      'The workflow',
      choice(
        { step: 'goes to a later step', end: 'ends', workflow: 'goes on in another workflow' },
        branch.to,
        value => put({ to: value, stepId: null, workflow: null, step: null }, redraw),
      ),
    ),
    ...(branch.to === 'step'
      ? [
          field(
            'Step',
            choice<string>({ '': 'Choose', ...Object.fromEntries(later) }, branch.stepId ?? '', value =>
              put({ stepId: value || null }),
            ),
          ),
        ]
      : []),
    ...(branch.to === 'workflow'
      ? [
          field(
            'Name of the workflow',
            textBox(branch.workflow, value => put({ workflow: value })),
          ),
          field(
            'Its step to start at',
            textBox(branch.step, value => put({ step: value })),
          ),
        ]
      : []),
    el('p', { className: 'hint' }, 'While the rule does not hold, the next step follows.'),
  ]
}

export function stepEditor(options: EditorOptions): HTMLElement {
  const { draft, step, procedure, problems, tab, show, move, remove } = options
  const index = draft.steps.indexOf(step)
  const isBranch = step.action === 'branch'
  return el(
    'section',
    { className: 'editor-content', 'aria-label': `Step ${index + 1}` },
    el(
      'header',
      { className: 'editor-head' },
      el('h2', {}, `Step ${index + 1}`),
      iconButton('arrowUp', 'Move up', () => move(-1), { disabled: index === 0 }),
      iconButton('arrowDown', 'Move down', () => move(1), { disabled: index === draft.steps.length - 1 }),
      iconButton('trash', 'Remove', remove, { disabled: draft.steps.length === 1 }),
    ),
    !isBranch && tabs(`Step ${index + 1}`, { general: 'General', settings: 'Settings' }, tab, show),
    el(
      'div',
      { className: 'editor-body' },
      problems.map(({ problem, blocking }) => notice(blocking ? 'bad' : 'warn', problem)),
      el('blockquote', {}, sourceOf(step, procedure)),
      isBranch
        ? branchFields(options)
        : tabPanel(tab, ...(tab === 'general' ? general(options) : look(options))),
    ),
  )
}
