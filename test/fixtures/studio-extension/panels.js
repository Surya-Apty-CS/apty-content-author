// What Studio opens over or beside its screens: lists, the rule library, extra buttons, branches, questions.
const P = 'studio-popup-common-'
const C = 'studio-popup-cta-'
const RULES = ['User is an approver', 'User is new', 'Page is open']
/** Shown in grey: it is there and cannot be chosen. */
const LOCKED = ['Unfinished film']
const CONTENTS = {
  Video: ['How to approve', ...LOCKED],
  Link: ['Intranet page'],
  Image: ['Overview picture'],
  Document: ['Approval guide'],
  Layout: ['Welcome'],
}
const OTHERS = [{ id: 'other', name: 'Reject an invoice', steps: ['Open the list', 'Reject it'] }]
const LAUNCHES = {
  Workflow: 'WORKFLOW_STEP',
  Video: 'VIDEO',
  Link: 'URL',
  Image: 'IMAGE',
  Document: 'DOCUMENT',
  Layout: 'POPUP',
  'Custom script': 'CUSTOM_SCRIPT',
}
const rules = () => config.rules ?? RULES
const idOf = name => `id of ${name}`
const nameOf = id => id?.slice('id of '.length)

/** An open question, the library or panel beside the form, and the list that is open. */
let question = null
let side = null
let list = null
let wantedInList = ''

const ask = yes => {
  question = yes
  draw()
}
const choice = (name, all, value, choose) => {
  // What belongs in the lists of a button arrives a moment after its form.
  const options = name.startsWith('launch-action') && !side.isLoaded ? [] : all
  const base = `${P}${name}-single-select-menu`
  const isOpen = list === name
  const search = el('input', {
    oninput: event => {
      wantedInList = event.target.value
      const at = event.target.selectionStart
      draw()
      const field = document.querySelector(`[data-qa="${base}-search-field"] input`)
      field.focus()
      field.setSelectionRange(at, at)
    },
  })
  search.value = wantedInList
  return el(
    'div',
    {},
    button(`${base}-dropdown`, value || 'Choose', () => {
      list = isOpen ? null : name
      wantedInList = ''
      draw()
    }),
    isOpen
      ? el(
          'div',
          { role: 'listbox' },
          el('div', { 'data-qa': `${base}-search-field` }, search),
          ...options
            .filter(option => option.toLowerCase().includes(wantedInList.toLowerCase()))
            .map(option =>
              el(
                'div',
                {
                  role: 'option',
                  'aria-disabled': LOCKED.includes(option) ? 'true' : null,
                  'data-qa': `${base}-option-${option}`,
                  onclick: () => {
                    if (LOCKED.includes(option)) return
                    list = null
                    choose(option)
                    draw()
                  },
                },
                option,
              ),
            ),
        )
      : null,
  )
}

const ruleCards = (use, close) => {
  const cards = el('div', {})
  const show = found =>
    cards.replaceChildren(
      ...(found.length > 0
        ? found.map(name => {
            const actions = el(
              'div',
              { hidden: true },
              button('rule-library-edit-rule-button', 'Edit', () => {
                config.touchedRule = name
              }),
              button('rule-library-use-rule-button', 'Use', () => {
                close()
                use(name)
                draw()
              }),
            )
            return el(
              'div',
              {
                'data-qa': 'rule-library-rule-card',
                onmouseenter: () => {
                  actions.removeAttribute('hidden')
                  // The list can load once more just after the pointer has come, and the rule stands elsewhere then.
                  if (!config.losesCard) return
                  config.losesCard = false
                  setTimeout(() => {
                    cards.replaceChildren()
                    cards.style.paddingTop = '400px'
                    setTimeout(() => show(found), 150)
                  })
                },
              },
              el('h6', {}, name),
              actions,
            )
          })
        : [el('div', { 'data-qa': 'rule-library-empty-state' }, 'No rules')]),
    )
  let typing = null
  const search = el('input', {
    oninput: event => {
      clearTimeout(typing)
      typing = setTimeout(() => {
        // Nothing is shown while the server looks.
        cards.replaceChildren()
        const wanted = event.target.value.toLowerCase()
        setTimeout(() => show(rules().filter(name => name.toLowerCase().includes(wanted))), 150)
      }, 300)
    },
  })
  show(rules())
  return [el('div', { 'data-qa': 'rule-library-search-input' }, search), cards]
}

const ruleSection = (name, id, use) => {
  const has = Boolean(id)
  return el(
    'section',
    { 'data-qa': `rule-editor-${name}-section` },
    has
      ? el(
          'div',
          {},
          el('span', {}, nameOf(id)),
          button('rule-editor-edit-rule-button', 'Edit', () => undefined),
          button('rule-editor-remove-rule-button', 'Remove', () => {
            use(null)
            draw()
          }),
        )
      : button(`rule-editor-${name}-library-button`, 'Library', () => {
          side = { kind: 'library', use }
          draw()
        }),
  )
}

// Links stand above buttons, whatever their order.
const actionsOf = step => [
  ...step.ctas.filter(({ displayAs }) => displayAs === 'LINK'),
  ...step.ctas.filter(({ displayAs }) => displayAs === 'BUTTON'),
]
const buttonRows = step => {
  const isFull = step.ctas.filter(({ displayAs }) => displayAs === 'BUTTON').length >= 3
  return el(
    'section',
    {},
    ...actionsOf(step).map(action =>
      el(
        'div',
        { 'data-qa': `${C}list-item` },
        el('span', {}, action.locales[0].label),
        el(
          'button',
          {
            'aria-label': `Actions for ${action.locales[0].label}`,
            onclick: () => {
              menu = `action-${action.id}`
              draw()
            },
          },
          '…',
        ),
        menu === `action-${action.id}`
          ? el(
              'div',
              { class: 'menu', role: 'menu' },
              el('div', { role: 'menuitem' }, 'Edit'),
              el(
                'div',
                {
                  role: 'menuitem',
                  onclick: () => {
                    menu = null
                    step.ctas = step.ctas.filter(({ id }) => id !== action.id)
                    touch()
                  },
                },
                'Remove',
              ),
            )
          : null,
      ),
    ),
    button(`${C}add-button`, 'Add', () => {
      setTimeout(() => {
        if (side?.kind !== 'button') return
        side.isLoaded = true
        draw()
      }, config.listDelay ?? 600)
      side = {
        kind: 'button',
        step,
        as: isFull ? 'LINK' : 'BUTTON',
        label: '',
        opens: '',
        target: '',
        at: '',
      }
      draw()
    }),
  )
}

const buttonForm = form => {
  const flows = config.others ?? OTHERS
  const other = flows.find(({ name }) => name === form.target)
  const label = el('input', {
    oninput: event => {
      form.label = event.target.value
      done.disabled = !isDone()
    },
  })
  label.value = form.label
  const isDone = () => form.label && form.target && (form.opens !== 'Workflow' || form.at)
  const done = button(`${C}done-button`, 'Done', () => {
    form.step.ctas = [
      ...form.step.ctas,
      {
        id: crypto.randomUUID(),
        launcherType: LAUNCHES[form.opens],
        displayAs: form.as,
        order: form.step.ctas.length + 1,
        locales: [{ locale: 'EN', label: form.label }],
        target: { toolId: idOf(form.target), ...(form.at ? { stepId: idOf(form.at) } : {}) },
      },
    ]
    side = null
    touch()
  })
  done.disabled = !isDone()
  const as = (qa, value) =>
    button(
      `${C}display-as-${qa}`,
      value,
      () => {
        form.as = value
        draw()
      },
      { 'aria-pressed': String(form.as === value) },
    )
  return el(
    'aside',
    { 'data-qa': `${C}drawer` },
    as('link', 'LINK'),
    as('button', 'BUTTON'),
    el('div', { 'data-qa': `${C}label-input` }, label),
    el(
      'div',
      { role: 'group', 'aria-label': 'Launch action' },
      ...Object.keys(LAUNCHES).map(name =>
        el(
          'button',
          {
            'aria-label': name,
            onclick: () => {
              Object.assign(form, { opens: name, target: '', at: '' })
              draw()
            },
          },
          name,
        ),
      ),
    ),
    form.opens === 'Workflow'
      ? choice(
          'launch-action-workflow',
          flows.map(({ name }) => name),
          form.target,
          name => {
            Object.assign(form, { target: name, at: '' })
          },
        )
      : null,
    form.opens === 'Workflow' && other
      ? choice('launch-action-step', other.steps, form.at, name => {
          form.at = name
        })
      : null,
    form.opens === 'Layout'
      ? choice('launch-action-popup', CONTENTS.Layout, form.target, name => {
          form.target = name
        })
      : null,
    ['Video', 'Link', 'Image', 'Document'].includes(form.opens)
      ? choice('launch-action-knowledge-content', CONTENTS[form.opens], form.target, name => {
          form.target = name
        })
      : null,
    button('cancel', 'Cancel', () => {
      side = null
      list = null
      draw()
    }),
    done,
  )
}

const openBranch = step => {
  const { splitStep: split } = step
  const target = flow.steps.find(({ sourceId }) => sourceId === split.stepId)
  side = {
    kind: 'branch',
    step,
    outcome: split.endWorkflow
      ? 'End this path'
      : target
        ? 'Jump to step'
        : split.flowId
          ? 'Open workflow'
          : '',
    workflow: target ? '' : (nameOf(split.flowId) ?? ''),
    at: target ? target.locales[0].name : (nameOf(split.stepId) ?? ''),
  }
  draw()
}
const branchForm = form => {
  const { step } = form
  const flows = config.others ?? OTHERS
  const other = flows.find(({ name }) => name === form.workflow)
  const isDone =
    form.outcome === 'End this path' ||
    (form.outcome === 'Jump to step' && form.at) ||
    (form.outcome === 'Open workflow' && form.workflow && form.at)
  const close = () => {
    side = null
    list = null
    draw()
  }
  const done = button(`${W}branch-target-done-button`, 'Done', () => {
    const own = flow.steps.find(({ locales }) => locales[0].name === form.at)
    step.splitStep = {
      ...step.splitStep,
      endWorkflow: form.outcome === 'End this path',
      flowId: form.outcome === 'Open workflow' ? idOf(form.workflow) : 'this',
      stepId: form.outcome === 'Open workflow' ? idOf(form.at) : (own?.sourceId ?? null),
    }
    change()
    close()
  })
  done.disabled = !isDone
  return el(
    'aside',
    { 'data-qa': `${W}branch-target-panel` },
    choice(
      `branch-outcome-${step.id}`,
      ['Jump to step', 'Open workflow', 'End this path'],
      form.outcome,
      outcome => Object.assign(form, { outcome, workflow: '', at: '' }),
    ),
    form.outcome === 'Open workflow'
      ? choice(
          `branch-workflow-${step.id}`,
          flows.map(({ name }) => name),
          form.workflow,
          name => Object.assign(form, { workflow: name, at: '' }),
        )
      : null,
    form.outcome === 'Jump to step' || other
      ? choice(
          `branch-step-${step.id}`,
          other ? other.steps : flow.steps.map(({ locales }) => locales[0].name),
          form.at,
          name => Object.assign(form, { at: name }),
        )
      : null,
    button(`${W}delete-split-button`, 'Delete split', () =>
      ask(() => {
        flow.steps.splice(flow.steps.indexOf(step), 1)
        change()
        close()
      }),
    ),
    button('cancel', 'Cancel', close),
    done,
  )
}

const branchRules = ({ step, at }) => {
  // However the rule is left, the form of the branch comes up after it.
  const close = () => openBranch(step)
  const tab = (qa, name) =>
    button(`rule-panel-${qa}-tab`, name, () => {
      side.at = qa
      draw()
    })
  return el(
    'aside',
    { 'data-qa': 'rule-panel-panel' },
    button('rule-panel-close-button', 'Close', close),
    tab('assistant', 'Assistant'),
    tab('builder', 'Builder'),
    tab('library', 'Library'),
    at === 'library'
      ? el(
          'div',
          { 'data-qa': 'rule-panel-library-panel' },
          ...ruleCards(name => {
            step.splitStep.ruleId = idOf(name)
            change()
          }, close),
        )
      : null,
  )
}

/** While it slides shut, a panel still lies over the form and takes every press. */
const slideShut = () => {
  const shade = el('div', { style: 'position:fixed;inset:0;z-index:9' })
  document.body.append(shade)
  setTimeout(() => shade.remove(), 250)
}

const panels = () => [
  side?.kind === 'library'
    ? el(
        'aside',
        { 'data-qa': 'rule-library-panel' },
        button('rule-library-close-button', 'Close', () => {
          side = null
          slideShut()
          draw()
        }),
        ...ruleCards(side.use, () => {
          side = null
          slideShut()
        }),
      )
    : null,
  side?.kind === 'button' ? buttonForm(side) : null,
  side?.kind === 'branch' ? branchForm(side) : null,
  side?.kind === 'branch-rules' ? branchRules(side) : null,
  question
    ? el(
        'dialog',
        { open: true, 'data-qa': 'studio-delete-confirmation-modal' },
        'Are you sure?',
        button('studio-delete-confirmation-modal-cancel-button', 'Cancel', () => ask(null)),
        button('studio-delete-confirmation-modal-confirm-button', 'Delete', () => {
          const yes = question
          question = null
          yes()
          draw()
        }),
      )
    : null,
]
