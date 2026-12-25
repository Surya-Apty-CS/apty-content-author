import { z } from 'zod'
import { sleep } from '../core/wait.js'
import { AuthoringError } from '../core/types.js'

export interface Question<T> {
  /** Short name for logs, and for providers that want one with the schema. */
  name: string
  system: string
  prompt: string
  schema: z.ZodType<T>
}

export interface Usage {
  input: number
  output: number
}

export interface Answer<T> {
  value: T
  usage: Usage
}

export interface AiProvider {
  readonly id: string
  readonly model: string
  /** `onText` gets the answer as far as it is written, from providers that send it while they write. */
  ask<T>(question: Question<T>, signal: AbortSignal, onText?: (soFar: string) => void): Promise<Answer<T>>
  models(signal: AbortSignal): Promise<string[]>
}

export interface ProviderOptions {
  model: string
  apiKey: string | null
  baseUrl: string | null
  timeout: number
}

/** The answer did not have the asked form. Worth one more try, unlike a refusal or a wrong key. */
export class UnusableAnswer extends Error {}

/** The connection was fine, but the answer ended in the middle. Worth asking again, too. */
export class BrokenOff extends AuthoringError {
  constructor(provider: string) {
    super(`${provider} broke off in the middle of its answer.`, 'Try again in a few minutes.')
  }
}

const DROPPED = new Set(['$schema', 'minLength', 'maxLength', 'minItems', 'maxItems'])

/** Length limits are enforced by our own check, because providers differ in which ones they accept. */
export function jsonSchema(schema: z.ZodType): Record<string, unknown> {
  const clean = (node: unknown): unknown => {
    if (Array.isArray(node)) return node.map(clean)
    if (node === null || typeof node !== 'object') return node
    return Object.fromEntries(
      Object.entries(node)
        .filter(([key, value]) => !(DROPPED.has(key) && typeof value !== 'object'))
        .map(([key, value]) => [key, clean(value)]),
    )
  }
  return clean(z.toJSONSchema(schema)) as Record<string, unknown>
}

export function parseAnswer<T>(text: string | null | undefined, schema: z.ZodType<T>): T {
  const bare = (text ?? '').trim().replace(/^```(?:json)?\s*|\s*```$/g, '')
  let value: unknown
  try {
    value = JSON.parse(bare)
  } catch {
    throw new UnusableAnswer('The AI did not answer in the asked form.')
  }
  const parsed = schema.safeParse(value)
  if (!parsed.success) {
    const where = parsed.error.issues.slice(0, 3).map(issue => `${issue.path.join('.')}: ${issue.message}`)
    throw new UnusableAnswer(`The AI's answer does not fit: ${where.join('; ')}`)
  }
  return parsed.data
}

/** What a refusal means and what helps. Its own text stays out, because some providers repeat the request in it. */
export function refused(status: number, provider: string): AuthoringError {
  if (status === 401 || status === 403) {
    return new AuthoringError(
      `${provider} did not accept the key.`,
      'Check the key in the environment variable.',
    )
  }
  if (status === 404)
    return new AuthoringError(`${provider} does not know this model.`, 'Run "npm run author -- models".')
  if (status === 429)
    return new AuthoringError(`${provider} is over its limit.`, 'Wait a while or raise the limit.')
  if (status === 413)
    return new AuthoringError(`This is too much at once for ${provider}.`, 'Give one task at a time.')
  if (status >= 500)
    return new AuthoringError(
      `${provider} has a problem or is too busy (error ${status}).`,
      'Try again in a few minutes.',
    )
  return new AuthoringError(
    `${provider} refused the request (error ${status}).`,
    'The account may have no credit left, or this model may not fit. Look at the account in the browser, or choose another model with "npm run author -- models".',
  )
}

export class HttpError extends Error {
  constructor(
    readonly status: number,
    readonly provider: string,
  ) {
    super(`${provider}: ${status}`)
  }
}

export interface Call {
  url: string
  headers?: Record<string, string>
  body?: unknown
  provider: string
  timeout: number
  signal: AbortSignal
}

const RETRIED = new Set([408, 429, 500, 502, 503, 504, 529])

const isTimeout = (error: unknown): boolean => error instanceof Error && error.name === 'TimeoutError'

/** With the code of what went wrong, because a proxy, a certificate and a wrong name need different help. */
export function unreachable(error: unknown, provider: string): AuthoringError {
  if (isTimeout(error))
    return new AuthoringError(
      `${provider} took too long.`,
      'Raise "ai.timeoutSeconds", or give less at once.',
    )
  let code = ''
  for (let at = error; at instanceof Error && !code; at = at.cause)
    if ('code' in at && typeof at.code === 'string') code = ` (${at.code})`
  return new AuthoringError(
    `${provider} cannot be reached${code}.`,
    'Behind a company proxy, set HTTPS_PROXY and NODE_USE_ENV_PROXY=1.',
  )
}

export const notFrom = (provider: string): AuthoringError =>
  new AuthoringError(
    `What came back is not from ${provider}.`,
    'Something in between may have answered, such as a sign-in page of your network. Check "ai.baseUrl", too.',
  )

/** Provider error texts are not passed on: some repeat the request. */
export async function callJson(call: Call): Promise<unknown> {
  for (let attempt = 0; ; attempt++) {
    let response: Response | null
    let text = ''
    try {
      response = await fetch(call.url, {
        method: call.body === undefined ? 'GET' : 'POST',
        headers: { 'content-type': 'application/json', ...call.headers },
        ...(call.body === undefined ? {} : { body: JSON.stringify(call.body) }),
        // The key must not follow to another place.
        redirect: 'error',
        signal: AbortSignal.any([call.signal, AbortSignal.timeout(call.timeout)]),
      })
      if (response.ok) text = await response.text()
    } catch (error) {
      call.signal.throwIfAborted()
      response = null
      // What took too long once takes too long again, and somebody is waiting for it.
      if (attempt >= 2 || isTimeout(error)) throw unreachable(error, call.provider)
    }
    if (response?.ok) {
      try {
        return JSON.parse(text)
      } catch {
        throw notFrom(call.provider)
      }
    }
    if (response && (!RETRIED.has(response.status) || attempt >= 2)) {
      throw new HttpError(response.status, call.provider)
    }
    const wait = Number(response?.headers.get('retry-after')) * 1000 || 1_000 * 2 ** attempt
    await sleep(Math.min(wait, 20_000), call.signal)
  }
}

export const asAuthoringError = (error: unknown): unknown =>
  error instanceof HttpError ? refused(error.status, error.provider) : error

export function requireKey(key: string | null, provider: string): string {
  if (!key)
    throw new AuthoringError(
      `There is no key for ${provider}.`,
      'Set the environment variable named in "ai.apiKeyEnv".',
    )
  return key
}
