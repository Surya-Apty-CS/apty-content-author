/** Line drawings on a grid of 24, drawn for this panel. */
const ICONS = {
  arrowDown: 'M12 5v14M6 13l6 6 6-6',
  arrowUp: 'M12 19V5M6 11l6-6 6 6',
  branch: 'M7 4v16M7 13c0-4 10-2 10-7M17 6l-3 2.500M17 6l2.500 3',
  calendar: 'M5 6h14v14H5zM5 10.500h14M9 3.500v4M15 3.500v4',
  check: 'M5 12.500l4.500 4.500L19 7.500',
  checkbox: 'M5 5h14v14H5zM8.500 12l2.500 2.500 4.500-5',
  click: 'M9.500 9.500l10 4-4.200 1.800-1.800 4.200zM5 5l1.800 1.800M9 3.500v2.500M3.500 9H6',
  close: 'M6 6l12 12M18 6L6 18',
  document: 'M7 3.500h7l4 4v13H7zM14 3.500v4h4M10 12h5M10 15.500h5',
  enter: 'M19 6v7H6M10 8.500L5.500 13l4.500 4.500',
  external: 'M8 16L17.500 6.500M10 6h8v8',
  eye: 'M3 12c5-7.500 13-7.500 18 0-5 7.500-13 7.500-18 0zM12 9.500a2.500 2.500 0 1 0 0 5 2.500 2.500 0 0 0 0-5z',
  flag: 'M6 20V4.500c4-2 8 2 12 0v9c-4 2-8-2-12 0',
  info: 'M12 3.500a8.500 8.500 0 1 0 0 17 8.500 8.500 0 0 0 0-17zM12 11v5M12 8v.1',
  keyboard: 'M3.500 7h17v10h-17zM7 10.500v.1M10.500 10.500v.1M14 10.500v.1M17 10.500v.1M8.500 14h7',
  list: 'M4.500 7h15M4.500 12h15M4.500 17h9M17 15.500l2 2 2-2',
  message: 'M4.500 5.500h15v11h-9L7 20v-3.500H4.500z',
  pause: 'M9 6v12M15 6v12',
  play: 'M8 5.500v13l10.500-6.500z',
  plus: 'M12 5v14M5 12h14',
  search: 'M10.500 4.500a6 6 0 1 0 0 12 6 6 0 0 0 0-12zM15 15l5 5',
  send: 'M12 19V5M6 11l6-6 6 6',
  stop: 'M7 7h10v10H7z',
  trash: 'M5 7h14M10 7V4.500h4V7M7 7l1 12.500h8L17 7M10.500 11v5M13.500 11v5',
  upload: 'M12 15.500V4.500M7 9.500l5-5 5 5M4.500 15.500v4h15v-4',
  warning: 'M12 4.500l8.500 15h-17zM12 10v4.500M12 17v.1',
} as const
export type IconName = keyof typeof ICONS

const SVG = 'http://www.w3.org/2000/svg'
export function icon(name: IconName): SVGSVGElement {
  const drawing = document.createElementNS(SVG, 'svg')
  const line = document.createElementNS(SVG, 'path')
  for (const [attribute, value] of [
    ['viewBox', '0 0 24 24'],
    ['class', 'icon'],
    ['aria-hidden', 'true'],
  ] as const)
    drawing.setAttribute(attribute, value)
  line.setAttribute('d', ICONS[name])
  drawing.append(line)
  return drawing
}
