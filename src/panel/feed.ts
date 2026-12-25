import type { ServerResponse } from 'node:http'

export interface Feed<S extends object> {
  change(changes: Partial<S>): void
  /** Sends everything at first, and then what changes, until the page is gone. */
  watch(response: ServerResponse): void
  /** For what is worth something only at this moment. A page that is behind misses it. */
  send(event: string, data: unknown): void
  end(): void
}

/** Tells every open page what has changed in `state`. */
export function openFeed<S extends object>(state: S): Feed<S> {
  /** Who watches, and what has changed since they were told last. */
  const watchers = new Map<ServerResponse, Set<keyof S>>()

  /** A page that does not read keeps its place, and is told the latest once it reads again. */
  const update = (watcher: ServerResponse): void => {
    const changed = watchers.get(watcher)
    if (!changed || changed.size === 0 || watcher.writableNeedDrain) return
    const parts = Object.fromEntries([...changed].map(part => [part, state[part]]))
    changed.clear()
    watcher.write(`data: ${JSON.stringify(parts)}\n\n`)
  }
  const updateAll = (): void => {
    for (const watcher of watchers.keys()) update(watcher)
  }

  let isDue = false
  return {
    change(changes) {
      Object.assign(state, changes)
      for (const changed of watchers.values())
        for (const part of Object.keys(changes)) changed.add(part as keyof S)
      if (isDue) return
      isDue = true
      // One step of the run often changes several things at once.
      setImmediate(() => {
        isDue = false
        updateAll()
      })
    },
    watch(response) {
      response.writeHead(200, { 'content-type': 'text/event-stream' })
      watchers.set(response, new Set(Object.keys(state) as Array<keyof S>))
      response.on('drain', () => update(response))
      response.on('close', () => watchers.delete(response))
      update(response)
    },
    send(event, data) {
      const message = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`
      for (const watcher of watchers.keys()) if (!watcher.writableNeedDrain) watcher.write(message)
    },
    end() {
      updateAll()
      for (const watcher of watchers.keys()) watcher.end()
    },
  }
}
