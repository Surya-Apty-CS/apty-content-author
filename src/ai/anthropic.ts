import Anthropic from '@anthropic-ai/sdk'
import { zodOutputFormat } from '@anthropic-ai/sdk/helpers/zod'
import { AuthoringError } from '../core/types.js'
import { parseAnswer, UnusableAnswer, type AiProvider, type ProviderOptions } from './provider.js'

export function anthropic({ model, apiKey, baseUrl, timeout }: ProviderOptions): AiProvider {
  // Without a key the SDK falls back to the sign-in kept by the `ant` command line tool.
  const client = new Anthropic({
    timeout,
    ...(apiKey ? { apiKey } : {}),
    ...(baseUrl ? { baseURL: baseUrl } : {}),
  })
  const explain = (error: unknown): unknown => {
    if (error instanceof Anthropic.AuthenticationError || error instanceof Anthropic.PermissionDeniedError) {
      return new AuthoringError(
        'Anthropic did not accept the key.',
        'Check the key in the environment variable.',
      )
    }
    if (error instanceof Anthropic.NotFoundError) {
      return new AuthoringError('Anthropic does not know this model.', 'Run "apty-author models".')
    }
    if (error instanceof Anthropic.APIConnectionError)
      return new AuthoringError('Anthropic cannot be reached.')
    if (error instanceof Anthropic.APIError && error.status) {
      return new AuthoringError(`Anthropic answered with error ${error.status}.`)
    }
    return error
  }
  return {
    id: 'anthropic',
    model,
    async ask({ system, prompt, schema }, signal) {
      try {
        const reply = await client.messages.create(
          {
            model,
            max_tokens: 16_000,
            system,
            messages: [{ role: 'user', content: prompt }],
            output_config: { format: zodOutputFormat(schema) },
          },
          { signal },
        )
        if (reply.stop_reason === 'refusal') {
          throw new AuthoringError(
            'The AI declined to answer.',
            'Reword the procedure, or use another model.',
          )
        }
        if (reply.stop_reason !== 'end_turn') {
          throw new UnusableAnswer(`The AI stopped early (${reply.stop_reason ?? 'no reason given'}).`)
        }
        const text = reply.content.map(block => (block.type === 'text' ? block.text : '')).join('')
        const { input_tokens, cache_creation_input_tokens, cache_read_input_tokens, output_tokens } =
          reply.usage
        return {
          value: parseAnswer(text, schema),
          usage: {
            input: input_tokens + (cache_creation_input_tokens ?? 0) + (cache_read_input_tokens ?? 0),
            output: output_tokens,
          },
        }
      } catch (error) {
        signal.throwIfAborted()
        throw explain(error)
      }
    },
    async models(signal) {
      try {
        const found: string[] = []
        for await (const item of client.models.list({}, { signal })) found.push(item.id)
        return found
      } catch (error) {
        throw explain(error)
      }
    },
  }
}
