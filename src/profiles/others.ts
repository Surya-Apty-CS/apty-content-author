import { profile } from './generic.js'

/**
 * athenaOne nests its screens below framesets and mounts newer forms in one open shadow root. Frame names
 * are steady; IDs written per patient or per visit are not.
 */
export const athena = profile({
  id: 'athena',
  name: 'athenaOne',
  markers: [
    'frameset frame[name="GlobalWrapper"]',
    'frame[name="GlobalWrapper"]',
    '[class^="fe_c_"]',
    '[class*=" fe_c_"]',
    '#athenaone',
  ],
  attributePriority: [
    'data-testid',
    'data-automation-id',
    'name',
    'id',
    'aria-label',
    'title',
    'placeholder',
  ],
  volatileValues: ['\\d{4,}', '^mui-\\d+$', '-\\d+$'],
  stateClasses: ['^fe_is-', '--(selected|open|active|focus)$'],
  busy: ['.fe_c_loader', '.fe_c_spinner', '#loading'],
  overlays: ['.fe_c_modal', '.fe_c_lightbox', '.simplemodal-container'],
  recordRows: ['.fe_c_table tbody tr', 'table.data tr', '.patient-row'],
})

export const salesforce = profile({
  id: 'salesforce',
  name: 'Salesforce Lightning',
  markers: [
    'one-app-nav-bar',
    'one-record-home-flexipage2',
    '.slds-scope',
    'lightning-input',
    '[data-aura-rendered-by]',
  ],
  attributePriority: [
    'data-target-selection-name',
    'data-field-id',
    'data-id',
    'name',
    'title',
    'aria-label',
    'placeholder',
  ],
  volatileValues: [
    '^\\d+:\\d+(;a)?$',
    '-\\d+$',
    '^[a-zA-Z0-9]{15}(?:[a-zA-Z0-9]{3})?$',
    '^lightning-',
    '^combobox-',
    '^input-',
  ],
  stateClasses: ['^slds-(is|has)-', '^(uiHover|active|selected)$'],
  busy: ['.slds-spinner', 'lightning-spinner'],
  overlays: ['.slds-modal.slds-fade-in-open', '.uiModal.open'],
  headings: ['h1 lightning-formatted-name', 'h1', '.slds-page-header__title'],
  recordRows: ['tr[data-row-key-value]', '.slds-table tbody tr'],
  keepsHiddenCopies: true,
})

export const workday = profile({
  id: 'workday',
  name: 'Workday',
  markers: [
    '[data-automation-id="workdayApplicationFrame"]',
    '[data-automation-id="globalNavigationAppItem"]',
  ],
  attributePriority: ['data-automation-id', 'data-metadata-id', 'aria-label', 'title'],
  volatileValues: ['^\\d+(\\$\\d+)*', '--uid\\d+'],
  busy: ['[data-automation-id="loadingPanel"]'],
  overlays: ['[data-automation-id="popUpDialog"]'],
  recordRows: ['[data-automation-id="row"]'],
})

export const dynamics = profile({
  id: 'dynamics-365',
  name: 'Microsoft Dynamics 365',
  markers: ['#ApplicationShell', '[data-id="topBar"]', '[data-dyn-controlname]', '[data-control-name]'],
  attributePriority: ['data-dyn-controlname', 'data-id', 'data-control-name', 'aria-label', 'name', 'title'],
  volatileValues: ['_\\d+_', '^id-[0-9a-f-]{8,}', '_\\d+$'],
  busy: ['#progressIndicatorContainer', '.blockingMessage', '.ms-Spinner'],
  overlays: ['.dialog-popup', '[data-id="dialogView"]'],
  recordRows: ['[role="row"][row-index]', '.ag-row'],
  dataEntry: 'type',
})

export const serviceNow = profile({
  id: 'servicenow',
  name: 'ServiceNow',
  markers: ['macroponent-f51912f4c700201072b211d4d8c26010', 'now-root', '#gsft_main', 'sn-polaris-layout'],
  attributePriority: ['data-testid', 'name', 'id', 'aria-label', 'title'],
  volatileValues: ['[0-9a-f]{32}', '-\\d+$'],
  busy: ['now-loader', '.loading-indicator'],
  overlays: ['now-modal[opened]', '.modal.in'],
  recordRows: ['tr.list_row', '.list2_body tr'],
  // The same buttons are repeated below the form, with an ending of their own.
  codes: [
    { match: '[id^="sysverb_"]', attribute: 'id', pattern: '^(sysverb_[a-z_]+?)(?:_bottom)?(?![a-z_])' },
  ],
  finalCodes: [
    'sysverb_insert',
    'sysverb_insert_and_stay',
    'sysverb_update',
    'sysverb_update_and_stay',
    'sysverb_delete',
  ],
})

export const oracle = profile({
  id: 'oracle-fusion',
  name: 'Oracle Fusion',
  markers: ['.AFMaskingFrame', '[id^="pt1:"]', '[data-afr-fcs]', 'oj-sp-welcome-page'],
  attributePriority: ['aria-label', 'title', 'name', 'placeholder', 'id'],
  volatileValues: ['^_FO', ':\\d+:', '_\\d+$', '^ui-id-\\d+$'],
  stateClasses: ['^p_AF', '^oj-(hover|focus|active|selected)'],
  busy: ['.AFBlockingGlassPane', '.p_AFBusy', 'oj-progress-circle'],
  overlays: ['.AFModalGlassPane + div', 'oj-dialog'],
  recordRows: ['[_afrrk]', '.oj-table-body-row'],
  dataEntry: 'type',
})
