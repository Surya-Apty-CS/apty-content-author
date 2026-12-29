import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { createServer, type IncomingMessage, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'

interface Draft {
  id: string
  /** The workflow, of which `id` is one version. */
  sourceId: string
  locales: Array<{ name: string }>
  steps: unknown[]
}

const file = (name: string): string => readFileSync(new URL(name, import.meta.url), 'utf8')

export interface FixtureApps {
  /** `127.0.0.1`: another site than `inner`, so its frames run in a separate process. */
  outer: string
  /** `localhost` */
  inner: string
  drafts: Map<string, Draft>
  /** Publish requests that reached the server. */
  publishes(): number
  close(): Promise<void>
}

/** Every application has the portal's address, and none is open at first. */
const portalHome = (port: number, atOnce = '') =>
  `<!doctype html><title>Infor OS Portal</title><style>body{margin:0}iframe{border:0;width:100%;height:560px}</style>
  <portal-root></portal-root>
  <button onclick="openApp('/ln-shell', '/portal-home/ln')">Infor LN</button>
  <button onclick="openApp('/ln-shell')">Infor LN without an address</button>
  <button onclick="openApp('/m3')">Infor M3</button>
  <script>
    const openApp = (path, address) => {
      document.querySelector('iframe')?.remove()
      const frame = document.createElement('iframe')
      frame.name = 'app'
      frame.src = 'http://localhost:${port}' + path
      document.body.append(frame)
      if (address) history.pushState(null, '', address)
    }
    ${atOnce}
  </script>`

/** Serves the made-up applications. Nothing in them comes from a real system. */
export async function startFixtureApps(): Promise<FixtureApps> {
  const drafts = new Map<string, Draft>()
  let publishes = 0
  let visits = 0

  const studioApi = async (
    request: IncomingMessage,
    { pathname: path, searchParams }: URL,
  ): Promise<unknown> => {
    if (/\/application\/[0-9a-f-]{36}$/.test(path)) return Object.fromEntries(searchParams)
    let body = ''
    for await (const chunk of request) body += String(chunk)
    if (path.endsWith('/publish')) return (publishes++, {})
    if (path.endsWith('/content/items'))
      return [...drafts.values()].map(({ id, locales }) => ({ id, name: locales[0]?.name }))
    const id = /\/workflow\/([\w-]+)$/.exec(path)?.[1] ?? randomUUID()
    if (request.method !== 'GET') {
      const sourceId = drafts.get(id)?.sourceId ?? randomUUID()
      drafts.set(id, { ...(JSON.parse(body) as Draft), id, sourceId })
    }
    return drafts.get(id) ?? null
  }

  const server: Server = createServer((request, response) => {
    const url = new URL(request.url ?? '/', 'http://localhost')
    if (url.pathname.startsWith('/dap/')) {
      response.setHeader('access-control-allow-origin', '*')
      response.setHeader('access-control-allow-headers', '*')
      response.setHeader('access-control-allow-methods', '*')
      if (request.method === 'OPTIONS') return void response.writeHead(204).end()
      void studioApi(request, url).then(answer => {
        response.writeHead(request.method === 'POST' ? 201 : 200, { 'content-type': 'application/json' })
        response.end(JSON.stringify(answer))
      })
      return
    }
    if (url.pathname === '/never-answers') return
    const { port } = server.address() as AddressInfo
    const session = `k7x${Math.random().toString(36).slice(2)}`
    const word = Array.from({ length: 9 }, () => 'bdfgklmnprst'[Math.floor(Math.random() * 12)]).join('')
    const portal =
      (frameId: string) =>
      () => `<!doctype html><title>Infor OS Portal</title><style>body{margin:0}iframe{border:0;width:100%;height:560px}</style>
        <portal-root></portal-root>
        <iframe name="ln_app" id="${frameId}" title="LN" src="http://localhost:${port}/ln-shell?inforSessionId=${session}"></iframe>
        <iframe name="hidden_app" style="display:none" src="http://localhost:${port}/ln-shell?old=1"></iframe>
        <script>
          customElements.define('ids-button', class extends HTMLElement { connectedCallback(){ this.attachShadow({mode:'open'}).innerHTML='<button><slot></slot></button>' } })
          customElements.define('portal-root', class extends HTMLElement { connectedCallback(){ this.attachShadow({mode:'open'}).innerHTML='<h1>Infor OS Portal</h1><ids-button data-automation-id="apps"><span class="audible">Applications</span></ids-button>' } })
        </script>`
    const pages: Record<string, () => string> = {
      '/portal': portal(`frame-${session}`),
      // Nothing about this name gives away that it is another one on the next visit.
      '/portal-words': portal(`frame-${word}`),
      '/portal-home': () => portalHome(port),
      '/portal-home/ln': () => portalHome(port, "openApp('/ln-shell')"),
      '/portal-home/m3': () => portalHome(port, "openApp('/m3')"),
      '/portal-home/other': () => portalHome(port, "openApp('/office')"),
      '/m3': () =>
        '<!doctype html><title>H5</title><div id="panel-header">MMS001/B1 Item</div><input aria-label="Item number">',
      '/ln-shell':
        () => `<!doctype html><title>LN shell</title><style>html,body{margin:0;height:100%}iframe{border:0;width:100%;height:98%}</style>
        <iframe name="servlet" src="/ln?${url.searchParams}"></iframe>`,
      '/ln': () => file('ln.html'),
      '/workbench': () => file('workbench.html'),
      '/workbench-portal':
        () => `<!doctype html><title>Infor OS Portal</title><style>body{margin:0}iframe{border:0;width:100%;height:620px}</style>
        <portal-root></portal-root><iframe name="ln_${session}" title="LN" src="http://localhost:${port}/workbench"></iframe>`,
      '/athena': () =>
        `<!doctype html><title>athenaOne</title><frameset rows="60,*"><frame name="GlobalNav" src="/athena-nav"><frame name="GlobalWrapper" src="/athena-wrapper"></frameset>`,
      '/athena-nav': () =>
        '<!doctype html><title>nav</title><nav aria-label="Main"><a href="#r">Patients</a></nav>',
      '/athena-wrapper': () =>
        `<!doctype html><frameset cols="*"><frame name="frameContent" src="http://localhost:${port}/athena-form"></frameset>`,
      '/athena-form': () => file('athena-form.html'),
      '/lightning': () => file('lightning.html'),
      '/awkward': () => file('awkward.html'),
      '/office': () => file('office.html'),
      '/office-more': () =>
        file('office.html').replace(
          '<main id="main"></main>',
          '<main id="main"></main><p><button name="apply">Apply</button><button name="help">Help</button><button name="guide">Guide</button></p>',
        ),
      '/two-cities': () => `<!doctype html><title>Partner</title><h1>Partner</h1>
        <button name="help">Help</button><button name="guide">Guide</button>
        <section aria-label="Billing address"><h2>Billing address</h2><label>City <input id="city"></label></section>
        <section aria-label="Shipping address"><h2>Shipping address</h2><label>City <input></label>
          <label>Country <input name="country"></label></section><button name="close">Close</button>`,
      '/record': () => `<!doctype html><title>Partner</title><section><h1>Jane Example, born 1970</h1>
        <button aria-expanded="false" onclick="this.setAttribute('aria-expanded', 'true'); notes.hidden = false">More</button>
        <div id="notes" hidden><button name="notes">Notes</button></div></section>`,
      // Nothing says whether the first column has records or the names of the fields.
      '/remarks': () => `<!doctype html><title>Remarks</title><h1>Remarks</h1><table>
        <tr><td>Customer</td><td>Remark</td></tr><tr><td>Jane Example</td><td><input required></td></tr>
        <tr><td>John Example</td><td><input required></td></tr></table><button name="save">Save</button>`,
      // The names of the fields share a word with the record.
      '/order-lines': () => `<!doctype html><title>Lines</title><h1>Lines</h1><table>
        <tr><th>Order</th><th>Date</th><th>Type</th></tr><tr><td>Order 1</td><td><input title="Order date" required></td>
        <td><input title="Order type" required></td></tr></table><button name="save">Save</button>`,
      // Two steps of a wizard that share one field, as some frameworks draw them.
      '/wizard': () => `<!doctype html><title>Partner</title><h1>Partner</h1>
        <label id="label" for="box">Name</label> <input id="box" required>
        <button id="go" name="next">Next</button><button id="end" name="save" hidden>Save</button><script>
          go.onclick = () => { label.textContent = 'City'; box.value = ''; go.hidden = true; end.hidden = false }
        </script>`,
      // A form with its labels in heading cells.
      '/lookups': () => {
        const row = (name: string) =>
          `<tr><th>${name}</th><td><input><button id="${name}-zoom" class="icon-lookup">&#8203;</button></td></tr>`
        return `<!doctype html><title>Items</title><h1>Items</h1><table>${row('Item')}${row('Site')}</table>
          <button name="next">Next page</button><button name="close">Close</button>`
      },
      // A mandatory dropdown that is drawn by hand, in a table that does not say what its first column is.
      '/priority':
        () => `<!doctype html><title>Order</title><h1>Order</h1><table><tr><td>Order</td><td>100001</td></tr>
        <tr><td>Priority</td><td><div id="box" role="combobox" tabindex="0" aria-required="true" aria-expanded="false"
          aria-controls="choices" style="width: 140px; height: 20px; border: 1px solid"></div></td></tr></table>
        <div id="choices" role="listbox" hidden><div role="option">High</div><div role="option">Low</div></div>
        <button name="save">Save</button><script>
          const show = isOpen => { choices.hidden = !isOpen; box.setAttribute('aria-expanded', isOpen) }
          box.onclick = () => show(choices.hidden)
          for (const choice of choices.children) choice.onclick = () => { box.textContent = choice.textContent; show(false) }
        </script>`,
      // Magnifying glasses that get another class under the pointer.
      '/glasses': () => {
        const field = (name: string) => `<div id="${name}-field"><label>${name} <input></label><a class="zoom"
          onmouseover="this.className = 'zoomOver'" onmouseout="this.className = 'zoom'" onclick="1"
          style="display: inline-block; width: 20px; height: 20px; cursor: pointer; background: silver"></a></div>`
        return `<!doctype html><title>Items</title><h1>Items</h1>${field('Item')}${field('Site')}<button name="close">Close</button>`
      },
      // What belongs to a chosen group comes from the server, and nothing shows that it is under way.
      '/follows':
        () => `<!doctype html><title>Partner</title><h1>Partner</h1><label>Group <input id="group"></label>
        <label>City <input id="city"></label><script>
          group.onchange = async () => { await fetch('/office?wait=1200'); city.value = 'Springfield' }
        </script>`,
      '/covered': () => file('covered.html'),
      // The button's ID is another one after the second visit, as after a release.
      '/changing': () =>
        `<!doctype html><title>Changing</title><h1>Changing</h1><button id="${++visits > 2 ? 'beta' : 'alpha'}" name="go">Go on</button>`,
    }
    const page = pages[url.pathname]
    const answer = () => {
      response.writeHead(page ? 200 : 404, { 'content-type': 'text/html; charset=utf-8' })
      response.end(page?.() ?? 'not found')
    }
    // A real application takes a while to answer.
    setTimeout(answer, Number(url.searchParams.get('wait') ?? 0))
  })
  await new Promise<void>(resolve => server.listen(0, resolve))
  const { port } = server.address() as AddressInfo
  return {
    outer: `http://127.0.0.1:${port}`,
    inner: `http://localhost:${port}`,
    drafts,
    publishes: () => publishes,
    close: () => new Promise(resolve => (server.closeAllConnections(), server.close(() => resolve()))),
  }
}
