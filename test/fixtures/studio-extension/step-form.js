// The form of a step or of a message.
let tab = 'general'
let editor = null
// The form keeps comparing with what it was opened with, also after a change of tab.
let opened = ''
let isNew = false
let handingOn = null

const SIDES = ['TOP', 'BOTTOM', 'LEFT', 'RIGHT'].flatMap(one =>
  one === 'TOP' || one === 'BOTTOM'
    ? [`${one}_LEFT`, one, `${one}_RIGHT`]
    : [`${one}_TOP`, one, `${one}_BOTTOM`],
)
const CELLS = ['top', 'middle', 'bottom'].flatMap((row, y) =>
  ['left', 'center', 'right'].map((column, x) => ({
    name: row === 'middle' && column === 'center' ? 'center' : `${row}-${column}`,
    at: { x: x * 50, y: y * 50 },
  })),
)
const HIGHLIGHTS = { Highlight: 'HIGHLIGHT_ELEMENT', Blink: 'BLINK_ELEMENT', Focus: 'FOCUS_ELEMENT' }

const openForm = (index, fresh = false) => {
  open = index
  opened = fresh ? '' : JSON.stringify(flow.steps[index])
  isNew = fresh
  tab = 'general'
  editor = null
  screen = 'step'
  draw()
}
const isUnchanged = () => JSON.stringify(flow.steps[open]) === opened
const doneButton = () => document.querySelector(`[data-qa="${W}step-settings-continue-button"]`)
/** A change in the form. "Done" follows a moment later. */
const touched = () => {
  change()
  setTimeout(() => {
    const done = doneButton()
    if (done) done.disabled = isUnchanged()
  }, 300)
}
/** The same, where the form itself looks different afterwards. */
const touch = () => {
  touched()
  draw()
}

const number = (qa, value, onset) => {
  const set = () => {
    onset(input.value === '' ? null : Number(input.value))
    touched()
  }
  const input = el('input', { 'data-qa': qa, type: 'text', onblur: set })
  input.value = value ?? ''
  return input
}

const textOf = step => {
  const text = el('div', {
    contenteditable: 'true',
    oninput: () => {
      clearTimeout(handingOn)
      handingOn = setTimeout(handOn, 500)
    },
    onblur: () => handOn(),
  })
  const handOn = () => {
    clearTimeout(handingOn)
    if (!text.isConnected) return
    const html = `<p>${text.textContent.replace(/&/g, '&amp;').replace(/</g, '&lt;')}</p>`
    if (html === step.locales[0].contentHTML) return
    step.locales[0].contentHTML = html
    touched()
  }
  text.innerHTML = step.locales[0].contentHTML
  return text
}

const nameInput = step => {
  const name = el('input', {
    'data-qa': `${W}step-settings-name-input`,
    oninput: event => {
      step.locales[0].name = event.target.value
      touched()
    },
  })
  name.value = step.locales[0].name
  return name
}

const highlightOf = step => {
  const on = step.highlightType !== 'NONE'
  const isFocus = step.highlightType === 'FOCUS_ELEMENT'
  const colour = button(
    `${W}highlight-color-button`,
    'Colour',
    () => {
      menu = 'colours'
      draw()
    },
    { 'data-value': step.highlightColor, disabled: isFocus },
  )
  return el(
    'section',
    {},
    toggle(`${W}highlight-toggle`, on, wanted => {
      step.highlightType = wanted ? 'HIGHLIGHT_ELEMENT' : 'NONE'
      touch()
    }),
    ...(on
      ? Object.entries(HIGHLIGHTS).map(([label, type]) => {
          const radio = el('input', {
            type: 'radio',
            'aria-label': label,
            onchange: () => {
              step.highlightType = type
              touch()
            },
          })
          radio.checked = step.highlightType === type
          return radio
        })
      : []),
    on ? colour : null,
    menu === 'colours'
      ? el(
          'div',
          { class: 'menu' },
          ...[1, 2, 3, 4, 5].map(at =>
            button(`${W}highlight-color-option-color-${at}`, `Colour ${at}`, () => {
              menu = null
              step.highlightColor = `COLOR_${at}`
              touch()
            }),
          ),
        )
      : null,
  )
}

const tilesOf = step =>
  Object.entries(TILES).map(([id, label]) =>
    el(
      'button',
      {
        'aria-label': label,
        'aria-pressed': String(step.advanceOn.includes(id)),
        onclick: event => {
          const on = step.advanceOn.includes(id)
          if (on && step.advanceOn.length === 1) return
          step.advanceOn = on ? step.advanceOn.filter(other => other !== id) : [...step.advanceOn, id]
          event.target.setAttribute('aria-pressed', String(!on))
          touched()
        },
      },
      label,
    ),
  )

const pressable = (qa, isOn, onclick) =>
  el('div', { role: 'button', 'aria-pressed': String(isOn), 'data-qa': qa, onclick, class: 'dot' }, '○')

const attachedGeneral = step => [
  el('div', { id: 'wrapper-workflow-step-studio-popup-rte-1' }, textOf(step)),
  el('div', { role: 'group', 'aria-label': 'Advance on' }, ...tilesOf(step)),
  highlightOf(step),
  toggle(`${P}auto-positioning-checkbox`, step.autoPosition, on => {
    step.autoPosition = on
    touched()
  }),
  el(
    'div',
    {},
    ...SIDES.map(side =>
      pressable(
        `${P}preset-position-dot-${side.toLowerCase().replace('_', '-')}`,
        step.toolPosition === side,
        () => {
          step.toolPosition = side
          touch()
        },
      ),
    ),
  ),
  number(`${P}distance-input`, step.distance, value => {
    step.distance = value ?? 0
  }),
  button(`${E}edit-selector-button`, 'Edit selector', () => {
    editor = true
    draw()
  }),
]
const messageGeneral = step => [
  el(
    'div',
    {},
    ...CELLS.map(({ name, at }) => {
      const now = step.popupPosition ?? { x: 50, y: 50 }
      return pressable(`${P}placement-preset-cell-${name}`, now.x === at.x && now.y === at.y, () => {
        step.popupPosition = at
        touch()
      })
    }),
  ),
]
const attachedSettings = step => [
  toggle(`${W}optional-step-checkbox`, step.enableOptional, on => {
    step.enableOptional = on
    if (!on) step.optionalTimeOut = null
    touch()
  }),
  step.enableOptional
    ? number(`${W}step-settings-optional-timeout-input`, step.optionalTimeOut, value => {
        step.optionalTimeOut = value
      })
    : null,
  toggle(`${W}mark-as-entry-point-checkbox`, step.enableEntryPoint, on => {
    step.enableEntryPoint = on
    if (!on) step.entryPointRuleId = null
    touch()
  }),
  step.enableEntryPoint
    ? ruleSection('entry-point', step.entryPointRuleId, name => {
        step.entryPointRuleId = name && `id of ${name}`
        touched()
      })
    : null,
  toggle(`${W}step-auto-scroll-checkbox`, step.scrollToElement, on => {
    step.scrollToElement = on
    touched()
  }),
  toggle(`${W}display-outside-viewport-checkbox`, step.showWhenOutsideViewPort, on => {
    step.showWhenOutsideViewPort = on
    touched()
  }),
]

const stepForm = () => {
  const step = flow.steps[open]
  const isMessage = step.stepType === 'FLOATING'
  const leave = () => {
    screen = 'canvas'
    menu = null
    draw()
  }
  const done = button(`${W}step-settings-continue-button`, 'Done', () => {
    // Studio does not take an entry point without its rule.
    if (!step.enableEntryPoint || step.entryPointRuleId) leave()
  })
  done.disabled = isUnchanged()
  const hasFrames =
    Boolean(step.element?.iframesPath.length) && localStorage.getItem('apty-dom-hierarchy') === 'true'
  const code = el('div', { class: 'cm-content', contenteditable: 'true' })
  code.textContent = step.element?.pickedSelector ?? ''
  const frames = el('div', {})
  const opener = el('button', {
    'aria-label': 'Expand DOM hierarchy',
    onclick: () => {
      opener.setAttribute('aria-label', 'Collapse DOM hierarchy')
      frames.replaceChildren(
        ...step.element.iframesPath.map((name, level) => {
          const field = el('textarea', {
            'aria-label': `iFrame selector ${level + 1}`,
            oninput: () => {
              step.element.iframesPath[level] = field.value
              touched()
            },
          })
          field.value = name
          return field
        }),
      )
    },
  })
  const toTab = name => () => {
    tab = name
    draw()
  }
  return [
    button(`${F}close-button`, 'Close', () => {
      if (isNew) flow.steps.splice(open, 1)
      else flow.steps[open] = JSON.parse(opened)
      leave()
    }),
    done,
    button(`${F}general-tab`, 'General', toTab('general')),
    button(`${F}settings-tab`, 'Settings', toTab('settings')),
    tab === 'general'
      ? el(
          'div',
          { 'data-qa': `${F}general-panel` },
          nameInput(step),
          ...(isMessage ? messageGeneral(step) : attachedGeneral(step)),
          buttonRows(step),
        )
      : el(
          'div',
          { 'data-qa': `${F}settings-panel` },
          ...(isMessage ? [] : attachedSettings(step)),
          ruleSection('auto-trigger', step.autoTriggerRuleId, name => {
            step.autoTriggerRuleId = name && `id of ${name}`
            touched()
          }),
        ),
    editor
      ? el(
          'div',
          { 'data-qa': `${E}selector-editor-popup` },
          code,
          ...(hasFrames ? [opener, frames] : []),
          button(`${E}back-to-settings-button`, 'Back', () => {
            editor = null
            step.element.pickedSelector = code.textContent
            touch()
          }),
        )
      : null,
  ]
}
