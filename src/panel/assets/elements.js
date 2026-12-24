export const el = (tag, props = {}, ...children) => {
  const node = document.createElement(tag)
  for (const [name, value] of Object.entries(props)) {
    if (name.startsWith('on')) node.addEventListener(name.slice(2), value)
    else if (name in node) node[name] = value
    else node.setAttribute(name, value)
  }
  node.append(...children.flat(2).filter(child => child !== null && child !== undefined && child !== false))
  return node
}

export const field = (label, control, wide) => el('label', wide ? { className: 'wide' } : {}, label, control)

/**
 * A part that folds, and stays as it is while the page is drawn again. The press itself is noted, because the
 * browser's own event for it comes too late when something is drawn right after.
 */
export function folding(opened, id, props, title, ...children) {
  const press = () => opened[opened.has(id) ? 'delete' : 'add'](id)
  return el(
    'details',
    { open: opened.has(id) },
    el('summary', { ...props, onclick: press }, title),
    ...children,
  )
}
