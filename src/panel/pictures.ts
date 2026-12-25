import type { ServerResponse } from 'node:http'

/** How long a request for the next picture waits before it comes back empty. */
const WAIT = 10_000

export interface Pictures {
  put(jpeg: Buffer): void
  /** Answers with the first picture after `after`, so that a page is never behind and never asks in vain. */
  send(after: number, response: ServerResponse): Promise<void>
  clear(): void
}

/** Holds the last picture only, and only in memory. */
export function openPictures(): Pictures {
  let last: { number: number; jpeg: Buffer } | null = null
  let count = 0
  const waiting = new Set<() => void>()
  const isNew = (after: number) => last !== null && last.number > after

  return {
    put(jpeg) {
      last = { number: ++count, jpeg }
      for (const done of [...waiting]) done()
    },
    async send(after, response) {
      if (!isNew(after))
        await new Promise<void>(resolve => {
          const done = () => {
            clearTimeout(timer)
            waiting.delete(done)
            resolve()
          }
          const timer = setTimeout(done, WAIT)
          waiting.add(done)
          response.once('close', done)
        })
      if (!last || last.number <= after) return void response.writeHead(204).end()
      response
        .writeHead(200, { 'content-type': 'image/jpeg', 'x-picture': String(last.number) })
        .end(last.jpeg)
    },
    clear: () => (last = null),
  }
}
