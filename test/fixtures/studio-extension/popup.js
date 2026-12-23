const root = document.getElementById('root')
const W = 'studio-popup-workflow-'
const F = 'studio-popup-tool-form-'
const E = 'studio-popup-element-selection-'
const L = 'studio-popup-content-list-'
const H = 'studio-extension-home-'
const TILES = {
  CLICK_ELEMENT: 'Click element',
  CLICK_NEXT: 'Next button',
  MOUSE_RIGHT_CLICK: 'Right click',
  MOUSEOVER_ELEMENT: 'On Hover',
  CHANGE_ELEMENT: 'Change in element',
  INPUT_ELEMENT: 'Input in element',
}

let config
let screen = 'home'
let application = 'Choose'
let hostTab = null
let connected = false
let listing = []
let query = ''
let flow = null
let dirty = false
let open = null
// The form keeps comparing with what it was opened with, also after a change of tab.
let opened = ''
let tab = 'general'
let menu = null
let editor = null
let reRecording = null
let capturing = null
let preview = null

const el = (tag, props = {}, ...children) => {
  const node = document.createElement(tag)
  for (const [key, value] of Object.entries(props)) {
    if (key.startsWith('on')) node.addEventListener(key.slice(2), value)
    else if (value !== null && value !== undefined && value !== false)
      node.setAttribute(
        key,
        value === true ? '' : config.without && String(value).endsWith(config.without) ? 'renamed' : value,
      )
  }
  node.append(...children.filter(child => child !== null && child !== undefined))
  return node
}
const button = (qa, text, onclick, extra = {}) => el('button', { 'data-qa': qa, onclick, ...extra }, text)
const api = async (method, path, body) => {
  const response = await fetch(`${config.api}/dap/tenant/1/application/1${path}`, {
    method,
    headers: { 'content-type': 'application/json' },
    body: body && JSON.stringify(body),
  })
  return response.ok ? response.json() : Promise.reject(new Error(String(response.status)))
}
const toHost = message => hostTab !== null && chrome.tabs.sendMessage(hostTab, message).catch(() => undefined)
const toggle = (qa, checked, onchange) => {
  const input = el('input', { type: 'checkbox', onchange: event => onchange(event.target.checked) })
  input.checked = checked
  return el('label', { 'data-qa': qa }, input)
}
const change = () => {
  dirty = true
}

const screens = {
  signin: () => [
    button('sign-in', 'Sign in', () => {
      screen = 'home'
      draw()
    }),
  ],
  home: () => [
    el(
      'button',
      {
        role: 'combobox',
        'aria-label': 'Application',
        onclick: () => {
          menu = 'apps'
          draw()
        },
      },
      application,
    ),
    menu === 'apps'
      ? el(
          'div',
          { role: 'listbox' },
          ...['Other application', config.application].map(name =>
            el('div', { role: 'option', onclick: () => chooseApp(name) }, el('span', {}, name)),
          ),
        )
      : null,
    connected ? el('span', { 'data-qa': `${H}connection-status-connected` }, 'Connected') : null,
    el(
      'div',
      { 'data-qa': `${H}content-type-grid` },
      button(`${H}workflow-content-card`, 'Workflow', openList),
    ),
  ],
  list: () => [
    button(`${F}back-button`, 'Back', () => {
      screen = 'home'
      draw()
    }),
    el('h2', { 'data-qa': `${L}title` }, 'Workflow'),
    button(`${L}create-button`, 'New', startNew),
    button(`${L}publish-button`, 'Publish', () => api('PUT', '/publish', {}).catch(() => undefined)),
    (() => {
      const input = el('input', {
        oninput: event => {
          query = event.target.value
          rows()
        },
      })
      input.value = query
      return el('div', { 'data-qa': `${L}search-input` }, input)
    })(),
    el('div', { id: 'rows' }),
  ],
  canvas: () => {
    const items = [el('div', { 'data-qa': `${W}start-node` }, 'Start')]
    flow.steps.forEach((step, index) => {
      items.push(plus(index))
      items.push(
        el(
          'div',
          {
            'data-qa': `${W}step-node`,
            onclick: () => {
              open = index
              opened = JSON.stringify(step)
              tab = 'general'
              screen = 'step'
              draw()
            },
          },
          el('span', { 'data-qa': `${W}step-node-label` }, `${index + 1}. ${step.locales[0].name}`),
          button(`${W}step-node-more-options-button`, '…', event => {
            event.stopPropagation()
            menu = `step-${index}`
            draw()
          }),
          menu === `step-${index}`
            ? el(
                'div',
                { class: 'menu' },
                button(`${W}step-node-re-record-menu-item`, 'Re-record', event => {
                  event.stopPropagation()
                  menu = null
                  reRecording = index
                  toHost({ type: 'pick-once' })
                  draw()
                }),
                button(`${W}step-node-delete-menu-item`, 'Delete', event => {
                  event.stopPropagation()
                  menu = null
                  flow.steps.splice(index, 1)
                  change()
                  draw()
                }),
              )
            : null,
        ),
      )
    })
    items.push(plus(flow.steps.length), el('div', { 'data-qa': `${W}end-node` }, 'End'))
    return [
      button(`${F}back-button`, 'Back', leave),
      el(
        'div',
        { 'data-qa': `${W}flowchart-canvas` },
        toggle(`${W}show-balloons-switch`, false, () => undefined),
        ...items,
      ),
      button(`${W}continue-button`, 'Settings', () => {
        screen = 'settings'
        draw()
      }),
      preview
        ? button(`${W}preview-stop-button`, 'Stop preview', stopPreview)
        : button(`${W}preview-button`, 'Preview', () => {
            menu = 'preview'
            draw()
          }),
      menu === 'preview' ? button(`${W}preview-draft-menu-item`, 'Draft', startPreview) : null,
      menu === 'discard'
        ? el('div', { 'data-qa': 'studio-popup-common-discard-dialog' }, 'Discard changes?')
        : null,
    ]
  },
  settings: () => {
    const name = el('input', {
      'data-qa': `${W}name-input`,
      oninput: event => {
        flow.locales[0].name = event.target.value
        change()
        save.disabled = false
      },
    })
    name.value = flow.locales[0].name
    const save = button(`${W}create-button`, 'Save', saveFlow)
    save.disabled = !dirty
    return [
      button(`${F}back-button`, 'Back', () => {
        screen = 'canvas'
        draw()
      }),
      el('span', { 'data-qa': `${F}title` }, 'Workflow settings'),
      name,
      save,
    ]
  },
  step: () => {
    const step = flow.steps[open]
    const done = button(`${W}step-settings-continue-button`, 'Done', () => {
      screen = 'canvas'
      draw()
    })
    const touched = () => {
      change()
      setTimeout(() => {
        done.disabled = JSON.stringify(step) === opened
      }, 300)
    }
    done.disabled = JSON.stringify(step) === opened
    const name = el('input', {
      'data-qa': `${W}step-settings-name-input`,
      oninput: event => {
        step.locales[0].name = event.target.value
        touched()
      },
    })
    name.value = step.locales[0].name
    const text = el('div', {
      contenteditable: 'true',
      oninput: () => {
        clearTimeout(handingOn)
        handingOn = setTimeout(handOn, 500)
      },
      onblur: () => handOn(),
    })
    let handingOn = null
    const handOn = () => {
      clearTimeout(handingOn)
      if (!text.isConnected) return
      const html = `<p>${text.textContent.replace(/&/g, '&amp;').replace(/</g, '&lt;')}</p>`
      if (html === step.locales[0].contentHTML) return
      step.locales[0].contentHTML = html
      touched()
    }
    text.innerHTML = step.locales[0].contentHTML
    const tiles = Object.entries(TILES).map(([id, label]) =>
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
    const auto = toggle('studio-popup-common-auto-positioning-checkbox', step.autoPosition, on => {
      step.autoPosition = on
      touched()
    })
    const dots = ['TOP', 'BOTTOM', 'LEFT', 'RIGHT'].map(side =>
      el(
        'div',
        {
          role: 'button',
          'aria-label': side,
          'aria-pressed': String(step.toolPosition === side),
          'data-qa': `studio-popup-common-preset-position-dot-${side}`,
          onclick: event => {
            step.toolPosition = side
            for (const dot of event.target.parentNode.children)
              dot.setAttribute('aria-pressed', String(dot === event.target))
            touched()
          },
        },
        '○',
      ),
    )
    const code = el('div', { class: 'cm-content', contenteditable: 'true' })
    code.textContent = step.element.pickedSelector
    return [
      button(`${F}close-button`, 'Close', () => {
        screen = 'canvas'
        draw()
      }),
      done,
      button(`${F}general-tab`, 'General', () => {
        tab = 'general'
        draw()
      }),
      button(`${F}settings-tab`, 'Settings', () => {
        tab = 'settings'
        draw()
      }),
      tab === 'general'
        ? el(
            'div',
            { 'data-qa': `${F}general-panel` },
            name,
            el('div', { id: 'wrapper-workflow-step-studio-popup-rte-1' }, text),
            el('div', { role: 'group', 'aria-label': 'Advance on' }, ...tiles),
            auto,
            el('div', {}, ...dots),
            button(`${E}edit-selector-button`, 'Edit selector', () => {
              editor = true
              draw()
            }),
          )
        : el(
            'div',
            { 'data-qa': `${F}settings-panel` },
            toggle(`${W}optional-step-checkbox`, step.enableOptional, on => {
              step.enableOptional = on
              touched()
            }),
          ),
      editor
        ? el(
            'div',
            { 'data-qa': `${E}selector-editor-popup` },
            code,
            button(`${E}back-to-settings-button`, 'Back', () => {
              editor = null
              step.element.pickedSelector = code.textContent
              change()
              draw()
              root.querySelector(`[data-qa="${W}step-settings-continue-button"]`).disabled = false
            }),
          )
        : null,
    ]
  },
}
const plus = index =>
  el(
    'div',
    {},
    button(`${W}edge-plus-button`, '+', () => {
      menu = `plus-${index}`
      draw()
    }),
    menu === `plus-${index}`
      ? button(`${W}add-step-menu-item`, 'Add steps', () => {
          menu = null
          capture()
        })
      : null,
  )
const draw = () => root.replaceChildren(...screens[screen]().filter(Boolean)) || (screen === 'list' && rows())
const rows = () =>
  document
    .getElementById('rows')
    .replaceChildren(
      ...listing
        .filter(item => item.name.includes(query))
        .map(item =>
          el(
            'div',
            { 'data-qa': `${L}row`, onclick: () => openFlow(item.id) },
            el('div', {}, item.name),
            el('div', {}, 'Draft'),
          ),
        ),
    )

async function chooseApp(name) {
  application = name
  menu = null
  draw()
  if (name !== config.application) return
  hostTab = (await chrome.tabs.create({ url: config.url })).id
  if (config.opensTwice) await chrome.tabs.create({ url: config.url, active: false })
}
async function openList() {
  listing = await api('GET', '/workflow/content/items')
  query = ''
  screen = 'list'
  draw()
}
async function openFlow(id) {
  flow = await api('GET', `/workflow/${id}`)
  dirty = false
  screen = 'canvas'
  draw()
}
function leave() {
  if (dirty) {
    menu = 'discard'
    draw()
  } else openList()
}
function startNew() {
  flow = { locales: [{ name: '' }], steps: [] }
  dirty = true
  screen = 'canvas'
  draw()
  capture()
}
function capture() {
  capturing = 'capturing'
  draw()
  toHost({ type: 'mode', mode: capturing, multiple: true })
}
async function saveFlow() {
  flow.steps.forEach((step, index) => {
    step.order = index + 1
  })
  await new Promise(resolve => setTimeout(resolve, config.saveDelay ?? 300))
  if (config.losesTriggers)
    flow.steps.forEach(step => {
      step.advanceOn = ['CLICK_NEXT']
    })
  flow = await api(flow.id ? 'PUT' : 'POST', flow.id ? `/workflow/${flow.id}` : '/workflow', flow)
  if (config.losesTriggers)
    flow.steps.forEach(step => {
      step.advanceOn = ['CLICK_NEXT']
    })
  dirty = false
  draw()
}
const showStep = () => {
  const step = flow.steps[preview.index]
  return step
    ? toHost({
        type: 'show',
        step,
        workflow: flow.locales[0].name,
        last: preview.index === flow.steps.length - 1,
        run: preview.run,
      })
    : stopPreview()
}
function startPreview() {
  menu = null
  preview = { index: 0, run: Date.now() }
  draw()
  showStep()
}
function stopPreview() {
  preview = null
  toHost({ type: 'hide' })
  draw()
}

// A press beside an open menu closes it, as Studio's menus do.
document.addEventListener('mousedown', event => {
  if (!menu || event.target.closest('button, [role]')) return
  menu = null
  draw()
})
// Studio works with the tab in front. When another one comes forward, a preview is over.
chrome.tabs.onActivated.addListener(async ({ tabId }) => {
  if (!preview || tabId === hostTab) return
  // A tab that has only just opened has no address yet, and one can be gone again already.
  const { url } = await chrome.tabs.get(tabId).catch(() => ({}))
  if (!url?.startsWith('chrome-extension:')) stopPreview()
})
chrome.runtime.onMessage.addListener((message, sender) => {
  if (sender.tab?.id !== hostTab) return
  if (message.type === 'hello') {
    if (!connected) {
      connected = true
      if (screen === 'home') draw()
    }
    if (capturing && message.top) toHost({ type: 'mode', mode: capturing })
    if (preview) showStep()
  }
  if (message.type === 'mode') {
    capturing = message.mode
    if (!capturing) draw()
    else toHost({ type: 'mode', mode: capturing })
  }
  if (message.type === 'picked') {
    if (reRecording !== null) {
      flow.steps[reRecording].element = message.element
      reRecording = null
    } else if (capturing === 'capturing') {
      capturing = 'paused'
      toHost({ type: 'mode', mode: 'paused' })
      flow.steps.push({
        id: crypto.randomUUID(),
        order: flow.steps.length + 1,
        stepType: 'ATTACHED',
        advanceOn: ['CLICK_NEXT'],
        enableOptional: false,
        autoPosition: true,
        toolPosition: 'BOTTOM',
        locales: [{ name: message.label || 'Step', contentHTML: '<p>Click here</p>' }],
        element: message.element,
      })
    } else return
    change()
    draw()
  }
  if (message.type === 'advance' && preview && message.order === preview.index + 1) {
    preview.index++
    toHost({ type: 'hide' })
    showStep()
  }
})
fetch(chrome.runtime.getURL('config.json'))
  .then(answer => answer.json())
  .then(found => {
    config = found
    screen = config.signedOut ? 'signin' : 'home'
    draw()
  })
