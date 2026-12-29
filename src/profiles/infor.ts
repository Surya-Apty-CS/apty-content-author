import { profile } from './generic.js'

const SOHO_BUSY = [
  '.busy-indicator',
  '.busy-indicator-container',
  'ids-loading-indicator',
  '.inforBusyIndicator',
]
const SOHO_OVERLAY = ['.modal.is-visible', 'ids-modal[visible]', '.message.is-visible']
const SOHO_STATE = [
  '^(is|has)-',
  '^hide-focus$',
  '^(child-selected|not-selected)$',
  '^ng-(pristine|dirty|touched|untouched|valid|invalid)$',
]

/** `tdpur4601m200-f.purchase.office-n1-`: the session, the name of the field, and a counter. */
const FIELD_ID = '^[a-z]{4,6}\\d{4}[a-z]\\d{3}-([a-z][a-z0-9_]*(?:\\.[a-z0-9_]+)*)-n\\d+-'

/**
 * LN writes its field code into every ID and adds counters (`-n4`) that are handed out per window. The
 * rules keep the code and drop the counters.
 */
export const inforLn = profile({
  id: 'infor-ln',
  name: 'Infor LN',
  markers: ['.WindowBase', '[id^="node-mt"]', '.TextInputField'],
  attributePriority: ['id', 'aria-label', 'title'],
  volatileValues: ['(?:^|-)n\\d+(?=-|$)', '^nocode', '^[a-z]{4,6}\\d{4}.\\d{3}'],
  // The number of a tab is its place in the bar, and not a counter.
  steadyValues: [
    '^node-[A-Za-z][\\w.-]*$',
    '-bar-page-n\\d+$',
    '^[a-z]{4,6}\\d{4}[a-z]\\d{3}-grid-$',
    '^-[a-z][a-z0-9_]*(?:\\.[a-z0-9_]+)+(?:-n)?$',
  ],
  stateClasses: [
    '^hover$',
    '^Button-animating$',
    '^WindowBase-',
    '^(EvenRow|OddRow)$',
    '^(Collapsed|Expanded)$',
    '^[A-Z]\\w*-(empty|colored)$',
  ],
  placeValues: ['^-scrollable-n\\d+$'],
  statesMeant: ['^(?:.* )?div\\.Row\\.selected div(?:\\[id\\^="[\\w-]+"\\])?\\[id\\*="-drilldown-"\\]$'],
  selectorRules: [
    {
      kinds: ['row'],
      match: 'div.Row[id*="-scrollable-n"]',
      attribute: 'id',
      pattern: '^([a-z]{4,6}\\d{4}[a-z]\\d{3}-grid-).*(-scrollable-n\\d+)$',
      template: '[id^="$1"][id$="$2"]',
      reason: 'the place in the list of this session',
      isPlace: true,
    },
    {
      match: '[id^="node-"]',
      attribute: 'id',
      pattern: '^(node-[A-Za-z][\\w.-]*)$',
      template: '[id="$1"]',
      reason: 'the whole menu row, by its own code',
    },
    {
      match: 'input[id$="-filter-value"], input[id$="-filter"]',
      attribute: 'id',
      pattern: '-([a-z]{4,6}\\d{3}\\.[a-z0-9]+)-n\\d+-filter(-value)?$',
      template: '[id*="-$1"][id$="-filter$2"]',
      reason: 'the filter box of a list column, by field code',
    },
    {
      kinds: ['row', 'cell'],
      match: '[id*="-grid"]',
      attribute: 'id',
      pattern: '-([a-z]{4,6}\\d{3}\\.[a-z0-9]+)(?:-|$)',
      template: 'div.Row.selected [id*="-grid"][id*="-$1"]',
      reason: 'the column in whichever row is selected, never one record',
    },
    {
      kinds: ['row', 'cell', 'button', 'link', 'other'],
      match: '[id*="-drilldown-"]',
      attribute: 'id',
      pattern: '(-drilldown-)',
      template: 'div.Row.selected div[id*="$1"]',
      reason: 'the open arrow of the selected row',
    },
    {
      kinds: ['row', 'cell', 'button', 'link', 'other'],
      match: '[id*="-drilldown-"]',
      attribute: 'id',
      pattern: '^([a-z]{4,6}\\d{4}[a-z]\\d{3}-grid-)',
      template: 'div.Row.selected div[id^="$1"][id*="-drilldown-"]',
      reason: 'the open arrow of the selected row, in the list of this session',
    },
    {
      match: '[id$="-lookup-trigger-button"]',
      attribute: 'id',
      pattern: FIELD_ID + 'lookup-trigger-button$',
      template: '[id*="-$1-n"][id$="-lookup-trigger-button"]',
      reason: 'the lookup button by the name of its field',
    },
    {
      match: '[id*="-bar-page-n"]',
      attribute: 'id',
      pattern: '^(.+-bar-page-n\\d+)$',
      template: '[id="$1"]',
      reason: 'the tab by its session and its place in the bar',
    },
    {
      kinds: ['row'],
      match: 'div.Row[id*="-grid-"]',
      attribute: 'id',
      pattern: '(-grid-)',
      template: 'div.Row.selected[id*="$1"]',
      reason: 'whichever row is selected, never one record',
    },
    {
      match: 'input[id], textarea[id], select[id]',
      attribute: 'id',
      pattern: '-([a-z]{4,6}\\d{3}\\.[a-z0-9]+)(?:-|$)',
      template: '$tag[id*="-$1"]:not([id*="-grid-"])',
      reason: 'the form field by field code, kept apart from the list column with the same code',
    },
    {
      match: 'input[id], textarea[id], select[id]',
      attribute: 'id',
      pattern: FIELD_ID + '((?:\\d+-)?[a-z]+(?:-[a-z]+)*)$',
      template: '$tag[id*="-$1-n"][id$="-$2"]',
      reason: 'the form field by its name in the session',
    },
    {
      match: '[id]',
      attribute: 'id',
      pattern: '-((?:std|form|list|text|menu|view)-[a-z]+\\.[a-z0-9._]+)(?:-n\\d+)?$',
      template: '[id*="-$1"]',
      reason: 'the button by its command code',
    },
  ],
  kindRules: [
    { match: '[id^="node-"], .TreeItem', kind: 'menu-item' },
    { match: 'input[id$="-filter-value"], input[id$="-filter"]', kind: 'filter' },
    { match: '.Row [id*="-grid"]:not(input)', kind: 'cell' },
    { match: 'div.Row', kind: 'row' },
    { match: '[id$="-lookup-trigger-button"]', kind: 'button' },
    { match: '.MenuItem', kind: 'menu-item' },
    { match: '[id*="-bar-page-n"]', kind: 'tab' },
    { match: '.TextInputField input', kind: 'text' },
    { match: '.Button, .ToolbarButton', kind: 'button' },
  ],
  codes: [
    {
      match: '[id$="-lookup-trigger-button"]',
      attribute: 'id',
      pattern: FIELD_ID + 'lookup-trigger-button$',
    },
    {
      match: '[id]',
      attribute: 'id',
      pattern: '((?:std|form|list|text|menu|view)-[a-z]+\\.[a-z0-9._]+?)(?:-n\\d+)?$',
    },
    { match: '[id]', attribute: 'id', pattern: '-([a-z]{4,6}\\d{3}\\.[a-z0-9]+)(?:-|$)' },
    { match: '[id^="node-"]', attribute: 'id', pattern: '^node-(.+)$' },
  ],
  finalCodes: [
    'std-file.save',
    'std-file.save_exit',
    'std-file.save_new',
    'std-edit.delete',
    'std-file.print',
    'std-file.purge',
  ],
  // "Continue" posts a batch once the printer is chosen, "Select" makes a payment advice, and "Print" can send, too.
  doubtfulLabels: [
    'Continue',
    'Select',
    'Print',
    'Map',
    'Compose',
    'Calculate',
    'Receive',
    'Doubtful',
    'Generate Lot',
    'Generate Outbound Advice',
    'Create Reversal Document',
    'Copy Mapping Scheme',
  ],
  // LN writes the state of a control behind the name of its style.
  disabledWhen: ['[class$="-disabled"]', '[class*="-disabled "]'],
  requiredMarkers: ['.MandatoryIcon'],
  busy: ['.WaitIndicator', '.BusyIndicator', ...SOHO_BUSY],
  overlays: ['.DialogWindow', '.WindowBase.Dialog'],
  returnsChoice: 'div.Row.selected [id*="-drilldown-"]',
  headings: ['.WindowTitle', '.TitleBar .Title', 'h1'],
  screenToken: 'infor-ln',
  menu: {
    item: '[id^="node-"]',
    openWhen: '.Expanded, [aria-expanded="true"]',
    closedWhen: '.Collapsed, [aria-expanded="false"]',
  },
  keepsHiddenCopies: true,
  recordRows: ['div.Row'],
  dataEntry: 'type',
  filtersOnEnter: true,
})

export const inforM3 = profile({
  id: 'infor-m3',
  name: 'Infor M3',
  markers: ['div.tab-panel[role="tabpanel"] #panel-header', '[id="panel-header"]', 'm3-root', 'm3-app'],
  attributePriority: ['id', 'title', 'iconid', 'name'],
  volatileValues: ['_\\d{10,}$', '^tab_item_\\d+$', '^item\\.id$', '^_?ng-'],
  stateClasses: SOHO_STATE,
  busy: SOHO_BUSY,
  overlays: SOHO_OVERLAY,
  headings: ['[id="panel-header"]', 'h1'],
  screenToken: 'infor-m3',
  keepsHiddenCopies: true,
  recordRows: ['.slick-row', '.datagrid-row', '.listview li'],
  dataEntry: 'type',
})

export const inforCsi = profile({
  id: 'infor-csi',
  name: 'Infor CSI (SyteLine)',
  markers: ['[data-mgcompname]', '[data-mgcompnamevalue]'],
  attributePriority: ['data-mgcompname', 'data-mgcompnamevalue', 'aria-label', 'name', 'title'],
  volatileValues: ['^ext-', '^ext-gen\\d+', '-\\d{4,}-'],
  stateClasses: ['^x-.*-(over|focus|pressed|selected|open)$'],
  busy: ['.x-mask-msg', '.x-mask-loading', ...SOHO_BUSY],
  overlays: ['.x-window', '.x-message-box', ...SOHO_OVERLAY],
  recordRows: ['.x-grid-row', '.x-grid-item'],
  dataEntry: 'type',
})

export const inforOnRamp = profile({
  id: 'infor-onramp',
  name: 'Infor OnRamp',
  markers: ['[data-osp-id]', '.osp-display-none', '[id^="_Task_Tab_Content"]'],
  attributePriority: ['data-osp-id', 'id', 'aria-label', 'name', 'title'],
  volatileValues: ['^_Task_Tab_Content\\d+$', '^v(?:id)?_\\d+'],
  stateClasses: [
    ...SOHO_STATE,
    '^ui-state-',
    '^(activeHeader|label-state-collapsed|readonly|readonly-background)$',
  ],
  busy: SOHO_BUSY,
  overlays: ['.ui-dialog', ...SOHO_OVERLAY],
  recordRows: ['.slick-row'],
  dataEntry: 'type',
})

const LANDMARK = {
  attributePriority: ['data-automation-id', 'id', 'name', 'aria-label', 'title'],
  volatileValues: ['^_?ng-', '^soho-', '^ids-[a-z-]+-\\d+$', '-\\d{3,}$'],
  stateClasses: SOHO_STATE,
  busy: SOHO_BUSY,
  overlays: SOHO_OVERLAY,
  recordRows: ['tr.datagrid-row', '.datagrid-row', '.listview li', '.card-list .card'],
}

export const inforFsm = profile({
  id: 'infor-fsm',
  name: 'Infor FSM',
  markers: ['meta[name="application-name"][content*="FSM" i]', '[data-automation-id^="fsm" i]'],
  ...LANDMARK,
})

export const inforHrTalent = profile({
  id: 'infor-hrt',
  name: 'Infor HR Talent',
  markers: ['meta[name="application-name"][content*="Talent" i]', '[data-automation-id^="hcm" i]'],
  ...LANDMARK,
})

export const inforCsd = profile({
  id: 'infor-csd',
  name: 'Infor CloudSuite Distribution',
  markers: ['[data-uid][data-field]', 'csd-root', 'sxe-root'],
  attributePriority: ['data-uid', 'data-field', 'name', 'aria-label', 'title'],
  volatileValues: ['^_?ng-', '^soho-'],
  stateClasses: [...SOHO_STATE, '^(selected|active|busy|hidden)$'],
  busy: SOHO_BUSY,
  overlays: SOHO_OVERLAY,
  recordRows: ['.datagrid-row', '.k-master-row'],
})

/** Infor OS Portal is the shell around the applications: deep open shadow roots with slotted labels. */
export const inforPortal = profile({
  id: 'infor-portal',
  name: 'Infor OS Portal',
  markers: ['portal-root', 'osp-root', 'ids-container', 'ids-app-menu', 'ids-module-nav'],
  attributePriority: ['data-automation-id', 'data-testid', 'id', 'name', 'aria-label', 'title'],
  volatileValues: ['^ids-[a-z-]+-\\d+$', '^_?ng-'],
  stateClasses: SOHO_STATE,
  busy: SOHO_BUSY,
  overlays: SOHO_OVERLAY,
})
