/** The way to the tool that serves this page. Every request needs the key of this panel. */
import type { PanelState } from '../state.js'

const key = document.body.dataset.key ?? ''
export const address = (path: string, more = ''): string => `${path}?key=${key}${more}`

export type Answer<T> = { ok: true; value: T } | { ok: false; problem: string }

export async function post<T = null>(path: string, body: unknown = {}): Promise<Answer<T>> {
  const response = await fetch(address(path), {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  }).catch(() => null)
  if (!response) return { ok: false, problem: 'The tool does not answer. It may have ended.' }
  if (!response.ok) return { ok: false, problem: await response.text() }
  return { ok: true, value: (response.status === 200 ? await response.json() : null) as T }
}

export interface Listener {
  /** Only what has changed is sent. A new connection starts with all of it. */
  changed(parts: Partial<PanelState>): void
  pointer(x: number, y: number): void
  lost(): void
}

export function listen({ changed, pointer, lost }: Listener): void {
  const events = new EventSource(address('/api/events'))
  events.onmessage = ({ data }: MessageEvent<string>) => changed(JSON.parse(data) as Partial<PanelState>)
  events.addEventListener('pointer', ({ data }: MessageEvent<string>) => {
    const { x, y } = JSON.parse(data) as { x: number; y: number }
    pointer(x, y)
  })
  events.onerror = lost
}

/** Hands on every new picture of the application while `isWanted` holds. */
export async function watchPictures(
  isWanted: () => boolean,
  show: (jpeg: Blob) => Promise<void>,
): Promise<void> {
  let after = 0
  while (isWanted()) {
    // Nobody looks at it, and the browser allows only a few open requests for all tabs together.
    if (document.hidden) {
      await new Promise(resolve => document.addEventListener('visibilitychange', resolve, { once: true }))
      continue
    }
    const response = await fetch(address('/picture', `&after=${after}`)).catch(() => null)
    if (!response?.ok) return
    if (response.status === 204) continue
    after = Number(response.headers.get('x-picture'))
    await show(await response.blob())
  }
}
