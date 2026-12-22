import {
  asAuthoringError,
  callJson,
  jsonSchema,
  parseAnswer,
  UnusableAnswer,
  type AiProvider,
  type ProviderOptions,
} from './provider.js'

interface Reply {
  message?: { content?: string }
  done_reason?: string
  prompt_eval_count?: number
  eval_count?: number
}

/** Runs on the consultant's own computer: nothing leaves it. */
export function ollama({ model, apiKey, baseUrl, timeout }: ProviderOptions): AiProvider {
  const base = (baseUrl ?? 'http://localhost:11434').replace(/\/$/, '')
  const shared = {
    provider: 'Ollama',
    timeout,
    ...(apiKey ? { headers: { authorization: `Bearer ${apiKey}` } } : {}),
  }
  return {
    id: 'ollama',
    model,
    async ask({ system, prompt, schema }, signal) {
      let reply: Reply
      try {
        reply = (await callJson({
          ...shared,
          url: `${base}/api/chat`,
          signal,
          body: {
            model,
            stream: false,
            format: jsonSchema(schema),
            // The default window silently drops the start of a long prompt.
            options: { temperature: 0, num_ctx: 32_768 },
            messages: [
              { role: 'system', content: system },
              { role: 'user', content: prompt },
            ],
          },
        })) as Reply
      } catch (error) {
        throw asAuthoringError(error)
      }
      if (reply.done_reason === 'length') throw new UnusableAnswer('The answer was cut off.')
      return {
        value: parseAnswer(reply.message?.content, schema),
        usage: { input: reply.prompt_eval_count ?? 0, output: reply.eval_count ?? 0 },
      }
    },
    async models(signal) {
      try {
        const reply = (await callJson({ ...shared, url: `${base}/api/tags`, signal })) as {
          models?: Array<{ name: string }>
        }
        return (reply.models ?? []).map(item => item.name)
      } catch (error) {
        throw asAuthoringError(error)
      }
    },
  }
}
