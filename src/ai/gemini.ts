import { AuthoringError } from '../core/types.js'
import {
  asAuthoringError,
  callJson,
  jsonSchema,
  parseAnswer,
  requireKey,
  UnusableAnswer,
  type AiProvider,
  type ProviderOptions,
} from './provider.js'

interface Reply {
  candidates?: Array<{
    finishReason?: string
    content?: { parts?: Array<{ text?: string; thought?: boolean }> }
  }>
  promptFeedback?: { blockReason?: string }
  usageMetadata?: { promptTokenCount?: number; candidatesTokenCount?: number; thoughtsTokenCount?: number }
}

export function gemini({ model, apiKey, baseUrl, timeout }: ProviderOptions): AiProvider {
  const base = (baseUrl ?? 'https://generativelanguage.googleapis.com/v1beta').replace(/\/$/, '')
  const shared = () => ({
    provider: 'Gemini',
    timeout,
    headers: { 'x-goog-api-key': requireKey(apiKey, 'Gemini') },
  })
  return {
    id: 'gemini',
    model,
    async ask({ system, prompt, schema }, signal) {
      let reply: Reply
      try {
        reply = (await callJson({
          ...shared(),
          url: `${base}/models/${encodeURIComponent(model)}:generateContent`,
          signal,
          body: {
            systemInstruction: { parts: [{ text: system }] },
            contents: [{ role: 'user', parts: [{ text: prompt }] }],
            generationConfig: {
              responseMimeType: 'application/json',
              responseJsonSchema: jsonSchema(schema),
            },
          },
        })) as Reply
      } catch (error) {
        throw asAuthoringError(error)
      }
      const candidate = reply.candidates?.[0]
      if (reply.promptFeedback?.blockReason || !candidate) {
        throw new AuthoringError('The AI declined to answer.', 'Reword the procedure, or use another model.')
      }
      if (candidate.finishReason && candidate.finishReason !== 'STOP') {
        throw new UnusableAnswer(`The AI stopped early (${candidate.finishReason}).`)
      }
      const text = (candidate.content?.parts ?? [])
        .filter(part => !part.thought)
        .map(part => part.text ?? '')
        .join('')
      const usage = reply.usageMetadata
      return {
        value: parseAnswer(text, schema),
        usage: {
          input: usage?.promptTokenCount ?? 0,
          output: (usage?.candidatesTokenCount ?? 0) + (usage?.thoughtsTokenCount ?? 0),
        },
      }
    },
    async models(signal) {
      try {
        const reply = (await callJson({ ...shared(), url: `${base}/models?pageSize=200`, signal })) as {
          models?: Array<{ name: string; supportedGenerationMethods?: string[] }>
        }
        return (reply.models ?? [])
          .filter(item => item.supportedGenerationMethods?.includes('generateContent') ?? true)
          .map(item => item.name.replace(/^models\//, ''))
      } catch (error) {
        throw asAuthoringError(error)
      }
    },
  }
}
