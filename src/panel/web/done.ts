/** How it went, and what is left for a person to do. */
import type { Outcome } from '../../core/types.js'
import type { PanelState } from '../state.js'
import { address } from './connection.js'
import { el, fill, foldings } from './dom.js'
import { icon } from './icons.js'
import { stepFlow } from './steps.js'
import type { View } from './view.js'

const WORDS: Array<[Outcome, string, string]> = [
  ['PASSED', 'passed', 'good'],
  ['REPAIRED', 'repaired', 'good'],
  ['NEEDS YOU', 'for you to look at', 'bad'],
]

export function doneView(first: PanelState): View {
  const folding = foldings()
  const node = el('div', { className: 'page done' })
  const draw = ({ result, plan, records }: PanelState) => {
    if (!result) return
    const { headline, problem, advice, hasDraft } = result
    const count = (outcome: Outcome) => records.filter(record => record.outcome === outcome).length
    const isWhole = hasDraft && !problem && count('NEEDS YOU') === 0
    fill(
      node,
      el(
        'header',
        { className: `result ${isWhole ? 'good' : 'open'}` },
        el('span', { className: 'tile' }, icon(isWhole ? 'check' : 'warning')),
        el(
          'div',
          {},
          el('h1', {}, headline),
          records.length > 0 &&
            el(
              'ul',
              { className: 'counts' },
              WORDS.filter(([outcome]) => count(outcome) > 0).map(([outcome, words, tone]) =>
                el('li', { className: tone }, `${count(outcome)} ${words}`),
              ),
            ),
          problem && el('p', { className: 'failed' }, problem),
          advice && el('p', {}, advice),
          el(
            'p',
            {},
            hasDraft
              ? 'The workflow is a draft. Review it in Studio and publish it there.'
              : 'To go on, start the tool again in the terminal.',
          ),
          records.length > 0 &&
            el('a', { className: 'button main', href: address('/report') }, 'Open the full report'),
        ),
      ),
      plan && records.length > 0 && stepFlow({ plan, records, currentId: null }, folding),
    )
  }
  draw(first)
  return { layout: 'scroll', node, update: () => undefined }
}
