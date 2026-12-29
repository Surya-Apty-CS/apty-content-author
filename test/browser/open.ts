import { chromium, type Browser } from 'playwright'
import { AppDriver } from '../../src/app/driver.js'
import { DEFAULT_TIMING, type LiveOptions, type Target } from '../../src/app/screen.js'

export const launch = (): Promise<Browser> => chromium.launch()

export async function open(
  browser: Browser,
  url: string,
  samples: string[] = [],
  profileId: string | null = null,
  live: Partial<LiveOptions> = {},
) {
  const context = await browser.newContext({ viewport: { width: 1200, height: 700 } })
  const page = await context.newPage()
  const app = new AppDriver(
    page,
    { profileId, overrides: {}, samples },
    { ...DEFAULT_TIMING, settle: 10_000 },
    new AbortController().signal,
    live,
  )
  await app.start()
  await app.goto(url)
  return app
}

export async function named(app: AppDriver, label: string, kind?: string): Promise<Target> {
  const found = (await app.inventoryWith(label)).filter(
    ({ info }) => info.label === label && (!kind || info.kind === kind),
  )
  if (found.length !== 1) throw new Error(`${found.length} elements are labelled "${label}"`)
  return found[0]!
}
