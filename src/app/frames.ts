import { readFileSync } from 'node:fs'
import type { ElementHandle, Frame, JSHandle, Page } from 'playwright'
import { randomBytes } from 'node:crypto'
import { AuthoringError } from '../core/types.js'
import type { PageAgent, PageMessage, Settings } from '../page/agent.js'

let source: string | null = null

export function agentSource(): string {
  if (source === null) {
    const built = [
      new URL('../page-agent.js', import.meta.url),
      new URL('../../dist/page-agent.js', import.meta.url),
    ]
    for (const path of built) {
      try {
        source = readFileSync(path, 'utf8')
        break
      } catch {
        continue
      }
    }
    if (source === null) throw new Error('The page reader is not built. Run "npm run build:page".')
  }
  return source
}

const GONE =
  /execution context was destroyed|frame (?:was|got) detached|frame has been detached|cannot find context|target closed|context or browser has been closed|navigat/i

export const isGone = (error: unknown): boolean => error instanceof Error && GONE.test(error.message)

const PATIENCE = 8_000

/** A frame that is being replaced never answers, so no call into one may wait without end. */
async function inTime<T>(work: Promise<T>, patience = PATIENCE): Promise<T> {
  let timer: NodeJS.Timeout | undefined
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(
      () => reject(new Error('Execution context was destroyed: no answer from the frame.')),
      patience,
    )
  })
  try {
    return await Promise.race([work, late])
  } finally {
    clearTimeout(timer)
    work.catch(() => undefined)
  }
}

/** A frame as a person would name it, for reports. Addresses are left out because they hold session IDs. */
export const frameLabel = (frame: Frame): string =>
  frame.parentFrame() ? `frame "${frame.name() || 'unnamed'}" at level ${frameDepth(frame)}` : 'the main page'

export function frameDepth(frame: Frame): number {
  let depth = 0
  for (let parent = frame.parentFrame(); parent; parent = parent.parentFrame()) depth++
  return depth
}

type Call = {
  [K in keyof PageAgent]: (...args: Parameters<PageAgent[K]>) => Promise<ReturnType<PageAgent[K]>>
}

export type AgentCalls = Omit<Call, 'element' | 'frameMatches' | 'frameSelector' | 'idOf'>

/** Talks to the page reader in every frame, including frames of other sites and frames added later. */
export class FrameSet {
  private readonly channel = `apty_${randomBytes(9).toString('hex')}`
  private settings: Settings

  constructor(
    readonly page: Page,
    settings: Settings,
    /** Called when a frame says something happened. Others can call it too, so it only says where to look. */
    private readonly onMessage: (frame: Frame, message: PageMessage) => void = () => undefined,
  ) {
    this.settings = { ...settings, channel: this.channel }
  }

  async install(): Promise<void> {
    await this.page.exposeBinding(this.channel, ({ frame }, message: unknown) => {
      if (message === 'changed' || message === 'pressed') this.onMessage(frame, message)
    })
    await this.page.addInitScript({ content: agentSource() })
    await Promise.all(this.all().map(frame => inTime(this.ensure(frame)).catch(() => undefined)))
  }

  async configure(settings: Settings): Promise<void> {
    this.settings = { ...settings, channel: this.channel }
    await Promise.all(this.all().map(frame => inTime(this.ensure(frame, true)).catch(() => undefined)))
  }

  /** Frames still attached, outermost first. */
  all(): Frame[] {
    return this.page.frames().filter(frame => !frame.isDetached())
  }

  private async ensure(frame: Frame, force = false): Promise<void> {
    const ready = await frame.evaluate(() => Symbol.for('apty-content-author') in globalThis)
    if (!ready) await frame.evaluate(agentSource())
    if (!ready || force) await this.configureFrame(frame)
  }

  private async configureFrame(frame: Frame): Promise<void> {
    await frame.evaluate(settings => {
      const agent = Reflect.get(globalThis, Symbol.for('apty-content-author')) as PageAgent & {
        ready?: boolean
      }
      agent.configure(settings)
      agent.ready = true
    }, this.settings)
  }

  /** Runs one page-reader function in a frame, putting the reader back if the frame was reloaded. */
  async call<K extends keyof AgentCalls>(
    frame: Frame,
    name: K,
    ...args: Parameters<PageAgent[K]>
  ): Promise<ReturnType<PageAgent[K]>> {
    const run = () =>
      frame.evaluate(
        ([method, values]) => {
          const agent = Reflect.get(globalThis, Symbol.for('apty-content-author')) as
            (PageAgent & { ready?: boolean }) | undefined
          if (!agent?.ready) return { missing: true as const }
          const fn = agent[method] as (...given: unknown[]) => unknown
          return { missing: false as const, value: fn(...values) }
        },
        [name, args] as [K, unknown[]],
      )
    let answer = await inTime(run())
    if (answer.missing) {
      await inTime(this.ensure(frame, true))
      answer = await inTime(run())
    }
    if (answer.missing) throw new AuthoringError(`The page reader could not start in ${frameLabel(frame)}.`)
    return answer.value as ReturnType<PageAgent[K]>
  }

  async handle(frame: Frame, id: number): Promise<ElementHandle<HTMLElement> | null> {
    const found: JSHandle = await inTime(
      frame.evaluateHandle(
        wanted =>
          (Reflect.get(globalThis, Symbol.for('apty-content-author')) as PageAgent | undefined)?.element(
            wanted,
          ) ?? null,
        id,
      ),
    )
    return found.asElement() as ElementHandle<HTMLElement> | null
  }

  /** Whether the frame itself is on screen, with every frame around it. */
  async isShown(frame: Frame): Promise<boolean> {
    for (let current: Frame | null = frame; current?.parentFrame(); current = current.parentFrame()) {
      const element = await current.frameElement().catch(() => null)
      const box = await element?.boundingBox().catch(() => null)
      if (!element || !box || box.width < 2 || box.height < 2 || !(await element.isVisible())) return false
    }
    return true
  }

  /** One selector per level, outermost first: the shape Apty stores. */
  async path(frame: Frame): Promise<string[]> {
    const path: string[] = []
    for (let current: Frame | null = frame; current?.parentFrame(); current = current.parentFrame()) {
      const parent = current.parentFrame()!
      await this.call(parent, 'quietFor')
      const element = await current.frameElement()
      path.unshift(
        await element.evaluate(node =>
          (Reflect.get(globalThis, Symbol.for('apty-content-author')) as PageAgent).frameSelector(
            node as Element,
          ),
        ),
      )
    }
    return path
  }

  /** The frame sits inside a shadow root, which a plain selector cannot name from outside. */
  async isInShadow(frame: Frame): Promise<boolean> {
    for (let current: Frame | null = frame; current?.parentFrame(); current = current.parentFrame()) {
      const element = await current.frameElement()
      if (await element.evaluate(node => node.getRootNode() instanceof ShadowRoot)) return true
    }
    return false
  }

  /** Frames a stored path leads to: same depth, and every level matches. */
  async matching(path: string[]): Promise<Frame[]> {
    const found: Frame[] = []
    for (const frame of this.all()) {
      if (frameDepth(frame) !== path.length) continue
      let matches = true
      let level = path.length - 1
      for (
        let current: Frame | null = frame;
        current?.parentFrame() && matches;
        current = current.parentFrame()
      ) {
        const element = await current.frameElement().catch(() => null)
        matches = Boolean(
          await element
            ?.evaluate((node, selector) => {
              try {
                return (node as Element).matches(selector)
              } catch {
                return false
              }
            }, path[level--] ?? '')
            .catch(() => false),
        )
      }
      if (matches) found.push(frame)
    }
    return found
  }
}
