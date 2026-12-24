import type { ReadLine } from '../../core/rules.js'
import { el } from './dom.js'
import { icon } from './icons.js'

/** Line by line, how the rules were understood. */
export function rulesRead(read: ReadLine[] | null): HTMLElement {
  if (!read) return el('p', { className: 'hint' }, 'They are read when you save them or make a plan.')
  return el(
    'ul',
    { className: 'read-rules' },
    read.map(({ line, isUsed, says }) =>
      el(
        'li',
        { className: isUsed ? 'used' : 'unused' },
        icon(isUsed ? 'check' : 'warning'),
        el('div', {}, el('b', {}, line), el('span', {}, says)),
      ),
    ),
  )
}
