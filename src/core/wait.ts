import { StoppedError } from './types.js'

export const sleep = (ms: number, signal?: AbortSignal): Promise<void> =>
  new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new StoppedError())
      return
    }
    const onAbort = () => {
      clearTimeout(timer)
      reject(new StoppedError())
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort)
      resolve()
    }, ms)
    signal?.addEventListener('abort', onAbort, { once: true })
  })

export interface PollOptions {
  timeout: number
  interval?: number
  signal?: AbortSignal
}

/** Asks until the answer is neither null, undefined nor false. Returns null when time runs out. */
export async function poll<T>(
  ask: () => Promise<T | null | undefined | false>,
  { timeout, interval = 100, signal }: PollOptions,
): Promise<T | null> {
  const deadline = Date.now() + timeout
  for (;;) {
    if (signal?.aborted) throw new StoppedError()
    const answer = await ask()
    if (answer !== null && answer !== undefined && answer !== false) return answer
    if (Date.now() >= deadline) return null
    await sleep(Math.min(interval, Math.max(1, deadline - Date.now())), signal)
  }
}
