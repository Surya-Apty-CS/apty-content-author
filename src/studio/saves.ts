import type { Page, Request, Route } from 'playwright'
import { OtherWorkflow } from '../core/types.js'

const WORKFLOW = /\/workflow(?:\/([0-9a-f-]{36}))?(?:\?|$)/i
export const isSave = (request: Request): boolean =>
  ['POST', 'PUT'].includes(request.method()) && WORKFLOW.test(request.url())

/** Does something in Studio, and lets it save the draft with this ID and no other. Null stands for a new draft. */
export type SavingOnly = <T>(ownId: string | null, act: () => Promise<T>) => Promise<T>

/** A person can have opened another workflow in Studio, which a press of this tool would then save. */
export function guardSaves(popup: Page): SavingOnly {
  let stop: (() => Promise<void>) | null = null
  return async (ownId, act) => {
    await stop?.()
    let isOther = false
    let refuse: (why: OtherWorkflow) => void = () => undefined
    const refused = new Promise<never>((_, reject) => (refuse = reject))
    const guard = (route: Route): Promise<void> => {
      const request = route.request()
      const id = WORKFLOW.exec(request.url())?.[1] ?? null
      if (!isSave(request) || (id === ownId && (id !== null || request.method() === 'POST')))
        return route.fallback()
      isOther = true
      refuse(new OtherWorkflow(id))
      return route.abort('blockedbyclient')
    }
    await popup.route(WORKFLOW, guard)
    stop = async () => {
      stop = null
      await popup.unroute(WORKFLOW, guard)
    }
    const done = act()
    for (const outcome of [done, refused]) outcome.catch(() => undefined)
    try {
      return await Promise.race([done, refused])
    } finally {
      // Studio could try again by itself.
      if (!isOther) await stop()
    }
  }
}
