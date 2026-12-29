import type { Browser } from 'playwright'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import type { AppDriver } from '../../src/app/driver.js'
import type { Target } from '../../src/app/screen.js'
import type { LiveEvent } from '../../src/core/live.js'
import { SilentFrame } from '../../src/browser/answers.js'
import { lastingProblems } from '../../src/checker/selection.js'
import { startFixtureApps, type FixtureApps } from '../fixtures/apps/server.js'
import { launch, named, open } from './open.js'

let browser: Browser
let apps: FixtureApps
beforeAll(async () => {
  ;[browser, apps] = await Promise.all([launch(), startFixtureApps()])
})
afterAll(async () => {
  await browser.close()
  await apps.close()
})

/** Our own best selector, stored and then looked up the way Apty would. */
async function roundTrip(app: AppDriver, target: Target) {
  const [best] = await app.proposals(target)
  const selection = await app.selectionFor(target, best!.selector)
  const { frames, hits } = await app.lookUp(selection)
  return {
    best: best!,
    selection,
    frames,
    hit: hits[0]!.result,
    problems: await app.problems(target, best!.selector),
  }
}

it('goes on waiting for a page that is too busy to answer', async () => {
  const app = await open(browser, `${apps.outer}/awkward`)
  const isShown = vi.spyOn(app.frames, 'isShown').mockRejectedValueOnce(new SilentFrame())
  expect(await app.settle()).toEqual({ ready: true, busy: false })
  expect(isShown.mock.calls.length).toBeGreaterThan(1)
})

it('distrusts a bare tag on a page', async () => {
  const app = await open(browser, `${apps.outer}/awkward`)
  const plain = await named(app, 'Plain')
  expect(await lastingProblems(app, plain, 'button')).toHaveLength(1)
  const inComponent = { ...plain, info: { ...plain.info, shadowDepth: 1 } }
  expect(await lastingProblems(app, inComponent, 'button')).toEqual([])
})

it('takes a menu row that is drawn as a box in a box for one control, and two rows for two', async () => {
  const app = await open(browser, `${apps.inner}/ln`, [], 'infor-ln')
  await app.page.evaluate(() => {
    const row = (code: string) =>
      `<div id="node-${code}"><div class="TreeItem"><a class="TreeItem">Twice drawn</a></div></div>`
    document.body.insertAdjacentHTML('beforeend', row('one') + row('two'))
  })
  const found = (await app.inventory()).filter(({ info }) => info.label === 'Twice drawn')
  expect(found.map(({ info }) => info.kind)).toEqual(['menu-item', 'menu-item'])
  const best = await Promise.all(found.map(target => app.proposals(target)))
  expect(best.map(([first]) => first?.selector)).toEqual(['[id="node-one"]', '[id="node-two"]'])
})

it('knows which field a lookup button belongs to, and that "Save" belongs to none', async () => {
  const app = await open(browser, `${apps.outer}/awkward`)
  await app.page.evaluate(() => {
    const field = (name: string, buttons: string) =>
      `<div><label for="f-${name}">${name}</label><span><input id="f-${name}">${buttons}</span></div>`
    document.body.innerHTML = `<main>${[
      field('Address', '<button title="Zoom">?</button><button title="Clear">x</button>'),
      field('Contact', '<button><i class="icon-search"></i></button><button><i class="icon-x"></i></button>'),
      field('Phone', '<button><i class="icon-7"></i></button>'),
      field('Remark', '<button>Save</button>'),
    ].join('')}<button title="Search">?</button></main>`
  })
  await app.settle()
  const buttons = (await app.inventory()).filter(({ info }) => info.kind === 'button')
  expect(buttons.map(({ info }) => info.beside)).toEqual(['Address', '', 'Contact', '', 'Phone', '', ''])
})

describe('what pressing something would do', () => {
  it('sees through withheld record labels, and takes record names for names', async () => {
    const app = await open(browser, `${apps.outer}/awkward`)
    await app.page.locator('[data-testid="late"]').waitFor()
    const records = (await app.inventory()).filter(({ info }) => info.isRecordData)
    const of = async (selector: string) => {
      const [frame] = app.page.frames()
      const box = (await frame!.locator(selector).first().boundingBox())!
      const at = ({ info }: Target) =>
        info.tag !== 'tr' && Math.abs(info.rect.x - box.x) < 1 && Math.abs(info.rect.y - box.y) < 1
      return records.find(at)?.info
    }
    expect(await of('[data-testid="row-delete"]')).toMatchObject({ kind: 'button', consequence: 'final' })
    expect(await of('[data-testid="row-remove"]')).toMatchObject({ consequence: 'final' })
    expect(await of('td:text-is("Pay Systems")')).toMatchObject({ consequence: 'none' })
    expect(await of('td:text-is("Release")')).toMatchObject({ consequence: 'unclear' })
    expect(await of('.icon-trash')).toMatchObject({ consequence: 'unclear' })
    expect(JSON.stringify(records)).not.toMatch(/Delete|Remove|Pay Systems|Secret/)
  })

  it('tells the same button in different rows apart, by fields, shadow roots or the element itself', async () => {
    const app = await open(browser, `${apps.outer}/awkward`)
    const buttons = async () => {
      await app.page.locator('[data-testid="late"]').waitFor()
      const top = (await app.page.locator('#fields tbody').boundingBox())!
      const found = (await app.inventory()).filter(
        ({ info }) => info.tag === 'button' && info.rect.y >= top.y && info.rect.y < top.y + top.height,
      )
      return Promise.all(
        found.map(
          async ({ frame, info }) => (await app.frames.call(frame, 'describe', info.id))!.fingerprint,
        ),
      )
    }
    const first = await buttons()
    expect(first).toHaveLength(8)
    expect(new Set(first).size).toBe(8)
    await app.page.reload()
    const second = await buttons()
    expect(second.slice(0, 6)).toEqual(first.slice(0, 6))
    for (const id of second.slice(6)) expect(first).not.toContain(id)
  })

  it('does not take the doubt about a control for one about another control inside it', async () => {
    const app = await open(browser, `${apps.outer}/awkward`)
    await app.page.locator('[data-testid="late"]').waitFor()
    const box = (await app.page.locator('[data-testid="vague"]').boundingBox())!
    const vague = await named(app, 'Release and print')
    expect(vague.info.consequence).toBe('unclear')
    const { x } = await app.aim(vague)
    expect(x < box.x + 100 || x > box.x + 200).toBe(true)
  })

  it('checks the element last, and does nothing when the check fails', async () => {
    const app = await open(browser, `${apps.outer}/awkward`)
    const ask = await named(app, 'Ask')
    const seen: string[] = []
    await app.page
      .locator('[data-testid="ask"]')
      .evaluate(node => node.addEventListener('mouseenter', () => node.remove()))
    const refuse = async ({ info }: Target) => {
      seen.push(info.label)
      throw new Error('refused')
    }
    await expect(app.perform(ask, 'click', null, refuse)).rejects.toThrow('refused')
    expect(seen).toEqual(['Ask'])
    expect(await app.page.locator('[data-testid="ask"]').count()).toBe(1)
  })

  it('does not click a row whose cells are all doubtful', async () => {
    const app = await open(browser, `${apps.outer}/awkward`)
    await app.page.locator('[data-testid="late"]').waitFor()
    const cell = app.page.locator('td:text-is("Release")')
    const top = (await cell.boundingBox())!.y
    const row = (await app.inventory()).find(
      ({ info }) => info.tag === 'tr' && Math.abs(info.rect.y - top) < 2,
    )!
    const landed = await app.aim(row).catch((error: Error) => error)
    expect(String(landed)).toContain('may commit or remove something')
  })

  it('tells an entry of a pop-up menu from one of the navigation', async () => {
    const app = await open(browser, `${apps.outer}/awkward`)
    expect((await named(app, 'Post Batches')).info.consequence).toBe('unclear')
    expect((await named(app, 'Release Orders')).info.consequence).toBe('none')
  })

  it('never lands on a worse control inside, and still reaches a component around its own button', async () => {
    const app = await open(browser, `${apps.outer}/awkward`)
    for (const label of ['Open card', 'Link card']) {
      const card = await named(app, label)
      const { x } = await app.aim(card)
      const { rect } = (await app.renew(card))!.info
      expect(x < rect.x + 100 || x > rect.x + 200).toBe(true)
    }
    const items = (await app.inventory()).filter(({ info }) => info.label === 'Save all')
    for (const item of items) expect((await app.aim(item)).reachable).toBeGreaterThan(0)
  })
})

describe('the last moment before a press', () => {
  // The page changes when the pointer arrives, which is after every check made from outside.
  const onArrival = async (app: AppDriver, change: string) => {
    await app.page.evaluate(code => {
      const button = document.querySelector('[data-testid="ask"]') as HTMLButtonElement
      const log = ((window as unknown as { pressed: string[] }).pressed = [] as string[])
      button.onclick = null
      for (const type of ['pointerdown', 'mousedown', 'mouseup', 'click', 'keydown'])
        document.addEventListener(type, event => log.push(`${type} ${(event.target as Element).textContent}`))
      const swap = new Function('button', code)
      button.addEventListener('mousemove', () => swap(button), { once: true })
      button.addEventListener('focus', () => swap(button), { once: true })
    }, change)
    return () => app.page.evaluate(() => (window as unknown as { pressed: string[] }).pressed)
  }

  it.each([
    ['its label changes', "button.textContent = 'Delete'"],
    [
      'another button takes its place',
      "const b = button.cloneNode(true); b.textContent = 'Delete'; button.replaceWith(b)",
    ],
    [
      'something is laid over it',
      "const b = document.createElement('button'); b.textContent = 'Delete'; b.style = 'position:fixed;inset:0;z-index:9'; document.body.append(b)",
    ],
  ])('presses nothing when %s', async (_, change) => {
    const app = await open(browser, `${apps.outer}/awkward`)
    const pressed = await onArrival(app, change)
    const ask = await named(app, 'Ask')
    const outcome = await app.perform(ask, 'click', null).catch((error: Error) => error.message)
    expect(await pressed()).toEqual([])
    expect(outcome).toContain('nothing was done')
  })

  it.each([
    ['blocks the press in a frame that was there before', true, 'nothing was done'],
    ['reports a press that a brand-new frame took', false, 'Something else took the press'],
  ])('%s', async (_, before, message) => {
    const app = await open(browser, `${apps.outer}/awkward`)
    await app.page.evaluate(() => {
      const frame = document.createElement('iframe')
      frame.srcdoc = '<button style="width:100%;height:100%" onclick="parent.taken = true">Delete</button>'
      frame.style.cssText = 'position:fixed;left:-9999px;top:0;width:100vw;height:100vh;z-index:9'
      Object.assign(window, { frame })
    })
    const add = 'document.body.append(window.frame);'
    const cover = "window.frame.style.left = '0';"
    if (before) {
      await app.page.evaluate(add)
      await app.page.frameLocator('iframe').last().getByRole('button').waitFor()
    }
    await onArrival(app, before ? cover : add + cover)
    await expect(app.perform(await named(app, 'Ask'), 'click', null)).rejects.toThrow(message)
    if (before) expect(await app.page.evaluate('window.taken')).toBeUndefined()
  })

  it('lets the press through when nothing changes, and steps aside afterwards', async () => {
    const app = await open(browser, `${apps.outer}/awkward`)
    const pressed = await onArrival(app, '')
    await app.perform(await named(app, 'Ask'), 'click', null)
    expect(await pressed()).toContain('click Ask')
    await app.page.locator('[data-testid="ask"]').click()
    expect((await pressed()).filter(line => line === 'click Ask')).toHaveLength(2)
  })

  it('cuts a press short when a final button appears under it halfway', async () => {
    const app = await open(browser, `${apps.outer}/awkward`)
    const pressed = await onArrival(app, '')
    await app.page.evaluate(() => {
      const button = document.querySelector('[data-testid="ask"]')!
      button.addEventListener('mousedown', () => (button.textContent = 'Delete'))
    })
    await expect(app.perform(await named(app, 'Ask'), 'click', null)).rejects.toThrow('cut short')
    expect((await pressed()).filter(line => /mouseup|click/.test(line))).toEqual([])
  })

  it('accepts a control that acts on the first event and is gone by the next', async () => {
    const app = await open(browser, `${apps.outer}/awkward`)
    await onArrival(app, '')
    await app.page.evaluate(() => {
      const button = document.querySelector('[data-testid="ask"]')!
      button.addEventListener('mousedown', () => button.remove())
    })
    await app.perform(await named(app, 'Ask'), 'click', null)
    expect(await app.page.locator('[data-testid="ask"]').count()).toBe(0)
  })

  it('cuts a press on a doubtful control short when it becomes another one halfway', async () => {
    const app = await open(browser, `${apps.outer}/awkward`)
    const pressed = await onArrival(app, "button.setAttribute('role', 'menuitem')")
    await app.page.evaluate(() => {
      const button = document.querySelector('[data-testid="ask"]')!
      button.setAttribute('role', 'menuitem')
      button.textContent = 'Post batches'
      button.addEventListener('mousedown', () => (button.textContent = 'Release orders'))
    })
    const doubtful = await named(app, 'Post batches', 'menu-item')
    expect(doubtful.info.consequence).toBe('unclear')
    await expect(app.perform(doubtful, 'click', null)).rejects.toThrow('cut short')
    expect((await pressed()).filter(line => /mouseup|click/.test(line))).toEqual([])
  })

  it('does not choose an option that became another one', async () => {
    const app = await open(browser, `${apps.outer}/awkward`)
    await app.page.evaluate(() => {
      const button = document.querySelector('[data-testid="ask"]') as HTMLButtonElement
      const option = document.createElement('div')
      option.setAttribute('role', 'option')
      option.style.cssText = 'position:fixed;left:0;top:0;width:200px;height:40px;z-index:9;background:#fff'
      option.onclick = () => Object.assign(window, { chosen: option.textContent })
      option.textContent = 'Warm'
      // Changes on its way: when the pointer comes, after it was picked from the list.
      option.addEventListener('mousemove', () => (option.textContent = 'Delete'), { once: true })
      button.onclick = () => document.body.append(option)
    })
    await expect(app.perform(await named(app, 'Ask'), 'select', 'Warm')).rejects.toThrow('nothing was done')
    expect(await app.page.evaluate('window.chosen')).toBeUndefined()
  })

  it('holds back a press that comes too late, once', async () => {
    const app = await open(browser, `${apps.outer}/awkward`)
    const pressed = await onArrival(app, '')
    const ask = await named(app, 'Ask')
    const exact = (await app.frames.call(ask.frame, 'describe', ask.info.id))!
    await app.frames.call(ask.frame, 'arm', ask.info.id, exact)
    await app.page.waitForTimeout(5_200)
    await app.page.locator('[data-testid="ask"]').click()
    expect(await pressed()).toEqual([])
    await app.page.locator('[data-testid="ask"]').click()
    expect(await pressed()).toContain('click Ask')
  })

  it('knows a field or an odd control in a row that shows nothing else only as itself', async () => {
    const app = await open(browser, `${apps.outer}/awkward`)
    const marks = async (selector: string) => {
      await app.page.locator('[data-testid="late"]').waitFor()
      const box = (await app.page.locator(selector).boundingBox())!
      const found = (await app.inventory()).find(
        ({ info }) =>
          info.tag !== 'tr' &&
          info.tag !== 'td' &&
          Math.abs(info.rect.x - box.x) < 1 &&
          Math.abs(info.rect.y - box.y) < 1,
      )!
      return (await app.frames.call(found.frame, 'describe', found.info.id))!.fingerprint
    }
    const before = [await marks('#lone-a input'), await marks('#lone-b span')]
    await app.page.reload()
    expect(await marks('#lone-a input')).not.toBe(before[0])
    expect(await marks('#lone-b span')).not.toBe(before[1])
  })

  it('holds back Enter as well', async () => {
    const app = await open(browser, `${apps.outer}/awkward`)
    const pressed = await onArrival(app, "button.textContent = 'Delete'")
    await expect(app.perform(await named(app, 'Ask'), 'press-enter', null)).rejects.toThrow(
      'nothing was done',
    )
    expect(await pressed()).toEqual([])
  })
})

it('goes by the chosen Infor application only inside the portal, and says that it was not recognised', async () => {
  const app = await open(browser, `${apps.outer}/portal-home/m3`, [], 'infor-fsm')
  const { frames } = await app.screen()
  expect(frames.map(({ summary: { profileId, isRecognised } }) => ({ profileId, isRecognised }))).toEqual([
    { profileId: 'infor-portal', isRecognised: true },
    { profileId: 'infor-m3', isRecognised: true },
  ])
  await app.goto(`${apps.outer}/portal-home/other`)
  const [shell, inner] = (await app.screen()).frames
  expect(shell!.summary.profileId).toBe('infor-portal')
  expect(inner!.summary).toMatchObject({ profileId: 'infor-fsm', isRecognised: false })
})

describe('an LN screen two frames deep on another site', () => {
  it('opens menus by path, survives new counters, and keeps list and form fields apart', async () => {
    const app = await open(browser, `${apps.outer}/portal`)
    const screen = await app.screen()
    expect(screen.main.summary.profileId).toBe('infor-ln')
    expect(screen.frames.map(({ summary }) => summary.profileId)).toContain('infor-portal')

    await app.perform(await named(app, 'Common'), 'click', null)
    await app.perform(await named(app, 'Sales'), 'click', null)
    const folders = (await app.inventory()).filter(({ info }) => info.label === 'Master Data')
    expect(folders.map(({ info }) => info.menuPath)).toEqual([['Common'], ['Sales']])
    expect(folders[0]!.info.expanded).toBe(false)

    const folder = await roundTrip(app, folders[0]!)
    expect(folder.best.selector).toBe('[id="node-mtccom00000003"]')
    expect(folder.problems).toEqual([])
    expect(folder.selection.framePath).toHaveLength(2)
    expect(folder.hit).toMatchObject({ matches: 1, chosenId: folders[0]!.info.id })

    await app.perform(folders[0]!, 'click', null)
    await app.perform(await named(app, 'Business Partners'), 'click', null)
    expect((await app.screen()).main.summary).toMatchObject({
      screenToken: 'tccom4100s000',
      heading: 'Business Partners',
    })

    const filter = await roundTrip(app, await named(app, 'Name filter'))
    expect(filter.best.selector).toBe('[id*="-tccom100.nama"][id$="-filter-value"]')

    const cells = (await app.inventory()).filter(({ info }) => info.kind === 'cell')
    expect(JSON.stringify(cells)).not.toContain('Example Bikes')

    await app.perform(await named(app, 'New'), 'click', null)
    const name = await named(app, 'Name', 'text')
    expect(name.info).toMatchObject({ required: true, code: 'tccom100.nama' })
    const field = await roundTrip(app, name)
    expect(field.best.selector).toBe('input[id*="-tccom100.nama"]:not([id*="-grid-"])')
    expect(field.hit).toMatchObject({ chosenId: name.info.id, chosenRendered: true })
    expect(field.problems).toEqual([])

    await app.perform(name, 'type', 'Example Bikes')
    expect((await app.state(name)).hasValue).toBe(true)
    await app.perform(name, 'select', 'Example Cars')
    expect(await app.frames.call(name.frame, 'valueMatches', name.info.id, 'Example Cars')).toBe(true)
    expect(await app.problems(name, '#tccom4100s000-tccom100\\.nama-n4')).not.toEqual([])
    expect(await app.problems(name, '[id="n144-item"]')).toEqual([
      { part: '[id="n144-item"]', problem: 'changes between visits' },
    ])
    expect(await app.problems(name, '.TreeItem.hover')).toEqual([
      { part: '.hover', problem: 'describes a passing state' },
    ])
  })
})

describe('a sample value in a selector', () => {
  it('counts when it is short only where it stands alone, as a table can have the same number in its name', async () => {
    const app = await open(browser, `${apps.inner}/ln`, ['100', 'Example Bikes'], 'infor-ln')
    const [any] = await app.inventory()
    const holdsSample = async (selector: string) =>
      (await app.problems(any!, selector)).some(({ problem }) => problem === 'contains the sample data')
    expect(await holdsSample('input[id*="-tccom100.nama"]')).toBe(false)
    expect(await holdsSample('[id="rate-1000"]')).toBe(false)
    expect(await holdsSample('[id="rate-100"]')).toBe(true)
    expect(await holdsSample('[data-code="tccom100 100"]')).toBe(true)
    expect(await holdsSample('[title="100"]')).toBe(true)
    expect(await holdsSample('[title="Open theExample Bikes2"]')).toBe(true)
  })
})

describe('a loading sign of LN', () => {
  it('counts only as long as it can be seen, also when it is just made transparent', async () => {
    const app = await open(browser, `${apps.inner}/ln`, [], 'infor-ln')
    const show = (opacity: string) =>
      app.page.evaluate(value => {
        document.querySelector('.BusyIndicator')?.remove()
        const sign = Object.assign(document.createElement('div'), {
          className: 'BusyIndicator',
          textContent: 'Loading',
        })
        sign.style.opacity = value
        document.body.append(sign)
      }, opacity)
    await show('1')
    expect(await app.settle(1_000)).toEqual({ ready: false, busy: true })
    await show('0')
    expect(await app.settle(5_000)).toEqual({ ready: true, busy: false })
  })
})

describe('a part of a portal that never answers', () => {
  it('is waited for once, with a word about it, and seen again when its content comes after all', async () => {
    const why: string[] = []
    const tell = (event: LiveEvent) => {
      if (event.type === 'waiting') why.push(event.why)
    }
    const app = await open(browser, `${apps.outer}/awkward`, [], null, { tell })
    await app.page.evaluate(() => {
      const frame = document.createElement('iframe')
      frame.src = '/never-answers'
      document.body.prepend(frame)
    })
    expect(await app.settle()).toEqual({ ready: true, busy: false })
    expect(why).toEqual(['A part of the page does not answer.'])
    const before = Date.now()
    await app.settle()
    expect(Date.now() - before).toBeLessThan(3_000)
    await app.page.evaluate(() => {
      document.querySelector('iframe')!.src = '/office'
    })
    await vi.waitFor(async () => expect(await named(app, 'New')).toBeTruthy(), 8_000)
  })
})

describe('an athena screen: framesets, another site, and a form in a shadow root', () => {
  it('finds, fills and looks up fields through all of it', async () => {
    const app = await open(browser, `${apps.outer}/athena`)
    const last = await named(app, 'Last name')
    expect(last.info).toMatchObject({ shadowDepth: 1, required: true, section: 'Contact details' })
    const { selection, hit } = await roundTrip(app, last)
    expect(selection.framePath).toEqual(['[name="GlobalWrapper"]', '[name="frameContent"]'])
    expect(selection.shadowHosts).toEqual(['[id="micro"]'])
    expect(selection.selector).toBe('[name="lastname"]')
    expect(hit).toMatchObject({ matches: 1, chosenId: last.info.id, shadowHostMissing: false })

    await app.perform(last, 'type', 'Example')
    await app.perform(await named(app, 'No email address'), 'check', null)
    await app.perform(await named(app, 'Department'), 'select', 'Main Office')

    const record = (await app.inventory()).filter(({ info }) => info.isRecordData)
    expect(record.map(({ info }) => info.label)).toContain('Patient')
    expect(JSON.stringify(record)).not.toContain('Pat Example')
  })
})

describe('a Lightning screen: nested shadow roots, changing IDs, a hidden copy', () => {
  it('reaches nested fields and custom dropdowns', async () => {
    const app = await open(browser, `${apps.inner}/lightning`)
    const name = await named(app, 'Account Name')
    expect(name.info.shadowDepth).toBe(2)
    const { selection, hit, problems } = await roundTrip(app, name)
    expect(selection.shadowHosts).toHaveLength(2)
    expect(hit.chosenId).toBe(name.info.id)
    expect(problems).toEqual([])

    const wrongHost = await app.lookUp({ ...selection, shadowHosts: ['missing-host', 'x'] })
    expect(wrongHost.hits[0]!.result.shadowHostMissing).toBe(true)

    await app.perform(await named(app, 'Rating'), 'select', 'Warm')
  })
})

describe('awkward cases', () => {
  it('reports each one instead of guessing', async () => {
    const app = await open(browser, `${apps.inner}/awkward`)
    const twin = await named(app, 'Continue')
    const { hit } = await roundTrip(app, twin)
    expect(hit).toMatchObject({ rendered: 1, chosenId: twin.info.id })

    const closed = await named(app, 'Inside closed')
    expect(closed.info.behindClosedShadow).toBe(true)
    expect((await roundTrip(app, closed)).hit.chosenId).toBeNull()

    await expect(app.perform(await named(app, 'Covered'), 'click', null)).rejects.toThrow(
      'covered by div#cover',
    )
    await expect(app.perform(await named(app, 'Upper'), 'type', 'Example')).rejects.toThrow('did not keep')

    const edits = (await app.inventory()).filter(({ info }) => info.label === 'Edit')
    expect(edits.map(({ info }) => info.section)).toEqual(['Billing', 'Shipping'])

    const users = (await app.inventory()).filter(({ info }) => info.label === 'Users')
    expect(users.map(({ info }) => info.menuPath)).toEqual([['Setup'], ['Audit']])

    const plain = await roundTrip(app, await named(app, 'Plain'))
    expect(plain.problems).toEqual([])

    expect(JSON.stringify(await app.inventory())).not.toContain('Do not leak this')
    expect((await app.screen()).main.summary.passwordField).toBe(false)
  })

  it('scrolls a list that only draws the rows in view', async () => {
    const app = await open(browser, `${apps.inner}/awkward`)
    const item = await named(app, 'Item 60 choice')
    await app.perform(item, 'click', null)
  })

  it('notes messages and new windows', async () => {
    const app = await open(browser, `${apps.inner}/awkward`)
    await app.perform(await named(app, 'Ask'), 'click', null)
    await app.perform(await named(app, 'Window'), 'click', null)
    expect(app.takeSurprises().map(({ kind }) => kind)).toEqual(['message', 'new-window'])
  })

  it('counts the events that reached an element', async () => {
    const app = await open(browser, `${apps.inner}/awkward`)
    const city = await named(app, 'City')
    await app.watch(city)
    await app.perform(city, 'type', 'Example')
    expect(await app.events(city)).toMatchObject({ mousedown: 1, change: 1 })
  })
})
