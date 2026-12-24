import type { AppDriver } from '../app/driver.js'
import { frameUrl } from '../app/frames.js'
import { allowHost, type Config } from '../core/config.js'
import { StoppedError } from '../core/types.js'
import { hostAllowed, hostOf } from '../policy/gate.js'
import type { HumanQuestion } from './human.js'

export interface HostDeps {
  config: Config
  ask(question: HumanQuestion): Promise<string>
  tell(text: string): void
}

/**
 * Nothing is done on an address that nobody allowed. Large applications come from several, so a person is asked
 * about each one when it is needed, and only a person can allow it.
 */
export async function askAboutHost(
  host: string,
  { config, ask, tell }: HostDeps,
  stepId: string | null = null,
): Promise<void> {
  const answer = await ask({
    stepId,
    title: `May the tool work on ${host}, too?`,
    detail:
      'A part of the application comes from this address. Say yes only if you know that it belongs to the same test system. Your settings then remember it.',
    options: [
      { id: 'allow', label: 'Yes, it belongs to the test system' },
      { id: 'stop', label: 'No, stop here' },
    ],
  })
  if (answer !== 'allow') throw new StoppedError()
  if (!allowHost(config, host))
    tell(`This holds for now. To keep it, add "${host}" to "application.allowedHosts" in the settings.`)
}

/** Asks about the addresses of the application itself. What else is on the page, such as a chat, is left alone. */
export async function askAboutHosts(app: AppDriver, deps: HostDeps): Promise<void> {
  const { frames, main } = await app.screen()
  for (const { frame, summary } of frames) {
    if (!summary.isRecognised && frame !== main.frame) continue
    const url = await frameUrl(frame).catch(() => '')
    if (hostOf(url) && !hostAllowed(url, deps.config.application.allowedHosts))
      await askAboutHost(hostOf(url), deps)
  }
}
