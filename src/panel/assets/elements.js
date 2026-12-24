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
