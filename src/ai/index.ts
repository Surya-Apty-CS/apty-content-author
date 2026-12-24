import type { AiConfig } from '../core/config.js'
import { anthropic } from './anthropic.js'
import { gemini } from './gemini.js'
import { ollama } from './ollama.js'
import { openAiCompatible } from './openai-compatible.js'
import { requireKey, type AiProvider } from './provider.js'

/** Where a key is expected unless the settings name another place. */
export const KEY_VARIABLES: Record<AiConfig['provider'], string | null> = {
  anthropic: 'ANTHROPIC_API_KEY',
  openai: 'OPENAI_API_KEY',
  groq: 'GROQ_API_KEY',
  gemini: 'GEMINI_API_KEY',
  ollama: null,
}

export function createProvider(config: AiConfig, env: NodeJS.ProcessEnv = process.env): AiProvider {
  const variable = config.apiKeyEnv ?? KEY_VARIABLES[config.provider]
  const apiKey = (variable && env[variable]) || null
  // A name in the settings means this key and no other one that happens to be there.
  if (config.apiKeyEnv) requireKey(apiKey, `${config.provider} in ${config.apiKeyEnv}`)
  const options = {
    model: config.model,
    apiKey,
    baseUrl: config.baseUrl,
    timeout: config.timeoutSeconds * 1000,
  }
  switch (config.provider) {
    case 'anthropic':
      return anthropic(options)
    case 'gemini':
      return gemini(options)
    case 'ollama':
      return ollama(options)
    default:
      return openAiCompatible(config.provider, options)
  }
}
