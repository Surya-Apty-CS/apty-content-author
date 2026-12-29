import type { Page } from 'playwright'
import type { Session } from '../browser/session.js'
import { chooseApplication, type Config } from '../core/config.js'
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

const OTHER_ACCOUNT =
  'press your initials at the top right of the Studio window and choose the right account under "Account"'

/** The names come from Studio itself, so nobody has to spell one. */
async function askForApplication(
  name: string,
  listed: string[],
  human: Human,
  signal: AbortSignal,
): Promise<string> {
  const title = name ? `Studio does not list "${name}" in this account` : 'Which application in Studio is it?'
  const answer = await human.ask(
    {
      stepId: null,
      title,
      detail: `Your settings remember what you choose here. If it is not among these, ${OTHER_ACCOUNT}. Then the tool goes on by itself.`,
      options: [
        ...listed.map((label, index) => ({ id: `application:${index}`, label })),
        { id: 'stop', label: 'Stop here' },
      ],
    },
    signal,
  )
  const chosen = listed[Number(/^application:(\d+)$/.exec(String(answer))?.[1])]
  if (chosen) return chosen
  throw new AuthoringError(
    `${title}. It lists: ${listed.map(other => `"${other}"`).join(', ') || 'none'}.`,
    `Put the right name into "studio.application" in the settings, or ${OTHER_ACCOUNT}.`,
  )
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
    human.tell(
      'Sign in to Studio: press "Log in" in its window, and sign in in the tab that opens. The run goes on by itself.',
    )
  }
  await studio.waitForSignIn()
  const application = await studio.chooseApplication(config.studio.application, (listed, until) =>
    askForApplication(config.studio.application, listed, human, AbortSignal.any([signal, until])),
  )
  if (application !== config.studio.application) {
    const isKept = chooseApplication(config, application)
    if (!isKept)
      human.tell(`To be asked no more, put "${application}" into "studio.application" in the settings.`)
  }
  const page = await studio.adoptHost(
    url => hostAllowed(url, config.application.allowedHosts),
    tab => waitForApplication(tab, options),
    async () => (await human.ask(SECOND_TAB, signal)) === 'close',
  )
  const type = await poll(async () => types.typeOf(application), { timeout: 2_000, signal })
  types.end()
  return { studio, page, type }
}
