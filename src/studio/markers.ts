/** Studio 5.x marks its controls with `data-qa`. All of the names this tool relies on are here. */
const popup = (name: string) => `studio-popup-${name}`
const workflow = (name: string) => popup(`workflow-${name}`)
const element = (name: string) => popup(`element-selection-${name}`)
const form = (name: string) => popup(`tool-form-${name}`)
const recording = (name: string) => `studio-recording-${name}`

export const MARKERS = {
  home: {
    grid: 'studio-extension-home-content-type-grid',
    workflowCard: 'studio-extension-home-workflow-content-card',
    connected: 'studio-extension-home-connection-status-connected',
    launchHost: 'studio-extension-home-host-disconnected-launch-button',
  },
  list: {
    title: popup('content-list-title'),
    create: popup('content-list-create-button'),
    row: popup('content-list-row'),
    search: popup('content-list-search-input'),
    count: popup('content-list-item-count'),
    empty: popup('content-list-empty-state'),
  },
  capture: {
    pill: recording('recording-pill'),
    status: recording('recording-status'),
    record: recording('record-button'),
    pause: recording('pause-recording-button'),
    resume: recording('resume-recording-button'),
    stop: recording('stop-recording-button'),
    multiple: recording('capture-multiple-switch'),
  },
  playback: {
    balloon: recording('step-balloon'),
    next: recording('step-balloon-next-button'),
    done: recording('step-balloon-done-button'),
    stepName: 'data-apty-workflow-step',
  },
  workflow: {
    settings: workflow('continue-button'),
    name: workflow('name-input'),
    save: workflow('create-button'),
    canvas: workflow('flowchart-canvas'),
    balloons: workflow('show-balloons-switch'),
    plus: workflow('edge-plus-button'),
    addSteps: workflow('add-step-menu-item'),
    step: workflow('step-node'),
    stepLabel: workflow('step-node-label'),
    stepMore: workflow('step-node-more-options-button'),
    stepReRecord: workflow('step-node-re-record-menu-item'),
    stepDelete: workflow('step-node-delete-menu-item'),
    stepName: workflow('step-settings-name-input'),
    stepDone: workflow('step-settings-continue-button'),
    optional: workflow('optional-step-checkbox'),
    preview: workflow('preview-button'),
    previewDraft: workflow('preview-draft-menu-item'),
    previewStop: workflow('preview-stop-button'),
  },
  element: {
    status: element('status-indicator'),
    edit: element('edit-selector-button'),
    editor: element('selector-editor-popup'),
    back: element('back-to-settings-button'),
  },
  position: {
    auto: popup('common-auto-positioning-checkbox'),
    dot: (side: string) => popup(`common-preset-position-dot-${side}`),
  },
  form: {
    title: form('title'),
    close: form('close-button'),
    back: form('back-button'),
    generalTab: form('general-tab'),
    generalPanel: form('general-panel'),
    settingsTab: form('settings-tab'),
    settingsPanel: form('settings-panel'),
  },
  common: {
    discard: popup('common-discard-dialog'),
    discardYes: popup('common-discard-dialog-confirm-btn'),
    snackbar: 'studio-snackbar-alert',
    snackbarClose: 'studio-snackbar-alert-close-button',
    signInAgain: 'studio-session-ended-sign-in-button',
  },
} as const

export const CAPTURING = 'Capturing...'
export const PAUSED = 'Paused'
export const TRIGGER_LABELS = {
  CLICK_ELEMENT: 'Click element',
  CLICK_NEXT: 'Next button',
  MOUSE_RIGHT_CLICK: 'Right click',
  MOUSEOVER_ELEMENT: 'On Hover',
  CHANGE_ELEMENT: 'Change in element',
} as const
export const HIDE_BALLOON = 'hide-workflow-step'
export const STEP_TEXT = '[id^="wrapper-workflow-step-studio-popup-rte-"]'
export const PREVIEW_KEYS = ['apty_studio_workflow_preview_run', 'apty_studio_workflow_preview_bundle']
export const BROKEN_STEP = /^workflow-recovery\[.*\]-step\[(\d+)\]$/
