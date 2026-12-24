import type { Page } from 'playwright'
import type { Session } from '../browser/session.js'
import type { Config } from '../core/config.js'
import { RunControl } from '../core/control.js'
import { AuthoringError } from '../core/types.js'
import { poll } from '../core/wait.js'
import { hostAllowed } from '../policy/gate.js'
import { watchTypes } from '../studio/application.js'
import { StudioDriver } from '../studio/driver.js'
import { DEFAULT_STUDIO_TIMING } from '../studio/window.js'
import type { Human, HumanQuestion } from './human.js'

const SIGN_IN = 10 * 60_000
const SECOND_TAB: HumanQuestion = {
  stepId: null,
  title: 'Two tabs show the application',
  detail: 'Apty can take the wrong one. If you opened the second tab yourself, it may hold work of yours.',
  options: [
    { id: 'close', label: 'Close the second tab' },
    { id: 'keep', label: 'Leave it open' },
  ],
}

export interface ConnectOptions {
  config: Config
  session: Session
  human: Human
  signal: AbortSignal
  control?: RunControl
}

async function waitForApplication(page: Page, { config, human, signal }: ConnectOptions): Promise<void> {
  const isReady = async () =>
    hostAllowed(page.url(), config.application.allowedHosts) &&
    !(await page
      .locator('input[type="password"]')
      .first()
      .isVisible()
      .catch(() => false))
  await page.waitForLoadState('domcontentloaded').catch(() => undefined)
  if (await poll(isReady, { timeout: 5_000, signal })) return
  human.tell('Sign in to the application in the browser window. The run goes on by itself.')
  if (!(await poll(isReady, { timeout: SIGN_IN, interval: 500, signal }))) {
    throw new AuthoringError(
      'The application did not open.',
      'Check "application.allowedHosts" and that you are signed in.',
    )
  }
}

/** Opens Studio, lets a person sign in where needed, and has Studio open the application. */
export async function connect<Driver extends StudioDriver>(
  options: ConnectOptions,
  Driver: new (...args: ConstructorParameters<typeof StudioDriver>) => Driver,
): Promise<{ studio: Driver; page: Page; type: string | null }> {
  const { config, session, human, signal, control = RunControl.from(signal) } = options
  const types = watchTypes(session.context)
  const studio = new Driver(
    await session.openStudio(signal),
    {
      ...DEFAULT_STUDIO_TIMING,
      screen: config.timing.studioSeconds * 1000,
      save: config.timing.saveSeconds * 1000,
      pickHold: config.timing.pickHoldSeconds * 1000,
    },
    signal,
    control,
  )
  if (!(await poll(() => studio.isSignedIn(), { timeout: 5_000, signal }))) {
    human.tell('Sign in to Studio in its window. The run goes on by itself.')
  }
  await studio.waitForSignIn()
  const { application } = config.studio
  await studio.chooseApplication(application, listed =>
    human.tell(
      [
        `Studio does not list "${application}" in this account.`,
        ...(listed.length > 0 ? [`It lists: ${listed.map(name => `"${name}"`).join(', ')}.`] : []),
        'If yours is one of these, press Ctrl+C and put its name into "studio.application" in the settings, exactly as it is written here.',
        'If not, press your initials at the top right of the Studio window and choose the right account under "Account". The run goes on by itself.',
      ].join('\n'),
    ),
  )
  const page = await studio.adoptHost(
    url => hostAllowed(url, config.application.allowedHosts),
    tab => waitForApplication(tab, options),
    async () => (await human.ask(SECOND_TAB, signal)) === 'close',
  )
  const type = await poll(async () => types.typeOf(application), { timeout: 2_000, signal })
  types.end()
  return { studio, page, type }
}
