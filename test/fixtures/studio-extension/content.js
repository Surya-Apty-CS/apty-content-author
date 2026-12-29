;(() => {
  const isTop = window === window.top
  const send = message => chrome.runtime.sendMessage(message).catch(() => undefined)
  const isOurs = event =>
    event.composedPath().some(node => node instanceof Element && node.localName.startsWith('apty-'))
  let mode = null
  let once = false
  let armedAt = 0
  let pickHold = 0
  let heldUntil = 0
  let isDeaf = false
  let dropped = false

  // Where this frame sits, asked of the frames around it: per level, the selector Studio stores and what it can match.
  const allFrames = root =>
    [...root.querySelectorAll('*')].flatMap(node => [
      ...(['iframe', 'frame'].includes(node.localName) ? [node] : []),
      ...(node.shadowRoot ? allFrames(node.shadowRoot) : []),
    ])
  const attributesOf = frame => [...frame.attributes].map(({ name, value }) => [name, value])
  /** Studio likes an ID, also one that the portal makes anew for every visit. */
  const nameOf = ({ id, name, localName }) =>
    id ? `${localName}[id="${id}"]` : name ? `[name="${name}"]` : localName
  const path = isTop
    ? Promise.resolve([])
    : new Promise(resolve => {
        addEventListener('message', event => event.data?.aptyPath && resolve(event.data.aptyPath))
        const ask = () => parent.postMessage({ aptyWho: true }, '*')
        ask()
        const timer = setInterval(ask, 200)
        setTimeout(() => clearInterval(timer), 5000)
      })
  addEventListener('message', async event => {
    if (!event.data?.aptyWho) return
    const frame = allFrames(document).find(item => item.contentWindow === event.source)
    if (frame)
      event.source.postMessage(
        {
          aptyPath: [
            ...(await path),
            { name: nameOf(frame), tag: frame.localName, attributes: attributesOf(frame) },
          ],
        },
        '*',
      )
  })

  const isInPath = async names => {
    const levels = await path
    return (
      levels.length === names.length &&
      levels.every(({ tag, attributes }, level) => {
        const twin = document.createElement(tag)
        attributes
          .filter(([name]) => name !== 'src')
          .forEach(([name, value]) => twin.setAttribute(name, value))
        return twin.matches(names[level])
      })
    )
  }

  const poor = element => {
    if (element.id)
      return `#${CSS.escape(element.id)}${[...element.classList].map(name => `.${CSS.escape(name)}`).join('')}`
    if (element.getAttribute('name')) return `${element.localName}[name="${element.getAttribute('name')}"]`
    const twins = [...(element.parentNode?.children ?? [])]
    return `${element.localName}:nth-child(${twins.indexOf(element) + 1})`
  }
  const token = element => {
    const win = element.closest('.WindowBase')
    return win
      ? ([...win.querySelectorAll('[id*="-status-td-"]')].map(cell => cell.textContent.trim())[0] ?? null)
      : null
  }
  const isFar = () => {
    if (isTop || parent === top) return false
    try {
      return !top.document
    } catch {
      return true
    }
  }
  /** The answer to a pick does not get to a frame within a frame from another address. */
  const hold = () => {
    if (!isFar()) return
    heldUntil = Date.now() + pickHold
    setTimeout(() => {
      isDeaf = true
    }, pickHold)
  }
  /** While capturing, a step's balloon stands below its element, over whatever is there, until its eye is pressed. */
  const drawCaptured = element => {
    document.querySelector('apty-captured')?.remove()
    const { left, bottom } = element.getBoundingClientRect()
    const card = document.createElement('apty-captured')
    card.style.cssText = `position:fixed;left:${left}px;top:${bottom}px;width:200px;height:70px;background:#fff;border:1px solid;z-index:2147483000`
    card.attachShadow({ mode: 'open' }).innerHTML =
      '<button aria-label="hide-workflow-step">o</button><p>Click here</p>'
    card.shadowRoot.querySelector('button').addEventListener('click', () => card.remove())
    document.documentElement.append(card)
  }
  const pick = async event => {
    const start = event.composedPath()[0]
    const element =
      start.closest('[id^="node-"], button, a, input, select, textarea, [role], label[id]') ?? start
    const shadowRootSelectors = []
    for (let scope = element.getRootNode(); scope instanceof ShadowRoot; scope = scope.host.getRootNode())
      shadowRootSelectors.unshift(
        poor(scope.host).replace(/^record-form:.*|^lightning.*/, match => match.split(':')[0]),
      )
    send({
      type: 'picked',
      label: element.textContent.trim().slice(0, 30),
      element: {
        identificationType: 'ELEMENT_PICKER',
        pickedSelector: poor(element),
        iframesPath: (await path).map(({ name }) => name),
        shadowRootSelectors,
        screenToken: token(element),
      },
    })
    drawCaptured(element)
  }
  for (const type of ['pointerdown', 'mousedown', 'pointerup', 'mouseup', 'click']) {
    addEventListener(
      type,
      event => {
        if ((mode !== 'capturing' && !once) || isOurs(event)) return
        event.preventDefault()
        event.stopImmediatePropagation()
        if (type !== 'click') return
        // The real picker arms a moment late, and misses a pick that comes too early.
        if (!once && !dropped) {
          dropped = true
          return
        }
        if (Date.now() - armedAt < 150) return
        if (Date.now() < heldUntil || isDeaf) return
        once = false
        pick(event)
        hold()
      },
      true,
    )
  }

  let pill = null
  const drawPill = () => {
    if (!isTop) return
    pill?.remove()
    pill = null
    if (!mode) return
    pill = document.createElement('apty-studio-pill')
    pill.style.cssText =
      'position:fixed;right:8px;bottom:8px;z-index:2147483647;background:#fff;border:1px solid'
    pill.attachShadow({ mode: 'open' }).innerHTML =
      `<div data-qa="studio-recording-recording-pill"><span data-qa="studio-recording-recording-status">${mode === 'capturing' ? 'Capturing...' : 'Paused'}</span>
      ${mode === 'capturing' ? '<button data-qa="studio-recording-pause-recording-button">Pause</button>' : '<button data-qa="studio-recording-resume-recording-button">Resume</button>'}
      <button data-qa="studio-recording-stop-recording-button">End</button>
      <label data-qa="studio-recording-capture-multiple-switch"><input type="checkbox" ${multiple ? 'checked' : ''}></label></div>`
    const at = name => pill.shadowRoot.querySelector(`[data-qa="studio-recording-${name}"]`)
    at('pause-recording-button')?.addEventListener('click', () => send({ type: 'mode', mode: 'paused' }))
    at('resume-recording-button')?.addEventListener('click', () => send({ type: 'mode', mode: 'capturing' }))
    at('stop-recording-button').addEventListener('click', () => {
      send({ type: 'mode', mode: null })
      mode = null
      drawPill()
    })
    at('capture-multiple-switch')
      .querySelector('input')
      .addEventListener('change', event => {
        multiple = event.target.checked
      })
    ;(document.body?.localName === 'frameset'
      ? document.documentElement
      : (document.body ?? document.documentElement)
    ).append(pill)
  }
  let multiple = true

  let balloon = null
  let marks = null
  let stopWatching = () => undefined
  const hide = () => {
    stopWatching()
    balloon?.remove()
    marks?.remove()
    balloon = null
    marks = null
  }
  const COLOURS = { COLOR_1: 'red', COLOR_2: 'orange', COLOR_3: 'green', COLOR_4: 'blue', COLOR_5: 'purple' }
  const mark = (element, { highlightType, highlightColor }) => {
    if (!element || highlightType === 'NONE') return
    const box = element.getBoundingClientRect()
    marks = document.createElement('apty-highlight')
    marks.style.cssText = `position:fixed;pointer-events:none;z-index:2147483640;left:${box.left}px;top:${box.top}px;width:${box.width}px;height:${box.height}px;outline:2px solid ${COLOURS[highlightColor]}`
    const name = highlightType === 'FOCUS_ELEMENT' ? 'focus' : 'highlight'
    marks.attachShadow({ mode: 'open' }).innerHTML =
      `<div data-qa="studio-recording-workflow-step-${name}" style="width:100%;height:100%"></div>`
    document.documentElement.append(marks)
  }
  const lookUp = ({ pickedSelector, shadowRootSelectors, screenToken }) => {
    let scope = document
    for (const host of shadowRootSelectors) {
      const next = scope.querySelector(host)?.shadowRoot
      if (!next) {
        scope = document
        break
      }
      scope = next
    }
    const matches = [...scope.querySelectorAll(pickedSelector)]
    const found =
      matches.find(item => item.checkVisibility({ visibilityProperty: true, checkVisibilityCSS: true })) ??
      matches[0]
    if (!found || !found.checkVisibility({ visibilityProperty: true, checkVisibilityCSS: true })) return null
    if (screenToken) {
      const wins = [...document.querySelectorAll('.WindowBase')].filter(
        win => getComputedStyle(win).visibility !== 'hidden',
      )
      if (!wins.some(win => token(win) === screenToken)) return null
    }
    return found
  }
  /** When the parts in the frames have found each other. That begins with the first preview after a page has loaded. */
  let readyAt = 0
  /** The step that a frame has told the page around it about. */
  let shownBelow = null
  if (isTop)
    addEventListener('message', ({ data }) => {
      if (data?.aptyShown) shownBelow = data.aptyShown
    })
  const show = async ({ step, workflow, last, run, frameDelay }) => {
    hide()
    readyAt ||= Date.now() + (isTop ? 0 : frameDelay)
    const isMessage = step.stepType === 'FLOATING'
    const names = isMessage ? [] : step.element.iframesPath
    const isHere = await isInPath(names)
    if (!isHere && !isTop) return
    let stopped = false
    stopWatching = () => {
      stopped = true
    }
    const until = Date.now() + (step.optionalTimeOut ? step.optionalTimeOut * 1000 : 4000)
    if (!isHere) {
      const about = `${run}/${step.order}`
      while (!stopped && shownBelow !== about && Date.now() < until)
        await new Promise(resolve => setTimeout(resolve, 100))
      if (stopped || shownBelow === about) return
      if (step.enableOptional) return send({ type: 'advance', order: step.order })
      // Only the page itself is searched from now on, so this card stays whatever the frame does later.
      balloon = document.createElement('apty-balloon')
      balloon.style.cssText = 'position:fixed;right:20px;top:20px;width:60px;height:20px;background:#fdd'
      balloon.attachShadow({ mode: 'open' }).innerHTML =
        `<div data-qa="workflow-recovery[${workflow}]-step[${step.order}]"></div>`
      document.documentElement.append(balloon)
      return
    }
    let element = null
    while (!isMessage && !stopped && !element && Date.now() < until) {
      element = Date.now() < readyAt ? null : lookUp(step.element)
      if (!element) await new Promise(resolve => setTimeout(resolve, 100))
    }
    if (stopped || (!element && !isTop)) return
    if (!isTop) top.postMessage({ aptyShown: `${run}/${step.order}` }, '*')
    if (!element && step.enableOptional) return send({ type: 'advance', order: step.order })
    if (step.scrollToElement) element?.scrollIntoView({ block: 'nearest' })
    balloon = document.createElement('apty-balloon')
    const box = element?.getBoundingClientRect()
    const { autoPosition, toolPosition } = step
    const left = autoPosition || toolPosition !== 'RIGHT' ? (box?.left ?? 20) : box.right + 8
    const vertical =
      !autoPosition && toolPosition === 'TOP'
        ? `bottom:${innerHeight - box.top + 6}px`
        : `top:${Math.min(innerHeight - 60, (box?.bottom ?? 20) + 4)}px`
    const at = step.popupPosition ?? { x: 50, y: 50 }
    balloon.style.cssText = isMessage
      ? `position:fixed;z-index:2147483646;background:#ffd;border:1px solid;padding:4px;left:${at.x}%;top:${at.y}%;transform:translate(-${at.x}%,-${at.y}%)`
      : `position:fixed;z-index:2147483646;background:#ffd;border:1px solid;padding:4px;left:${Math.max(4, Math.min(innerWidth - 220, left))}px;${vertical}`
    balloon.attachShadow({ mode: 'open' }).innerHTML =
      element || isMessage
        ? `<div data-qa="studio-recording-${isMessage ? 'floating-' : ''}step-balloon"><p></p><button data-qa="studio-recording-step-balloon-${last ? 'done' : 'next'}-button">${last ? 'Done' : 'Next'}</button></div>`
        : `<div data-qa="workflow-recovery[${workflow}]-step[${step.order}]"></div>`
    document.documentElement.append(balloon)
    const advance = () => {
      stopWatching()
      hide()
      send({ type: 'advance', order: step.order })
    }
    if (!element && !isMessage) return
    mark(element, step)
    const inner = balloon.shadowRoot.querySelector('div')
    inner.setAttribute('data-apty-workflow-step', step.locales[0].name)
    inner.querySelector('p').textContent = step.locales[0].name
    inner.querySelector('button').addEventListener('click', advance)
    for (const { displayAs, locales } of step.ctas) {
      const extra = document.createElement(displayAs === 'BUTTON' ? 'button' : 'a')
      extra.textContent = locales[0].label
      extra.addEventListener('click', () => send({ type: 'pressed-extra' }))
      inner.append(extra)
    }
    const events = {
      CLICK_ELEMENT: 'mousedown',
      CHANGE_ELEMENT: 'change',
      MOUSEOVER_ELEMENT: 'mouseover',
      MOUSE_RIGHT_CLICK: 'contextmenu',
    }
    if (isMessage) return
    const types = step.advanceOn.map(name => events[name]).filter(Boolean)
    types.forEach(type => element.addEventListener(type, advance))
    stopWatching = () => types.forEach(type => element.removeEventListener(type, advance))
  }

  chrome.runtime.onMessage.addListener(message => {
    pickHold = message.pickHold
    if (message.type === 'mode') {
      if (mode !== message.mode) isDeaf = false
      mode = message.mode
      armedAt = Date.now()
      drawPill()
    }
    if (message.type === 'pick-once') {
      once = true
      isDeaf = false
    }
    if (message.type === 'show') show(message)
    if (message.type === 'hide') hide()
  })
  send({ type: 'hello', top: isTop })
  // The popup may open after the page did.
  setInterval(() => isTop && send({ type: 'alive' }), 5000)
})()
