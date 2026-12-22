import { z } from 'zod'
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
  ask<T>(question: Question<T>, signal: AbortSignal): Promise<Answer<T>>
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

const explain = (status: number, provider: string): AuthoringError => {
  if (status === 401 || status === 403) {
    return new AuthoringError(
      `${provider} did not accept the key.`,
      'Check the key in the environment variable.',
    )
  }
  if (status === 404)
    return new AuthoringError(`${provider} does not know this model.`, 'Run "apty-author models".')
  if (status === 429)
    return new AuthoringError(`${provider} is over its limit.`, 'Wait a while or raise the limit.')
  return new AuthoringError(`${provider} answered with error ${status}.`)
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

/** Provider error texts are not passed on: some repeat the request. */
export async function callJson(call: Call): Promise<unknown> {
  for (let attempt = 0; ; attempt++) {
    let response: Response | null = null
    try {
      response = await fetch(call.url, {
        method: call.body === undefined ? 'GET' : 'POST',
        headers: { 'content-type': 'application/json', ...call.headers },
        ...(call.body === undefined ? {} : { body: JSON.stringify(call.body) }),
        signal: AbortSignal.any([call.signal, AbortSignal.timeout(call.timeout)]),
      })
      if (response.ok) return await response.json()
    } catch (error) {
      call.signal.throwIfAborted()
      if (attempt >= 2) {
        const late = error instanceof Error && error.name === 'TimeoutError'
        throw new AuthoringError(
          late ? `${call.provider} took too long.` : `${call.provider} cannot be reached.`,
        )
      }
    }
    if (response && (!RETRIED.has(response.status) || attempt >= 2)) {
      throw new HttpError(response.status, call.provider)
    }
    const wait = Number(response?.headers.get('retry-after')) * 1000 || 1_000 * 2 ** attempt
    await new Promise(resolve => setTimeout(resolve, Math.min(wait, 20_000)))
    call.signal.throwIfAborted()
  }
}

export const asAuthoringError = (error: unknown): unknown =>
  error instanceof HttpError ? explain(error.status, error.provider) : error

export function requireKey(key: string | null, provider: string): string {
  if (!key)
    throw new AuthoringError(
      `There is no key for ${provider}.`,
      'Set the environment variable named in "ai.apiKeyEnv".',
    )
  return key
}
