/** The first view: a document or a wish, and the rules that count for every step. */
import type { PanelState } from '../state.js'
import { post, type Answer } from './connection.js'
import { button, busy, changes, el, errorLine, field, fill, tabPanel, tabs, textArea, toggle } from './dom.js'
import { icon } from './icons.js'
import { rulesRead } from './rules.js'
import type { View } from './view.js'

const RULES = [
  'Each step should have a highlight',
  'The balloon of an input field stands on the right',
  'Write short sentences and say "please"',
]
const WISHES = ['Show how to create a business partner', 'Show how to enter a sales order']
const SENT = 'The AI you chose in the settings reads this text.'

const bytesOf = (file: File): Promise<string> =>
  new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result).split(',')[1] ?? '')
    reader.onerror = () => reject(reader.error ?? new Error('The file could not be read.'))
    reader.readAsDataURL(file)
  })

const example = (words: string, use: () => void): HTMLElement =>
  button(words, use, { look: 'text', icon: 'plus', className: 'example' })

/** Where a document is chosen or dropped. `give` gets its text. */
function documentPicker(
  { documents, mostBytes }: PanelState,
  give: (text: string) => void,
  problem: HTMLElement,
): HTMLElement {
  const place = el('div', { className: 'picker' })
  const status = el('p', { id: 'file-name', className: 'file-name', role: 'status' })

  const read = async (file: File): Promise<Answer<{ text: string }>> => {
    if (file.size > mostBytes) {
      const most = Math.floor(mostBytes / 1_000_000)
      return { ok: false, problem: `${file.name} is too large. A document may have up to ${most} MB.` }
    }
    const data = await bytesOf(file).catch(() => null)
    if (data === null) return { ok: false, problem: `${file.name} could not be read.` }
    return post('/api/file', { name: file.name, data })
  }
  const open = async (file: File | undefined): Promise<void> => {
    if (!file) return
    problem.textContent = ''
    place.classList.add('filled')
    fill(status, el('span', { className: 'spinner', 'aria-hidden': 'true' }), `Reading ${file.name}`)
    const answer = await read(file)
    place.classList.toggle('filled', answer.ok)
    if (answer.ok) {
      fill(status, icon('document'), el('b', {}, file.name))
      give(answer.value.text)
    } else {
      fill(status)
      problem.textContent = answer.problem
    }
  }

  const input = el('input', { id: 'file', type: 'file', accept: documents.join(','), className: 'unseen' })
  input.onchange = () => {
    void open(input.files?.[0])
    // The same file can be chosen again after it was changed.
    input.value = ''
  }
  const drop = el(
    'label',
    { className: 'drop' },
    el('span', { className: 'tile' }, icon('upload')),
    el('b', {}, 'Choose a document, or drop it here'),
    el('span', { className: 'hint' }, 'Word, PDF, Excel, PowerPoint, OpenDocument, CSV, web page or text'),
    input,
  )
  place.ondragover = event => {
    event.preventDefault()
    place.classList.add('over')
  }
  place.ondragleave = () => place.classList.remove('over')
  place.ondrop = event => {
    event.preventDefault()
    place.classList.remove('over')
    void open(event.dataTransfer?.files[0])
  }
  place.append(
    drop,
    el(
      'div',
      { className: 'file' },
      status,
      button('Choose another', () => input.click(), { look: 'text' }),
    ),
  )
  return place
}

/** The person's rules. `keep` saves them if they were changed, and says whether that worked. */
function rulesCard(state: PanelState): {
  node: HTMLElement
  keep: () => Promise<boolean>
  update: (state: PanelState) => void
} {
  let kept = state.rules.text
  const box = textArea(kept, () => undefined, { id: 'rules', rows: 6, spellcheck: true })
  const problem = errorLine()
  const read = el('div', { id: 'rules-read' }, rulesRead(state.rules.read))
  const keep = async (): Promise<boolean> => {
    problem.textContent = ''
    if (box.value.trim() === kept.trim()) return true
    const text = box.value
    const answer = await post('/api/rules', { text })
    if (answer.ok) kept = text
    else problem.textContent = answer.problem
    return answer.ok
  }
  const add = (rule: string) => {
    box.value = [box.value.trimEnd(), rule].filter(Boolean).join('\n')
    box.focus()
  }
  const node = el(
    'section',
    { className: 'card rules', 'aria-labelledby': 'rules-title' },
    el('h2', { id: 'rules-title' }, 'Your rules'),
    el('p', { className: 'hint' }, 'They count for every step, in this run and all later ones.'),
    field('What counts for every step, one rule per line, in your own words', box),
    el(
      'div',
      { className: 'examples', role: 'group', 'aria-label': 'Examples' },
      RULES.map(rule => example(rule, () => add(rule))),
    ),
    read,
    problem,
    button(
      'Save the rules',
      ({ currentTarget }) => busy(currentTarget as HTMLButtonElement, 'Reading your rules', keep),
      { look: 'outlined' },
    ),
    el('p', { className: 'hint' }, 'What the document says about one step wins over a rule.'),
  )
  return { node, keep, update: ({ rules }) => fill(read, rulesRead(rules.read)) }
}

export function startView(state: PanelState): View {
  const rules = rulesCard(state)
  const problem = errorLine()
  let check = state.check
  const send = async (pressed: HTMLButtonElement, path: string, text: string): Promise<void> => {
    problem.textContent = ''
    await busy(pressed, 'One moment', async () => {
      if (!(await rules.keep())) return void (problem.textContent = 'Look at your rules first.')
      const answer = await post(path, { text, check })
      if (!answer.ok) problem.textContent = answer.problem
    })
  }

  const text = textArea('', () => undefined, { id: 'procedure', rows: 8, spellcheck: false })
  const fromText = button(
    'Build the workflow',
    ({ currentTarget }) => send(currentTarget as HTMLButtonElement, '/api/procedure', text.value),
    { look: 'main' },
  )
  const fromDocument = tabPanel(
    'document',
    documentPicker(state, found => (text.value = found), problem),
    field(
      'The steps, as read from the document or pasted here',
      text,
      'One task, step by step. Take out what does not belong to it. A field without a sample value gets a made-up one.',
    ),
  )

  const wish = textArea('', () => undefined, { id: 'wish', rows: 3, maxLength: 600 })
  const fromSentence = button(
    'Build the workflow',
    ({ currentTarget }) => send(currentTarget as HTMLButtonElement, '/api/wish', wish.value),
    { look: 'main' },
  )
  wish.onkeydown = event => {
    if (event.key !== 'Enter' || event.shiftKey || event.isComposing) return
    event.preventDefault()
    fromSentence.click()
  }
  const fromWish = tabPanel(
    'wish',
    field(
      'What should the workflow show?',
      wish,
      'One or two sentences. The steps are found on the screens while the workflow is built.',
    ),
    el(
      'div',
      { className: 'examples', role: 'group', 'aria-label': 'Examples' },
      WISHES.map(words =>
        example(words, () => {
          wish.value = words
          wish.focus()
        }),
      ),
    ),
  )

  const source = el('section', { className: 'card source', 'aria-label': 'What the workflow is made from' })
  // Both stay in the page, so that nothing typed is lost by looking at the other one.
  const choose = (which: 'document' | 'wish') => {
    fromDocument.hidden = which !== 'document'
    fromWish.hidden = which !== 'wish'
    problem.textContent = ''
    source.replaceChildren(
      tabs(
        'What the workflow is made from',
        { document: 'From a document', wish: 'From one sentence' },
        which,
        choose,
      ),
      fromDocument,
      fromWish,
      problem,
      toggle('Show me the steps before the work begins', check, value => (check = value)),
      el(
        'div',
        { className: 'card-actions' },
        el('p', { className: 'hint' }, SENT),
        which === 'document' ? fromText : fromSentence,
      ),
    )
  }
  choose('document')

  const isNew = changes()
  isNew('rules', state.rules)
  return {
    layout: 'scroll',
    node: el(
      'div',
      { className: 'page start' },
      el(
        'header',
        { className: 'page-head' },
        el('h1', {}, 'Turn written steps into a workflow'),
        el(
          'p',
          {},
          'Studio opens, and every step is clicked in your application and recorded, one by one. The result is a draft.',
        ),
      ),
      el('div', { className: 'start-columns' }, source, rules.node),
    ),
    update(now) {
      // What is typed in the forms must survive messages that arrive meanwhile.
      if (isNew('rules', now.rules)) rules.update(now)
    },
  }
}

/** While the AI reads, the flow to come is hinted at. */
export function planningView({ basis }: PanelState): View {
  const ghost = () => el('div', { className: 'ghost' })
  return {
    layout: 'scroll',
    node: el(
      'div',
      { className: 'page planning', 'aria-busy': 'true' },
      el('h1', {}, basis === 'wish' ? 'Making an outline' : 'Reading the procedure'),
      el('p', { className: 'hint' }, 'This can take a minute. Nothing happens in the application yet.'),
      el('div', { className: 'ghosts', 'aria-hidden': 'true' }, ghost(), ghost(), ghost()),
    ),
    update: () => undefined,
  }
}
