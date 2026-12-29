/** Studio 5.x marks its controls with `data-qa`. All of the names this tool relies on are here. */
const popup = (name: string) => `studio-popup-${name}`
const workflow = (name: string) => popup(`workflow-${name}`)
const element = (name: string) => popup(`element-selection-${name}`)
const form = (name: string) => popup(`tool-form-${name}`)
const recording = (name: string) => `studio-recording-${name}`
/** Studio writes every marker in small letters with hyphens, also where it puts a value like TOP_LEFT into one. */
const spelled = (value: string) => value.toLowerCase().replaceAll('_', '-')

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
    empty: popup('content-list-empty-state'),
  },
  capture: {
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
    message: recording('floating-step-balloon'),
    layout: recording('floating-step-layout'),
    highlight: recording('workflow-step-highlight'),
    focus: recording('workflow-step-focus'),
  },
  workflow: {
    settings: workflow('continue-button'),
    name: workflow('name-input'),
    save: workflow('create-button'),
    canvas: workflow('flowchart-canvas'),
    balloons: workflow('show-balloons-switch'),
    plus: workflow('edge-plus-button'),
    addSteps: workflow('add-step-menu-item'),
    addMessage: workflow('add-floating-step-menu-item'),
    addBranch: workflow('add-split-menu-item'),
    step: workflow('step-node'),
    stepLabel: workflow('step-node-label'),
    stepMore: workflow('step-node-more-options-button'),
    stepReRecord: workflow('step-node-re-record-menu-item'),
    stepDelete: workflow('step-node-delete-menu-item'),
    stepName: workflow('step-settings-name-input'),
    stepDone: workflow('step-settings-continue-button'),
    optional: workflow('optional-step-checkbox'),
    wait: workflow('step-settings-optional-timeout-input'),
    entryPoint: workflow('mark-as-entry-point-checkbox'),
    scroll: workflow('step-auto-scroll-checkbox'),
    offScreen: workflow('display-outside-viewport-checkbox'),
    highlight: workflow('highlight-toggle'),
    colour: workflow('highlight-color-button'),
    branch: workflow('split-node-diamond'),
    branchPanel: workflow('branch-target-panel'),
    branchDone: workflow('branch-target-done-button'),
    branchDelete: workflow('delete-split-button'),
    preview: workflow('preview-button'),
    previewDraft: workflow('preview-draft-menu-item'),
    previewStop: workflow('preview-stop-button'),
  },
  element: {
    edit: element('edit-selector-button'),
    editor: element('selector-editor-popup'),
    back: element('back-to-settings-button'),
  },
  position: {
    auto: popup('common-auto-positioning-checkbox'),
    dot: (side: string) => popup(`common-preset-position-dot-${spelled(side)}`),
    preset: popup('common-position-mode-option-preset'),
    distance: popup('common-distance-input'),
    place: (place: string) => popup(`common-placement-preset-cell-${place}`),
  },
  rule: {
    entrySection: 'rule-editor-entry-point-section',
    entryLibrary: 'rule-editor-entry-point-library-button',
    startSection: 'rule-editor-auto-trigger-section',
    startLibrary: 'rule-editor-auto-trigger-library-button',
    remove: 'rule-editor-remove-rule-button',
    library: 'rule-library-panel',
    libraryClose: 'rule-library-close-button',
    search: 'rule-library-search-input',
    card: 'rule-library-rule-card',
    use: 'rule-library-use-rule-button',
    empty: 'rule-library-empty-state',
    panel: 'rule-panel-panel',
    panelClose: 'rule-panel-close-button',
    panelLibraryTab: 'rule-panel-library-tab',
  },
  button: {
    add: popup('cta-add-button'),
    drawer: popup('cta-drawer'),
    asLink: popup('cta-display-as-link'),
    asButton: popup('cta-display-as-button'),
    label: popup('cta-label-input'),
    done: popup('cta-done-button'),
    item: popup('cta-list-item'),
  },
  form: {
    close: form('close-button'),
    back: form('back-button'),
    generalTab: form('general-tab'),
    generalPanel: form('general-panel'),
    settingsTab: form('settings-tab'),
    settingsPanel: form('settings-panel'),
  },
  common: {
    login: popup('common-login-logo'),
    discard: popup('common-discard-dialog'),
    discardNo: popup('common-discard-dialog-cancel-btn'),
    snackbarTitle: 'studio-snackbar-alert-title',
    snackbarClose: 'studio-snackbar-alert-close-button',
    signInAgain: 'studio-session-ended-sign-in-button',
    deleteYes: 'studio-delete-confirmation-modal-confirm-button',
  },
} as const

/** The frames around an element in the selector editor. */
export const SHOWS_FRAMES = 'apty-dom-hierarchy'
export const FRAMES_OPENER = 'Expand DOM hierarchy'
export const frameFieldName = (level: number): string => `iFrame selector ${level + 1}`

export const CAPTURING = 'Capturing...'
export const PAUSED = 'Paused'
export const TRIGGER_LABELS = {
  CLICK_ELEMENT: 'Click element',
  CLICK_NEXT: 'Next button',
  MOUSE_RIGHT_CLICK: 'Right click',
  MOUSEOVER_ELEMENT: 'On Hover',
  CHANGE_ELEMENT: 'Change in element',
} as const
export const HIGHLIGHT_LABELS = { highlight: 'Highlight', blink: 'Blink', focus: 'Focus' } as const
export const colourOption = (colour: number): string => workflow(`highlight-color-option-color-${colour}`)
/** What each kind of content is called in the form of a custom action, and which list it is chosen from. */
export const LAUNCH_TILES = {
  workflow: { tile: 'Workflow', list: 'launch-action-workflow' },
  video: { tile: 'Video', list: 'launch-action-knowledge-content' },
  link: { tile: 'Link', list: 'launch-action-knowledge-content' },
  image: { tile: 'Image', list: 'launch-action-knowledge-content' },
  document: { tile: 'Document', list: 'launch-action-knowledge-content' },
  layout: { tile: 'Layout', list: 'launch-action-popup' },
} as const
export const LAUNCH_STEP = 'launch-action-step'
export const BRANCH_OUTCOMES = {
  step: 'Jump to step',
  workflow: 'Open workflow',
  end: 'End this path',
} as const
/** Studio puts the branch's ID behind these, so they are matched by how they start. */
export const BRANCH_LISTS = { outcome: 'branch-outcome-', workflow: 'branch-workflow-', step: 'branch-step-' }
export const dropdown = (name: string, part: string): string =>
  `[data-qa^="${popup(`common-${name}`)}"][data-qa*="-single-select-menu-${part}"]`
export const HIDE_BALLOON = 'hide-workflow-step'
export const SAVE_FAILED = /^Failed to save/
export const STEP_TEXT = '[id^="wrapper-workflow-step-studio-popup-rte-"]'
export const MESSAGE_TEXT = '[id^="wrapper-floating-step-rte-"]'
export const PREVIEW_KEYS = ['apty_studio_workflow_preview_run', 'apty_studio_workflow_preview_bundle']
export const BROKEN_STEP = /^workflow-recovery\[.*\]-step\[(\d+)\]$/
