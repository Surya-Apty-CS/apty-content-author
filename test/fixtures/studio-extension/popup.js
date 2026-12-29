// The screens themselves. The form of a step is in step-form.js, and what opens over them is in panels.js.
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
let account = 0
let application = 'No applications'
let loading = false
let hostTab = null
let connected = false
let listing = []
let query = ''
let flow = null
let dirty = false
let settling = null
let open = null
let balloons = false
let menu = null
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
const toHost = message =>
  hostTab !== null &&
  chrome.tabs.sendMessage(hostTab, { ...message, pickHold: config.pickHold }).catch(() => undefined)
const toggle = (qa, checked, onchange) => {
  const input = el('input', { type: 'checkbox', onchange: event => onchange(event.target.checked) })
  input.checked = checked
  return el('label', { 'data-qa': qa }, input)
}
const change = () => {
  clearTimeout(settling)
  dirty = true
}

const show = what => {
  menu = what
  draw()
}
/** The names of the applications in each account. */
const accounts = () => config.accounts ?? [['Other application', config.application]]
/** Each choice has to be confirmed. */
const choices = (names, action) =>
  el(
    'div',
    { role: 'listbox' },
    // As in Studio, the search box counts as an option, and all its text is one invisible character.
    el(
      'div',
      { role: 'option' },
      el('span', {}, '\u200b'),
      el('input', { placeholder: 'Search by name...' }),
    ),
    ...names.map((name, index) =>
      el(
        'div',
        { role: 'option', onclick: () => show(action(index, name)) },
        el('div', {}, name.slice(0, 1)),
        el('div', {}, name),
      ),
    ),
  )

const screens = {
  signin: () => [
    button('sign-in', 'Log in', async () => {
      // The page to sign in on is a tab like any other, and it stays open.
      await chrome.tabs.create({ url: config.url.replace('127.0.0.1', 'other.localhost') })
      setTimeout(goHome, 1_500)
    }),
    el('div', { 'data-qa': 'studio-popup-common-login-logo' }, 'Apty'),
  ],
  home: () => [
    el(
      'button',
      {
        role: 'combobox',
        'aria-label': 'Application',
        // Whatever Studio opens on top hides the rest from assistive technology.
        'aria-hidden': menu ? 'true' : null,
        onclick: () => show('apps'),
      },
      application,
    ),
    menu === 'apps' ? choices(accounts()[account], (_, name) => () => chooseApp(name)) : null,
    connected ? el('span', { 'data-qa': `${H}connection-status-connected` }, 'Connected') : null,
    el('button', { 'aria-label': 'Account', onclick: () => show('accounts') }, 'JE'),
    menu === 'accounts'
      ? choices(
          accounts().map((_, index) => `Account ${index + 1}`),
          index => () => chooseAccount(index),
        )
      : null,
    typeof menu === 'function'
      ? el('div', { role: 'dialog' }, 'Any unsaved changes will be lost.', button('switch', 'Switch', menu))
      : null,
    loading
      ? null
      : el(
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
          // The old rows stay until the answer is there.
          clearTimeout(searching)
          searching = setTimeout(() => screen === 'list' && rows(), 400)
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
      if (step.stepType === 'SPLIT') {
        items.push(
          button(`${W}split-node-diamond`, `Split ${index + 1}`, () => {
            side = { kind: 'branch-rules', step, at: 'assistant' }
            draw()
          }),
        )
        return
      }
      items.push(
        el(
          'div',
          {
            'data-qa': `${W}step-node`,
            onclick: () => openForm(index),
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
                  ask(() => {
                    flow.steps.splice(index, 1)
                    change()
                  })
                }),
              )
            : null,
          balloons && step.stepType === 'FLOATING'
            ? el(
                'div',
                { id: `wrapper-floating-step-rte-${step.id}`, onclick: event => event.stopPropagation() },
                textOf(step),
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
        { 'data-qa': `${W}flowchart-canvas`, onwheel: moveDrawing, onscroll: undoScroll },
        el('div', { id: 'drawing' }, ...items),
      ),
      el(
        'div',
        { id: 'over-drawing' },
        toggle(`${W}show-balloons-switch`, balloons, on => {
          balloons = on
          draw()
        }),
      ),
      // In a wide window, what is open beside the drawing is a branch, or else the settings of the workflow.
      ...(config.narrow
        ? [
            button(`${W}continue-button`, 'Settings', () => {
              screen = 'settings'
              draw()
            }),
          ]
        : side
          ? []
          : workflowSettings()),
      preview
        ? Object.assign(button(`${W}preview-stop-button`, 'Stop preview', stopPreview), {
            disabled: preview.isEnding === true,
          })
        : flow.id
          ? button(`${W}preview-button`, 'Preview', () => {
              menu = 'preview'
              draw()
            })
          : null,
      menu === 'preview' ? button(`${W}preview-draft-menu-item`, 'Draft', startPreview) : null,
      menu === 'discard'
        ? el(
            'div',
            { 'data-qa': 'studio-popup-common-discard-dialog' },
            'Discard changes?',
            button('studio-popup-common-discard-dialog-confirm-btn', 'Yes', () => {
              menu = null
              return openList()
            }),
            button('studio-popup-common-discard-dialog-cancel-btn', 'No', () => show(null)),
          )
        : null,
    ]
  },
  settings: () => [
    button(`${F}back-button`, 'Back', () => {
      screen = 'canvas'
      draw()
    }),
    ...workflowSettings(),
  ],
  step: stepForm,
}
const workflowSettings = () => {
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
  return [el('span', { 'data-qa': `${F}title` }, 'Workflow settings'), name, save]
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
      ? el(
          'div',
          { class: 'menu' },
          button(`${W}add-step-menu-item`, 'Add steps', () => {
            menu = null
            capture()
          }),
          button(`${W}add-floating-step-menu-item`, 'Add floating step', () => {
            menu = null
            draw()
            // It takes a picture of the window first.
            setTimeout(() => {
              insert(index, {
                stepType: 'FLOATING',
                popupPosition: null,
                locales: [{ name: 'Floating Step', contentHTML: '<p>Write here</p>' }],
              })
              openForm(index, true)
            }, 200)
          }),
          button(`${W}add-split-menu-item`, 'Add split', () => {
            menu = null
            const step = insert(index, {
              stepType: 'SPLIT',
              splitStep: { ruleId: null, waitForSplit: 5, flowId: null, stepId: null },
              locales: [{ name: `Step ${index + 1}`, contentHTML: '' }],
            })
            openBranch(step)
          }),
        )
      : null,
  )
/** What every new step has in Studio. */
const newStep = given => {
  const id = crypto.randomUUID()
  return {
    id,
    sourceId: `source ${id}`,
    advanceOn: ['CLICK_NEXT'],
    enableOptional: false,
    optionalTimeOut: null,
    enableEntryPoint: false,
    entryPointRuleId: null,
    autoTriggerRuleId: null,
    scrollToElement: true,
    showWhenOutsideViewPort: false,
    autoPosition: true,
    toolPosition: 'BOTTOM',
    distance: 0,
    highlightType: 'NONE',
    highlightColor: 'COLOR_1',
    ctas: [],
    ...given,
  }
}
const insert = (index, given) => {
  const step = newStep(given)
  flow.steps.splice(index, 0, step)
  change()
  return step
}
// As in Studio, the drawing is moved by the wheel only, and what lies at its top edge is under a bar.
let moved = 0
let shownSteps = 0
const placeDrawing = (to = moved) => {
  const drawing = document.getElementById('drawing')
  if (!drawing) return
  const room = drawing.parentElement.clientHeight - drawing.offsetHeight - 40
  moved = Math.min(40, Math.max(room, to))
  drawing.style.transform = `translateY(${moved}px)`
}
const moveDrawing = event => placeDrawing(moved - event.deltaY / 2)
const undoScroll = event => event.currentTarget.scrollTo(0, 0)
/** A step that was added is chosen, and Studio brings the chosen one into sight. */
const followNewStep = () => {
  if (screen !== 'canvas') return
  placeDrawing(flow.steps.length > shownSteps ? -Infinity : moved)
  shownSteps = flow.steps.length
  // An open menu lies over everything in Studio, and is never cut off.
  const open = document.querySelector('#drawing .menu')?.getBoundingClientRect()
  const { bottom } = document.getElementById('drawing').parentElement.getBoundingClientRect()
  if (open && open.bottom > bottom) {
    moved -= open.bottom - bottom
    document.getElementById('drawing').style.transform = `translateY(${moved}px)`
  }
}
const draw = () => {
  root.replaceChildren(...[...screens[screen](), ...panels()].filter(Boolean))
  if (screen === 'list') rows()
  followNewStep()
}
let searching = 0
const rows = () => {
  const found = listing
    .filter(item => item.name.includes(query))
    .map(item =>
      el(
        'div',
        { 'data-qa': `${L}row`, onclick: () => openFlow(item.id) },
        el('div', {}, item.name),
        el('div', {}, 'Draft'),
      ),
    )
  const none = el('div', { 'data-qa': `${L}empty-state` }, 'No matching results found.')
  document.getElementById('rows').replaceChildren(...(found.length > 0 ? found : [none]))
}

/** Like Studio: it always has an application, starts with the first one, and opens the tab of each. */
function goHome() {
  screen = 'home'
  return chooseApp(accounts()[account][0])
}
async function chooseAccount(index) {
  account = index
  application = 'No applications'
  connected = false
  loading = true
  show(null)
  await new Promise(resolve => setTimeout(resolve, 500))
  await goHome()
}
async function chooseApp(name) {
  application = name
  connected = false
  hostTab = null
  loading = true
  show(null)
  const isWanted = name === config.application
  // Studio loads the application first, and only then opens its tab.
  const about = new URLSearchParams({ name, code: (isWanted && config.type) || 'GENERIC' })
  await fetch(`${config.api}/dap/tenant/1/application/${crypto.randomUUID()}?${about}`)
  // Another application has another page, and another host than a run may use.
  const url = new URL(isWanted ? config.url : '/office?wait=1500', config.url)
  if (!isWanted) url.hostname = 'other.localhost'
  const openSecond = () => chrome.tabs.create({ url: config.url, active: false })
  if (isWanted && config.opensTwice === 'before') await openSecond()
  hostTab = (await chrome.tabs.create({ url: url.href })).id
  if (isWanted && config.opensTwice === 'after') await openSecond()
  loading = false
  draw()
}
async function openList() {
  listing = await api('GET', '/workflow/content/items')
  query = ''
  screen = 'list'
  draw()
}
async function openFlow(id) {
  balloons = false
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
/** It stays until somebody closes it, and says no more than that. */
function showFailure() {
  const card = el(
    'div',
    {},
    el('span', { 'data-qa': 'studio-snackbar-alert-title' }, 'Failed to save Workflow'),
    button('studio-snackbar-alert-close-button', 'x', () => card.remove()),
  )
  document.body.append(card)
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
  const answer = await api(
    flow.id ? 'PUT' : 'POST',
    flow.id ? `/workflow/${flow.id}` : '/workflow',
    flow,
  ).catch(() => null)
  if (!answer) return showFailure()
  // Only now does the answer take the place of what is on the screen, whatever has changed there meanwhile.
  await new Promise(resolve => setTimeout(resolve, 150))
  flow = answer
  if (config.losesTriggers)
    flow.steps.forEach(step => {
      step.advanceOn = ['CLICK_NEXT']
    })
  draw()
  // Studio compares only after a pause. Then it draws anew, and a menu between two steps is gone.
  clearTimeout(settling)
  settling = setTimeout(() => {
    dirty = false
    if (menu?.startsWith?.('plus-')) menu = null
    if (screen !== 'list' && screen !== 'home') draw()
  }, 300)
}
const otherStep = stepId =>
  newStep({
    stepType: 'FLOATING',
    order: 1,
    locales: [{ name: stepId.slice(6), contentHTML: '<p>Other</p>' }],
  })
const showStep = () => {
  const step = flow.steps[preview.index]
  if (step?.stepType === 'SPLIT') {
    const { ruleId, endWorkflow, stepId } = step.splitStep
    const run = preview.run
    // Whether a rule holds takes the player a moment to find out.
    setTimeout(() => {
      if (preview?.run !== run) return
      const holds = (config.holds ?? []).some(name => `id of ${name}` === ruleId)
      if (!holds) preview.index++
      else if (endWorkflow) preview.index = flow.steps.length
      else {
        const target = flow.steps.findIndex(({ sourceId }) => sourceId === stepId)
        if (target === -1)
          return toHost({ type: 'show', step: otherStep(stepId), workflow: 'Other', last: true, run })
        preview.index = target
      }
      showStep()
    }, 300)
    return
  }
  return step
    ? toHost({
        type: 'show',
        step,
        workflow: flow.locales[0].name,
        last: preview.index === flow.steps.length - 1,
        run: preview.run,
        frameDelay: config.frameDelay ?? 500,
      })
    : endPreview()
}
/** After its last step a preview goes by itself, and the button to stop it goes a moment later than the balloon. */
function endPreview() {
  const ending = preview
  ending.isEnding = true
  toHost({ type: 'hide' })
  draw()
  setTimeout(() => preview === ending && stopPreview(), 400)
}
async function startPreview() {
  menu = null
  // Studio plays what is stored, so it saves first.
  if (dirty) await saveFlow()
  // A preview does not ask whether the rule of an entry point holds.
  const entry = flow.steps.findLastIndex(({ enableEntryPoint }) => enableEntryPoint)
  preview = { index: Math.max(0, entry), run: Date.now() }
  draw()
  showStep()
}
function stopPreview() {
  preview = null
  toHost({ type: 'hide' })
  draw()
}

// Studio can draw anew at any moment. Here it does so right before the first press on every kind of entry.
const lost = new Set()
document.addEventListener('pointerover', event => {
  const entry = event.target.closest('[data-qa$="-menu-item"], [role="menuitem"]')
  const name = entry?.dataset.qa ?? entry?.textContent
  if (!config.losesMenu || !entry || lost.has(name)) return
  lost.add(name)
  menu = null
  draw()
})
// A press beside an open menu closes it, as Studio's menus do.
document.addEventListener('mousedown', event => {
  if (!menu || event.target.closest('button, [role]')) return
  menu = null
  draw()
})
document.addEventListener('keydown', event => {
  if (event.key !== 'Escape' || (!menu && !list)) return
  menu = null
  list = null
  draw()
})
// Studio works with the tab in front. When another one comes forward, a preview is over.
chrome.tabs.onActivated.addListener(async ({ tabId }) => {
  if (hostTab === null || tabId === hostTab) return
  // A tab that has only just opened has no address yet, and one can be gone again already.
  const { url } = await chrome.tabs.get(tabId).catch(() => ({}))
  if (preview) {
    if (!url?.startsWith('chrome-extension:')) stopPreview()
  } else if (!capturing && url?.startsWith(new URL(config.url).origin)) hostTab = tabId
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
      insert(flow.steps.length, {
        stepType: 'ATTACHED',
        locales: [{ name: message.label || 'Step', contentHTML: '<p>Click here</p>' }],
        element: message.element,
      })
    } else return
    change()
    draw()
  }
  if (message.type === 'advance' && preview && message.order === preview.index + 1) {
    // Apty can still be busy with the step before, and then shows the same step once more.
    const isMissed = config.missesPress === message.order && (config.missesAlways || !lost.has('press'))
    if (isMissed) lost.add('press')
    else preview.index++
    toHost({ type: 'hide' })
    showStep()
  }
})
fetch(chrome.runtime.getURL('config.json'))
  .then(answer => answer.json())
  .then(found => {
    config = found
    if (!config.signedOut) return goHome()
    screen = 'signin'
    draw()
  })
