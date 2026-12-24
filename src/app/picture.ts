import type { Page } from 'playwright'

/** Enough to follow what happens. Each picture is asked for only when the last one was taken. */
const BETWEEN = 80

/** Sends pictures of the page as it changes, for as long as it is open. They are never written anywhere. */
export async function streamPicture(page: Page, show: (jpeg: Buffer) => void): Promise<void> {
  const devtools = await page.context().newCDPSession(page)
  devtools.on('Page.screencastFrame', ({ data, sessionId }) => {
    show(Buffer.from(data, 'base64'))
    setTimeout(() => {
      // The page can be closed by now.
      devtools.send('Page.screencastFrameAck', { sessionId }).catch(() => undefined)
    }, BETWEEN)
  })
  await devtools.send('Page.startScreencast', {
    format: 'jpeg',
    quality: 60,
    maxWidth: 1_280,
    maxHeight: 900,
  })
}
