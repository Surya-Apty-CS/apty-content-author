import { PassThrough } from 'node:stream'
import { setTimeout as sleep } from 'node:timers/promises'
import { afterEach, expect, it, vi } from 'vitest'
import { StoppedError } from '../../src/core/types.js'
import { choose, withTerminal, type Terminal } from '../../src/terminal.js'

const CTRL_C = '\x03'

/** As a window of VS Code or Terminal: a reader that is open gets every key, Ctrl+C included. */
function openWindow() {
  const input = Object.assign(new PassThrough(), { isTTY: true, setRawMode: () => undefined })
  const output = Object.assign(new PassThrough(), { isTTY: true, columns: 80 })
  let shown = ''
  output.on('data', chunk => (shown += String(chunk)))
  return {
    type: (text: string) => void input.write(text),
    shown: () => shown,
    run: <Result>(work: (terminal: Terminal) => Promise<Result>) => withTerminal(work, input, output),
  }
}

/** Work that waits for a person at the browser, and asks nothing. */
const waits = ({ signal }: Terminal) => sleep(20_000, undefined, { signal })

afterEach(() => vi.restoreAllMocks())

it('stops at the first Ctrl+C while nothing is asked', async () => {
  const { run, type } = openWindow()
  const running = run(waits)
  type(CTRL_C)
  await expect(running).rejects.toThrow(StoppedError)
})

it('stops at the first Ctrl+C while something is asked', async () => {
  const { run, type } = openWindow()
  const running = run(({ ask }) => ask('Is it open? '))
  type(CTRL_C)
  await expect(running).rejects.toThrow(StoppedError)
})

it('ends at once at the second Ctrl+C, when stopping takes long', async () => {
  const exit = vi.spyOn(process, 'exit').mockImplementation(() => undefined as never)
  const { run, type } = openWindow()
  const running = run(() => sleep(300))
  type(CTRL_C)
  await sleep(50)
  expect(exit).not.toHaveBeenCalled()
  type(CTRL_C)
  await running
  expect(exit).toHaveBeenCalledWith(130)
})

it('says once that a pasted text did nothing, and does not take it for an answer', async () => {
  const { run, type, shown } = openWindow()
  const answer = await run(async ({ ask }) => {
    type('cd somewhere\nnpm run build\n1\n')
    await sleep(50)
    const asked = ask('Is it open? ')
    type('2\n')
    return asked
  })
  expect(answer).toBe('2')
  expect(shown().match(/what you typed did nothing/g)).toHaveLength(1)
})

const question = {
  stepId: null,
  title: 'Open it',
  detail: 'It is not to be seen yet.',
  options: [
    { id: 'open', label: 'It is open now' },
    { id: 'stop', label: 'Stop' },
  ],
}

it.each(['1\n', '> 1\n', '>\n1\n', '\n3\nyes\n 1 \n'])(
  'takes %j for the first answer, and nothing else for a stop',
  async typed => {
    const { run, type } = openWindow()
    const running = run(terminal => choose(terminal, question))
    for (const line of typed.split(/(?<=\n)/)) {
      type(line)
      await sleep(20)
    }
    expect(await running).toBe('open')
  },
)

it('takes a question back when the answer has come some other way, and goes on', async () => {
  const { run, type } = openWindow()
  const seen = new AbortController()
  const answer = await run(async terminal => {
    const asked = choose(terminal, question, seen.signal)
    seen.abort()
    await expect(asked).rejects.toThrow()
    const next = terminal.ask('And now? ')
    type('fine\n')
    return next
  })
  expect(answer).toBe('fine')
})

it('leaves nothing behind', async () => {
  const before = process.listenerCount('SIGINT')
  await openWindow().run(async () => undefined)
  await expect(openWindow().run(() => Promise.reject(new Error('Broken')))).rejects.toThrow('Broken')
  expect(process.listenerCount('SIGINT')).toBe(before)
})
