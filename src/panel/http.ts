import { randomBytes, timingSafeEqual } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { AuthoringError, StoppedError } from '../core/types.js'

/** The largest document. In a request it is a third longer, because it travels as text. */
export const MOST_BYTES = 15_000_000
const MOST_LETTERS = (MOST_BYTES * 4) / 3 + 100_000
const TICKET_LIFE = 60_000

const FOLDER = new URL('../../dist/panel/assets/', import.meta.url)
const ASSETS: Record<string, [string, string]> = {
  '/': ['index.html', 'text/html; charset=utf-8'],
  '/panel.js': ['panel.js', 'text/javascript; charset=utf-8'],
  '/panel.css': ['panel.css', 'text/css; charset=utf-8'],
  ...Object.fromEntries(
    ['inter', 'inter-ext', 'dm-sans', 'dm-sans-ext'].map(name => [
      `/${name}.woff2`,
      [`${name}.woff2`, 'font/woff2'],
    ]),
  ),
}

const HEADERS = {
  'content-security-policy':
    "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; font-src 'self'; connect-src 'self'; img-src blob:; frame-ancestors 'none'",
  'referrer-policy': 'no-referrer',
  'cache-control': 'no-store',
  'x-content-type-options': 'nosniff',
}

const same = (given: string | null, wanted: string | null): boolean => {
  if (given === null || wanted === null) return false
  const [a, b] = [Buffer.from(given), Buffer.from(wanted)]
  return a.length === b.length && timingSafeEqual(a, b)
}

/** Reads to the end also what is too long: an answer to a request that is cut off never arrives. */
async function readBody(request: IncomingMessage): Promise<Record<string, unknown> | null> {
  let text: string | null = ''
  // Decoded as one stream: a letter can be cut in two between chunks.
  request.setEncoding('utf8')
  for await (const chunk of request) {
    if (text !== null) text += chunk as string
    if (text !== null && text.length > MOST_LETTERS) text = null
  }
  if (text === null) return null
  try {
    return JSON.parse(text || '{}') as Record<string, unknown>
  } catch {
    throw new AuthoringError('That could not be read.')
  }
}

export interface Site {
  /** What can be fetched beside the page itself. */
  pages: Record<string, (query: URLSearchParams, response: ServerResponse) => unknown>
  /** What an action returns is sent back to the page. */
  actions: Record<string, (body: Record<string, unknown>) => unknown>
  /** Something nobody expected. The page only learns that it happened. */
  onError: (error: unknown) => void
}

export interface OpenSite {
  readonly url: string
  /** Works once and briefly. A command line can be read by others on this computer, so the key stays off it. */
  readonly openingUrl: string
  close(): Promise<void>
}

/** Listens on this computer only, and every request needs the key in its address. */
export async function openSite({ pages, actions, onError }: Site): Promise<OpenSite> {
  const key = randomBytes(24).toString('hex')
  const opening = randomBytes(24).toString('hex')
  let ticket: string | null = opening
  let usedTicket: string | null = null
  setTimeout(() => (ticket = null), TICKET_LIFE).unref()

  const allowed = (request: IncomingMessage, url: URL): boolean => {
    const { port } = server.address() as AddressInfo
    // A page of another site can reach this port, but not with this host name and this key.
    if (request.headers.host !== `127.0.0.1:${port}`) return false
    return url.pathname === '/open'
      ? same(url.searchParams.get('ticket'), ticket)
      : same(url.searchParams.get('key'), key)
  }

  const sendAsset = ([name, type]: [string, string], response: ServerResponse): void => {
    if (!existsSync(FOLDER)) throw new Error('The panel is not built. Run "npm run build".')
    const content = readFileSync(new URL(name, FOLDER))
    const withKey = /\.(?:html|css)$/.test(name)
    response
      .writeHead(200, { 'content-type': type })
      .end(withKey ? content.toString('utf8').replaceAll('{{key}}', key) : content)
  }

  const act = async (
    action: Site['actions'][string],
    request: IncomingMessage,
    response: ServerResponse,
  ): Promise<void> => {
    const refuse = (status: number, message: string) =>
      void response.writeHead(status, { 'content-type': 'text/plain; charset=utf-8' }).end(message)
    try {
      const body = await readBody(request)
      if (body === null) return refuse(413, 'That is too long.')
      const answer = await action(body)
      if (answer === undefined) response.writeHead(204).end()
      else response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(answer))
    } catch (error) {
      if (error instanceof AuthoringError)
        return refuse(400, [error.message, error.advice].filter(Boolean).join(' '))
      if (error instanceof StoppedError) return refuse(409, 'The run has been stopped.')
      onError(error)
      refuse(500, 'Something went wrong. The terminal says more.')
    }
  }

  const serve = async (request: IncomingMessage, response: ServerResponse): Promise<void> => {
    const url = new URL(request.url ?? '/', 'http://127.0.0.1')
    for (const [name, value] of Object.entries(HEADERS)) response.setHeader(name, value)
    if (url.pathname === '/open' && same(url.searchParams.get('ticket'), usedTicket))
      onError(
        new AuthoringError(
          'The address that opens the panel was used twice.',
          'If the panel does not show in your browser, somebody else on this computer may have it. Stop the run then.',
        ),
      )
    if (!allowed(request, url))
      return void response.writeHead(403).end('Open the panel with the full address shown in the terminal.')
    if (url.pathname === '/open') {
      usedTicket = ticket
      ticket = null
      return void response.writeHead(302, { location: `/?key=${key}` }).end()
    }
    const [page, asset, action] = [pages[url.pathname], ASSETS[url.pathname], actions[url.pathname]]
    if (request.method === 'POST' && action) return act(action, request, response)
    if (request.method === 'GET' && page) return void (await page(url.searchParams, response))
    if (request.method === 'GET' && asset) return sendAsset(asset, response)
    response.writeHead(404).end()
  }

  const server = createServer((request, response) => {
    serve(request, response).catch((error: unknown) => {
      onError(error)
      if (!response.headersSent) response.writeHead(500).end()
    })
  })
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', resolve)
  })
  const { port } = server.address() as AddressInfo
  return {
    url: `http://127.0.0.1:${port}/?key=${key}`,
    openingUrl: `http://127.0.0.1:${port}/open?ticket=${opening}`,
    close: () =>
      new Promise(resolve => {
        server.closeAllConnections()
        server.close(() => resolve())
      }),
  }
}
