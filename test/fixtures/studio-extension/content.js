;(() => {
  const isTop = window === window.top
  const send = message => chrome.runtime.sendMessage(message).catch(() => undefined)
  const isOurs = event =>
    event.composedPath().some(node => node instanceof Element && node.localName.startsWith('apty-'))
  let mode = null
  let once = false
  let armedAt = 0
  let dropped = false

  // Where this frame sits: one selector per level, asked of the frames around it.
  const allFrames = root =>
    [...root.querySelectorAll('*')].flatMap(node => [
      ...(['iframe', 'frame'].includes(node.localName) ? [node] : []),
      ...(node.shadowRoot ? allFrames(node.shadowRoot) : []),
    ])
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
        { aptyPath: [...(await path), frame.name ? `[name="${frame.name}"]` : frame.localName] },
        '*',
      )
  })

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
        iframesPath: await path,
        shadowRootSelectors,
        screenToken: token(element),
      },
    })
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
        once = false
        pick(event)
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
  const show = async ({ step, workflow, last }) => {
    hide()
    const isMessage = step.stepType === 'FLOATING'
    if (JSON.stringify(await path) !== JSON.stringify(isMessage ? [] : step.element.iframesPath)) return
    let stopped = false
    stopWatching = () => {
      stopped = true
    }
    const until = Date.now() + (step.optionalTimeOut ? step.optionalTimeOut * 1000 : 6000)
    let element = null
    while (!isMessage && !stopped && !element && Date.now() < until) {
      element = lookUp(step.element)
      if (!element) await new Promise(resolve => setTimeout(resolve, 100))
    }
    if (stopped) return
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
        : `<div data-qa="workflow-recovery[${workflow}]-step[${step.order}]"><button>Next</button></div>`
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
    if (message.type === 'mode') {
      mode = message.mode
      armedAt = Date.now()
      drawPill()
    }
    if (message.type === 'pick-once') {
      once = true
    }
    if (message.type === 'show') show(message)
    if (message.type === 'hide') hide()
  })
  send({ type: 'hello', top: isTop })
  // The popup may open after the page did.
  setInterval(() => isTop && send({ type: 'alive' }), 5000)
})()
