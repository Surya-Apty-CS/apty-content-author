import { AuthoringError } from '../core/types.js'
import {
  asAuthoringError,
  callJson,
  HttpError,
  jsonSchema,
  parseAnswer,
  requireKey,
  UnusableAnswer,
  type AiProvider,
  type ProviderOptions,
} from './provider.js'

interface Completion {
  choices?: Array<{ finish_reason?: string; message?: { content?: string | null; refusal?: string | null } }>
  usage?: { prompt_tokens?: number; completion_tokens?: number }
}

const SERVICES = {
  openai: { name: 'OpenAI', url: 'https://api.openai.com/v1' },
  groq: { name: 'Groq', url: 'https://api.groq.com/openai/v1' },
} as const

export function openAiCompatible(id: keyof typeof SERVICES, options: ProviderOptions): AiProvider {
  const { name } = SERVICES[id]
  const base = (options.baseUrl ?? SERVICES[id].url).replace(/\/$/, '')
  const headers = () => ({ authorization: `Bearer ${requireKey(options.apiKey, name)}` })
  // Only some models enforce a schema. Once a model has turned it down, it is not asked again.
  let enforcesSchema = true

  return {
    id,
    model: options.model,
    async ask({ name: schemaName, system, prompt, schema }, signal) {
      const form = jsonSchema(schema)
      const send = (enforced: boolean) =>
        callJson({
          url: `${base}/chat/completions`,
          headers: headers(),
          provider: name,
          timeout: options.timeout,
          signal,
          body: {
            model: options.model,
            messages: [
              {
                role: 'system',
                content: enforced
                  ? system
                  : `${system}\n\nAnswer with one JSON object that fits this JSON Schema, and nothing else:\n${JSON.stringify(form)}`,
              },
              { role: 'user', content: prompt },
            ],
            response_format: enforced
              ? { type: 'json_schema', json_schema: { name: schemaName, strict: true, schema: form } }
              : { type: 'json_object' },
          },
        }) as Promise<Completion>

      let reply: Completion
      try {
        try {
          reply = await send(enforcesSchema)
        } catch (error) {
          if (!enforcesSchema || !(error instanceof HttpError) || error.status !== 400) throw error
          reply = await send(false)
          enforcesSchema = false
        }
      } catch (error) {
        throw asAuthoringError(error)
      }
      const choice = reply.choices?.[0]
      if (choice?.message?.refusal || choice?.finish_reason === 'content_filter') {
        throw new AuthoringError('The AI declined to answer.', 'Reword the procedure, or use another model.')
      }
      if (choice?.finish_reason === 'length') throw new UnusableAnswer('The answer was cut off.')
      return {
        value: parseAnswer(choice?.message?.content, schema),
        usage: { input: reply.usage?.prompt_tokens ?? 0, output: reply.usage?.completion_tokens ?? 0 },
      }
    },
    async models(signal) {
      try {
        const reply = (await callJson({
          url: `${base}/models`,
          headers: headers(),
          provider: name,
          timeout: options.timeout,
          signal,
        })) as { data?: Array<{ id: string }> }
        return (reply.data ?? []).map(item => item.id).sort()
      } catch (error) {
        throw asAuthoringError(error)
      }
    },
  }
}
