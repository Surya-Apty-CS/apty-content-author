/** The first view: a document or a wish, and the rules that count for every step. */
const { search } = new URL(import.meta.url)
const { el } = await import(`./elements.js${search}`)

const SENT = 'The text is sent to the AI you chose in the settings.'
const RULES = [
  'Each step should have a highlight',
  'Buttons go on with the click, input fields with the Next button',
  'The balloon of an input field stands on the right',
  'Write short sentences and say "please"',
]

const bytesOf = file =>
  new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result).split(',')[1] ?? '')
    reader.onerror = reject
    reader.readAsDataURL(file)
  })

/** Keeps a button from being pressed twice, and says what goes on, while `work` is under way. */
async function busy(button, words, work) {
  const before = button.textContent
  Object.assign(button, { disabled: true, textContent: words })
  try {
    return await work()
  } finally {
    Object.assign(button, { disabled: false, textContent: before })
  }
}

/** Line by line, how the rules were understood. */
export function rulesRead(read) {
  if (!read) return el('p', { className: 'muted' }, 'They are read when you save them or make a plan.')
  return el(
    'ul',
    { className: 'checks' },
    read.map(({ line, isUsed, says }) =>
      el(
        'li',
        { className: isUsed ? 'pass' : 'fail' },
        `${isUsed ? '✓' : '✗'} ${line}`,
        el('div', { className: isUsed ? 'muted' : '' }, says),
      ),
    ),
  )
}

export function startView(state, post) {
  const text = el('textarea', { className: 'long', id: 'procedure' })
  const wish = el('input', { id: 'wish', maxLength: 600, autocomplete: 'off' })
  const rules = el('textarea', {
    id: 'rules',
    value: state.rules.text,
    placeholder: RULES.join('\n'),
  })
  let kept = state.rules.text
  const keepRules = async (place = 'rules-error') => {
    if (rules.value.trim() === kept.trim()) return true
    const isKept = await post('/api/rules', { text: rules.value }, place)
    if (isKept) kept = rules.value
    return isKept
  }
  const send = async (button, path, body, place = 'error') => {
    if (await busy(button, 'One moment', () => keepRules(place))) await post(path, body, place)
  }

  const fileName = el('p', { id: 'file-name', className: 'muted', role: 'status' })
  const open = async file => {
    if (!file) return
    fileName.textContent = `Reading ${file.name}`
    const data = await bytesOf(file).catch(() => null)
    const read = data === null ? null : await post('/api/file', { name: file.name, data })
    fileName.textContent = read
      ? `This is the text of ${file.name}. Take out what does not belong to the one task.`
      : ''
    if (read) text.value = read.text
  }
  const drop = el(
    'label',
    {
      className: 'drop',
      ondragover: event => {
        event.preventDefault()
        drop.classList.add('over')
      },
      ondragleave: () => drop.classList.remove('over'),
      ondrop: event => {
        event.preventDefault()
        drop.classList.remove('over')
        void open(event.dataTransfer.files[0])
      },
    },
    el('b', {}, 'Choose a document, or drop it here'),
    el('span', { className: 'muted' }, 'Word, PDF, Excel, PowerPoint, OpenDocument, CSV, web page or text'),
    el('input', {
      id: 'file',
      type: 'file',
      accept: state.documents.join(','),
      onchange: event => {
        void open(event.target.files[0])
        // The same file can be chosen again after it was changed.
        event.target.value = ''
      },
    }),
  )

  return [
    el('h2', {}, 'Upload a document'),
    el(
      'div',
      { className: 'card' },
      drop,
      fileName,
      el('label', { htmlFor: 'procedure' }, 'The steps, as read from the document or pasted here'),
      text,
      el(
        'p',
        { className: 'muted' },
        `One task, step by step, with a made-up sample value for every field. ${SENT}`,
      ),
      el('p', { id: 'error', className: 'bad', role: 'alert' }),
      el(
        'button',
        {
          className: 'main',
          onclick: event => send(event.target, '/api/procedure', { text: text.value }),
        },
        'Make the plan',
      ),
    ),
    el('h2', {}, 'Or say what you want'),
    el(
      'form',
      {
        className: 'card',
        onsubmit: event => {
          event.preventDefault()
          void send(event.submitter, '/api/wish', { text: wish.value }, 'wish-error')
        },
      },
      el('label', { htmlFor: 'wish' }, 'What should the workflow show?'),
      wish,
      el('p', { className: 'muted' }, `Such as: show how to create a business partner. ${SENT}`),
      el('p', { id: 'wish-error', className: 'bad', role: 'alert' }),
      el('button', { className: 'main' }, 'Make an outline'),
    ),
    el('h2', {}, 'Your rules'),
    el(
      'div',
      { className: 'card' },
      el('label', { htmlFor: 'rules' }, 'What counts for every step, one rule per line, in your own words'),
      rules,
      el(
        'p',
        { className: 'muted' },
        'They are kept for all later runs. What the document or you say about one step wins over them.',
      ),
      el('div', { id: 'rules-read' }, rulesRead(state.rules.read)),
      el('p', { id: 'rules-error', className: 'bad', role: 'alert' }),
      el(
        'button',
        { onclick: event => busy(event.target, 'Reading your rules', () => keepRules()) },
        'Save the rules',
      ),
    ),
  ]
}
