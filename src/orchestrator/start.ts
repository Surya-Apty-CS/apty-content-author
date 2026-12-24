import type { AppDriver } from '../app/driver.js'
import type { Config } from '../core/config.js'
import { StoppedError } from '../core/types.js'
import { poll } from '../core/wait.js'
import { hostAllowed } from '../policy/gate.js'
import { getProfile, profileOfType } from '../profiles/index.js'
import type { HumanQuestion } from './human.js'

/** How long an application may take to show up in its portal. */
const SHOWS_UP = 15_000

const isInfor = (profileId: string): boolean => profileId.startsWith('infor-') && profileId !== 'infor-portal'

/** What the application is: as the settings say, or else by the type it has in Apty. */
export const productOf = (config: Config, type: string | null): string | null =>
  config.application.profile ?? profileOfType(type)

/**
 * Where a run and its preview begin. All Infor applications are reached through one portal and share its address,
 * so what opens there is told apart by what is on the screen.
 */
export class StartScreen {
  private address: string
  private isLeftToSteps = false

  constructor(
    private readonly app: AppDriver,
    private readonly config: Config,
    private readonly product: string | null,
    private readonly signal: AbortSignal,
  ) {
    this.address = config.application.startUrl
  }

  /** The Infor applications that can be seen right now, by the marks they carry. */
  async shown(): Promise<string[]> {
    const screen = await this.app.screen().catch(() => null)
    const marked = (screen?.frames ?? []).filter(({ summary }) => summary.isRecognised)
    return [...new Set(marked.map(({ summary }) => summary.profileId))].filter(isInfor)
  }

  /** The application that has to be open before anything can begin. Null when its address is enough. */
  get expected(): string | null {
    const { product, isLeftToSteps } = this
    return product && isInfor(product) && !isLeftToSteps ? product : null
  }

  async isThere(): Promise<boolean> {
    return this.expected === null || (await this.shown()).includes(this.expected)
  }

  async reach(ask: (question: HumanQuestion) => Promise<string>): Promise<void> {
    await this.app.goto(this.address)
    await this.expectProduct(ask)
  }

  /** Has a person open the application when the address alone did not. */
  async expectProduct(ask: (question: HumanQuestion) => Promise<string>): Promise<void> {
    const { expected, app, signal } = this
    if (!expected) return
    if (await poll(() => this.isThere(), { timeout: SHOWS_UP, interval: 500, signal })) return
    const { name } = getProfile(expected)
    const [other] = await this.shown()
    const answer = await ask({
      stepId: null,
      title: `Open ${name} in the browser`,
      detail: `All Infor applications share the portal's address, and ${name} is not to be seen there yet.${
        other ? ` What is open looks like ${getProfile(other).name}.` : ''
      } Open it, up to the screen where the procedure begins.`,
      options: [
        { id: 'open', label: 'It is open now' },
        { id: 'steps', label: 'The steps open it themselves' },
        { id: 'stop', label: 'Stop' },
      ],
    })
    if (answer === 'stop') throw new StoppedError()
    if (answer === 'steps') {
      this.isLeftToSteps = true
      return
    }
    // Some portals give an open application an address of its own. Then the preview gets there without help.
    const address = app.page.url()
    if (hostAllowed(address, this.config.application.allowedHosts)) this.address = address
    await app.settle()
  }
}
