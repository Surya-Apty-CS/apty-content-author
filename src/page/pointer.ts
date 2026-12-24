interface Rect {
  x: number
  y: number
  width: number
  height: number
}

export interface PointerPlace {
  x: number
  y: number
  box: Rect | null
  milliseconds: number
}

const NAME = 'apty-author-pointer'
const SVG = 'http://www.w3.org/2000/svg'
let last: { x: number; y: number } | null = null

const style = (element: HTMLElement | SVGElement, values: Record<string, string>): void => {
  for (const [name, value] of Object.entries(values)) element.style.setProperty(name, value, 'important')
}

/** Takes no clicks, and carries a name that every reader here and Studio's own lookup pass over. */
function overlay(): { host: HTMLElement; root: ShadowRoot } {
  hidePointer()
  const host = document.createElement(NAME)
  host.setAttribute('aria-hidden', 'true')
  style(host, {
    all: 'initial',
    position: 'fixed',
    inset: '0',
    'z-index': '2147483647',
    'pointer-events': 'none',
  })
  return { host, root: host.attachShadow({ mode: 'open' }) }
}

function frameAround(box: Rect, number: number | null = null): HTMLElement {
  const frame = document.createElement('div')
  style(frame, {
    position: 'fixed',
    left: `${box.x - 4}px`,
    top: `${box.y - 4}px`,
    width: `${box.width + 8}px`,
    height: `${box.height + 8}px`,
    'box-sizing': 'border-box',
    border: '2px solid #c2410c',
    'border-radius': '6px',
    'box-shadow': '0 0 0 2px #fff',
    'pointer-events': 'none',
  })
  if (number !== null) {
    const badge = document.createElement('span')
    badge.textContent = String(number)
    style(badge, {
      position: 'absolute',
      left: '-2px',
      top: '-22px',
      padding: '0 7px',
      background: '#c2410c',
      color: '#fff',
      font: '600 13px/20px system-ui, sans-serif',
      'border-radius': '4px',
      'pointer-events': 'none',
    })
    frame.append(badge)
  }
  return frame
}

/** Numbered frames around the controls a person has to choose between. */
export function showFrames(boxes: ReadonlyArray<Rect | null>): void {
  const { host, root } = overlay()
  for (const [index, box] of boxes.entries()) if (box) root.append(frameAround(box, index + 1))
  document.documentElement.append(host)
}

export function showPointer({ x, y, box, milliseconds }: PointerPlace): void {
  const { host, root } = overlay()
  const from = last ?? { x: innerWidth / 2, y: innerHeight / 2 }
  last = { x, y }
  if (box) root.append(frameAround(box))
  const arrow = document.createElementNS(SVG, 'svg')
  arrow.setAttribute('viewBox', '0 0 24 24')
  const shape = document.createElementNS(SVG, 'path')
  shape.setAttribute('d', 'M3 2l7 19 3-8 8-3z')
  shape.setAttribute('fill', '#c2410c')
  shape.setAttribute('stroke', '#fff')
  shape.setAttribute('stroke-width', '1.5')
  arrow.append(shape)
  style(arrow, {
    position: 'fixed',
    left: '0',
    top: '0',
    width: '26px',
    height: '26px',
    transform: `translate(${from.x}px, ${from.y}px)`,
    transition: `transform ${milliseconds}ms ease-in-out`,
    'pointer-events': 'none',
  })
  root.append(arrow)
  document.documentElement.append(host)
  arrow.getBoundingClientRect()
  style(arrow, { transform: `translate(${x}px, ${y}px)` })
}

/** Whether it is really gone. */
export function hidePointer(): boolean {
  for (const host of document.querySelectorAll(NAME)) host.remove()
  return document.querySelector(NAME) === null
}
