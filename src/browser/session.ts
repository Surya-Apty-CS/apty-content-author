import { existsSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { chromium, type BrowserContext, type Page, type Worker } from 'playwright'
import { AuthoringError } from '../core/types.js'
import { poll } from '../core/wait.js'

export interface BrowserOptions {
  profileDir: string
  /** Unpacked Studio 5.x extension. Null when it is already installed in the browser profile. */
  extensionPath: string | null
  headless: boolean
  /** Set when Ctrl+C is dealt with elsewhere. Otherwise the browser closes at once, even while Studio saves. */
  survivesInterrupt?: boolean
}

const POPUP = 'studio-popup.html'

export interface Session {
  context: BrowserContext
  studioId: string
  /** The version of the installed Studio, for the report. */
  studioVersion: string
  openStudio(signal: AbortSignal): Promise<Page>
  /** Requests to publish that were stopped. Always zero unless something went wrong. */
  blockedPublishes(): number
  close(): Promise<void>
}

/** A server reads "%70ublish" as "publish", too. */
const mentionsPublishing = ({ pathname }: URL): boolean =>
  /publish/i.test(
    pathname.replace(/%([0-7][0-9a-f])/gi, (_, code: string) => String.fromCharCode(parseInt(code, 16))),
  )

/** Publishing has several addresses, and new ones may come. So every write that names it is one. */
export const isPublish = (method: string, url: string): boolean =>
  !['GET', 'HEAD', 'OPTIONS'].includes(method) && mentionsPublishing(new URL(url))

/** One visible browser with its own profile. A person signs in to Studio and to the application in it. */
export async function startSession(options: BrowserOptions): Promise<Session> {
  if (options.extensionPath && !existsSync(options.extensionPath)) {
    throw new AuthoringError(`There is no Studio extension at ${options.extensionPath}.`)
  }
  if (options.extensionPath && !existsSync(join(options.extensionPath, 'manifest.json'))) {
    throw new AuthoringError(
      `The folder ${options.extensionPath} is not an unpacked extension.`,
      'It has to hold a file "manifest.json". Unpack the ZIP file, or name the folder inside this one.',
    )
  }
  mkdirSync(options.profileDir, { recursive: true })
  const extension = options.extensionPath
    ? [`--disable-extensions-except=${options.extensionPath}`, `--load-extension=${options.extensionPath}`]
    : []
  const context = await chromium.launchPersistentContext(options.profileDir, {
    channel: 'chromium',
    headless: options.headless,
    viewport: null,
    acceptDownloads: false,
    handleSIGINT: !options.survivesInterrupt,
    handleSIGTERM: !options.survivesInterrupt,
    handleSIGHUP: !options.survivesInterrupt,
    ignoreDefaultArgs: options.extensionPath ? [] : ['--disable-extensions'],
    args: [
      ...extension,
      ...(options.headless
        ? ['--window-size=1600,1000', '--screen-info={1600x1000}']
        : ['--start-maximized']),
    ],
  })
  // Without it, a call that names no limit waits forever for something that has just gone.
  context.setDefaultTimeout(30_000)

  let blocked = 0
  await context.route(mentionsPublishing, async route => {
    const request = route.request()
    if (!isPublish(request.method(), request.url())) return route.fallback()
    blocked++
    return route.abort('blockedbyclient')
  })

  try {
    const { id: studioId, version: studioVersion } = await findStudio(context)
    return {
      context,
      studioId,
      studioVersion,
      openStudio: signal => openStudio(context, studioId, signal),
      blockedPublishes: () => blocked,
      close: () => context.close(),
    }
  } catch (error) {
    await context.close()
    throw error
  }
}

async function manifestOf(worker: Worker): Promise<{ name: string; version: string }> {
  return worker
    .evaluate(() => {
      const { name, version } = chrome.runtime.getManifest()
      return { name, version }
    })
    .catch(() => ({ name: '', version: '' }))
}

async function findStudio(context: BrowserContext): Promise<{ id: string; version: string }> {
  const found = await poll(
    async () => {
      for (const worker of context.serviceWorkers()) {
        if (!worker.url().startsWith('chrome-extension://')) continue
        const { name, version } = await manifestOf(worker)
        if (/studio/i.test(name)) return { id: new URL(worker.url()).host, version }
      }
      return null
    },
    { timeout: 20_000, interval: 250 },
  )
  if (!found) {
    throw new AuthoringError(
      'Apty Studio is not running in this browser.',
      'Set "studio.extensionPath" to the unpacked Studio 5.x extension.',
    )
  }
  return found
}

const popupOf = (context: BrowserContext, studioId: string): Page | undefined =>
  context
    .pages()
    .find(page => !page.isClosed() && page.url().startsWith(`chrome-extension://${studioId}/${POPUP}`))

/**
 * Opens the Studio window the way the toolbar button does. Windows and tabs of an earlier run are closed
 * first: Studio works with the application tab it opened itself, and an old one would be taken for it.
 */
async function openStudio(context: BrowserContext, studioId: string, signal: AbortSignal): Promise<Page> {
  const blank = await context.newPage()
  for (const page of context.pages()) {
    if (page !== blank && /^(?:https?|chrome-extension):/.test(page.url())) await page.close()
  }
  const worker = await poll(
    async () => context.serviceWorkers().find(candidate => candidate.url().includes(studioId)) ?? null,
    { timeout: 15_000, signal },
  )
  if (!worker) throw new AuthoringError('Apty Studio has gone to sleep.', 'Reload any page and try again.')
  await worker.evaluate(async page => {
    await chrome.windows.create({
      url: chrome.runtime.getURL(page),
      type: 'popup',
      width: 480,
      height: 900,
      focused: true,
      state: 'normal',
    })
  }, POPUP)
  const popup = await poll(async () => popupOf(context, studioId) ?? null, { timeout: 15_000, signal })
  if (!popup) throw new AuthoringError('The Studio window did not open.')
  await popup.waitForLoadState('domcontentloaded')
  return popup
}
