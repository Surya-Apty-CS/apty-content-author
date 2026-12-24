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

export const isGone = (error: unknown): boolean =>
  error instanceof Error && !(error instanceof AuthoringError) && GONE.test(error.message)

/** The frame is there and says nothing: it is busy, or about to be replaced. Nothing may be concluded from it. */
class SilentFrame extends AuthoringError {
  constructor() {
    super('A part of the page did not answer.', 'The application may be busy. Try again in a moment.')
  }
}

/** For whoever only wants to know what can be read right now. A check must not take silence for "nothing there". */
export const isAway = (error: unknown): boolean => isGone(error) || error instanceof SilentFrame

const PATIENCE = 8_000

/** A frame that is being replaced never answers, so no call into one may wait without end. */
async function inTime<T>(work: Promise<T>, patience = PATIENCE): Promise<T> {
  let timer: NodeJS.Timeout | undefined
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new SilentFrame()), patience)
  })
  try {
    return await Promise.race([work, late])
  } finally {
    clearTimeout(timer)
    work.catch(() => undefined)
  }
}

/**
 * The address a frame's content comes from. An empty frame has none, and is controlled by whoever emptied it. Only the
 * frame itself knows who that is: its `origin`. Where that is not given, it counts to the page around it.
 */
export function frameUrl(frame: Frame, origin?: string): string {
  const url = frame.url()
  if (url.startsWith('blob:')) return new URL(url).origin
  const isEmpty = url === '' || /^about:blank\b/.test(url)
  if (isEmpty && origin !== undefined) return origin
  const parent = frame.parentFrame()
  return parent && (isEmpty || url === 'about:srcdoc') ? frameUrl(parent) : url
}

/** A frame as a person would name it, for reports. Addresses are left out because they hold session IDs. */
export const frameLabel = (frame: Frame): string =>
  frame.parentFrame() ? `frame "${frame.name() || 'unnamed'}" at level ${frameDepth(frame)}` : 'the main page'

export function frameDepth(frame: Frame): number {
  let depth = 0
  for (let parent = frame.parentFrame(); parent; parent = parent.parentFrame()) depth++
  return depth
}

/** Asks the element that holds a frame, in the page around it. */
async function inFrameElement<T>(
  frame: Frame,
  ask: (element: Element, given: string) => T,
  given = '',
): Promise<T> {
  const element = (await inTime(frame.frameElement())) as ElementHandle<Element>
  try {
    return await inTime(element.evaluate(ask, given))
  } finally {
    element.dispose().catch(() => undefined)
  }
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
    // With the settings from the start, a press in a new document is heard before anybody asks it anything.
    const start = `Reflect.get(globalThis, Symbol.for('apty-content-author')).configure(${JSON.stringify(this.settings)})`
    await this.page.addInitScript({ content: `${agentSource()};${start}` })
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
          // As text, because Playwright walks through a large object many times slower than the browser does.
          return { missing: false as const, value: JSON.stringify(fn(...values)) as string | undefined }
        },
        [name, args] as [K, unknown[]],
      )
    let answer = await inTime(run())
    if (answer.missing) {
      await inTime(this.ensure(frame, true))
      answer = await inTime(run())
    }
    if (answer.missing) throw new AuthoringError(`The page reader could not start in ${frameLabel(frame)}.`)
    return (answer.value === undefined ? undefined : JSON.parse(answer.value)) as ReturnType<PageAgent[K]>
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
      const isShown = await inFrameElement(current, element => {
        const { width, height } = element.getBoundingClientRect()
        return width >= 2 && height >= 2 && getComputedStyle(element).visibility !== 'hidden'
      }).catch((error: unknown) => {
        if (isGone(error)) return false
        throw error
      })
      if (!isShown) return false
    }
    return true
  }

  /** One selector per level, outermost first: the shape Apty stores. */
  async path(frame: Frame): Promise<string[]> {
    const path: string[] = []
    for (let current: Frame | null = frame; current?.parentFrame(); current = current.parentFrame()) {
      const parent = current.parentFrame()!
      await this.call(parent, 'quietFor')
      path.unshift(
        await inFrameElement(current, element =>
          (Reflect.get(globalThis, Symbol.for('apty-content-author')) as PageAgent).frameSelector(element),
        ),
      )
    }
    return path
  }

  /** The frame sits inside a shadow root, which a plain selector cannot name from outside. */
  async isInShadow(frame: Frame): Promise<boolean> {
    for (let current: Frame | null = frame; current?.parentFrame(); current = current.parentFrame()) {
      if (await inFrameElement(current, element => element.getRootNode() instanceof ShadowRoot)) return true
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
        matches = await inFrameElement(
          current,
          (element, selector) => {
            try {
              return element.matches(selector)
            } catch {
              return false
            }
          },
          path[level--] ?? '',
        ).catch((error: unknown) => {
          if (isGone(error)) return false
          throw error
        })
      }
      if (matches) found.push(frame)
    }
    return found
  }
}
