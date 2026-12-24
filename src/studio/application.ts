import type { BrowserContext, Response } from 'playwright'
import { z } from 'zod'
import { squash } from '../core/text.js'

const LOADED = /\/application\/[0-9a-f-]{36}$/i
const ApplicationSchema = z.object({ name: z.string(), code: z.string() })

export interface TypeWatch {
  /** The type an application has in Apty, such as `INFOR_LN`. Null while Studio has not loaded it. */
  typeOf(name: string): string | null
  end(): void
}

/** Reads along when Studio loads an application. Studio asks for that anyway, so nothing is sent from here. */
export function watchTypes(context: BrowserContext): TypeWatch {
  const types = new Map<string, string>()
  const read = async (response: Response): Promise<void> => {
    const request = response.request()
    if (request.method() !== 'GET' || !LOADED.test(new URL(response.url()).pathname)) return
    // A page of the application could answer at such an address too.
    if (!request.frame().url().startsWith('chrome-extension://')) return
    const { success, data } = ApplicationSchema.safeParse(await response.json())
    if (success) types.set(squash(data.name), data.code)
  }
  const onResponse = (response: Response): void => void read(response).catch(() => undefined)
  context.on('response', onResponse)
  return {
    typeOf: name => types.get(squash(name)) ?? null,
    end: () => void context.off('response', onResponse),
  }
}
