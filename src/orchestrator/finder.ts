import type { Assistant, Choice } from '../ai/assistant.js'
import type { AppDriver, Marked } from '../app/driver.js'
import type { FoundRecord, Target } from '../app/screen.js'
import type { PlanStep } from '../core/plan.js'
import { normalise, similarity } from '../core/text.js'
import { AuthoringError, StoppedError, WITHHELD, type ElementInfo } from '../core/types.js'
import { agrees, decide, fits, MAX_CANDIDATES, rank, resembles, type Ranked } from './target.js'
import type { HumanQuestion, Option } from './human.js'

export interface Found {
  target: Target
  how:
    'exact label' | 'AI and labels agree' | 'chosen by you' | 'seen on the way' | 'the record that says this'
}

/** The control is not on the screen, but something harmless can be opened that most likely holds it. */
export interface WayThere {
  open: Target
  reason: string
  /** What the step says where the control has no name of its own. */
  words?: { label: string; name: string; text: string }
}

export interface FinderDeps {
  app: AppDriver
  assistant: Assistant | null
  ask(question: HumanQuestion): Promise<string>
  timeout: number
  /** Whether a step for this one could be made at all. The AI is asked once more when its choice could not. */
  usable?: (target: Target) => Promise<boolean>
  /** Which of these the gate lets through without a question. Missing when nothing more may be opened. */
  harmless?: (targets: Target[]) => Promise<Target[]>
}

/** The words of the application itself often are the best answer to why something does not go on. */
export const saying = (message: string): string => message && `The application says: "${message}"`

export const place = ({ info }: Target): string =>
  [
    info.label ? `${info.kind} "${info.label}"` : info.kind,
    info.beside && `beside "${info.beside}"`,
    info.section && `in ${info.section}`,
    info.menuPath.length > 0 && `under ${info.menuPath.join(' > ')}`,
  ]
    .filter(Boolean)
    .join(' ')

/** Whether its label is a name of its own. What a list offers or shows as chosen are values, often names of records. */
export const hasOwnName = (info: ElementInfo): boolean =>
  !info.isRecordData && info.kind !== 'option' && !WITHHELD.has(info.labelSource)

/** Whether the AI may hear of it. */
const mayBeTold = ({ info }: Target): boolean => hasOwnName(info) && !info.besideIsWithheld

/** What else could carry out the action, for when the labels alone settle nothing. */
function candidatesFor(step: PlanStep, wanted: readonly Target[], offered: readonly Target[]): Target[] {
  const others = wanted.filter(
    item => !offered.includes(item) && (item.info.label || item.info.beside) && fits(step.action, item.info),
  )
  return [...offered, ...others].filter(mayBeTold).slice(0, MAX_CANDIDATES)
}

const askAbout = (assistant: Assistant, step: PlanStep, candidates: Target[], screen: string) =>
  assistant.choose(
    step,
    candidates.map(({ info }) => info),
    screen,
  )

/** Some screens never hold still, so an outdated answer is a reason to look again only this often. */
const MAX_OUTDATED = 2

const stateOf = async (app: AppDriver): Promise<string> =>
  JSON.stringify([
    await app.screenKey(),
    (await app.inventory()).map(({ info }) => [info.kind, info.label, info.section, info.enabled]),
  ])

/** Headings and titles often are the name of a record, so the AI is told the code of the screen or nothing. */
const nameOf = async (app: AppDriver): Promise<string> => (await app.screen()).main.summary.screenToken ?? ''

/** Asks the AI about a coming step while something else is going on. Its answer is kept by the assistant. */
export async function lookAhead(step: PlanStep, app: AppDriver, assistant: Assistant): Promise<void> {
  if (step.kind === 'row' || step.kind === 'cell') return
  const items = await app.inventory()
  const decision = decide(rank(step, items, ({ info }) => info))
  // With nothing like it on this screen, the step belongs to another one.
  if (decision.kind !== 'unsure') return
  await askAbout(assistant, step, candidatesFor(step, items, decision.items), await nameOf(app))
}

/** An AI that is busy or away has no advice. That is no reason to end a run in which a person can answer. */
function forgiving(assistant: Assistant, onTrouble: (message: string) => void): Assistant {
  const none = (error: unknown): Choice => {
    if (!(error instanceof AuthoringError)) throw error
    onTrouble(error.message)
    return { choice: null, reason: '' }
  }
  const { choose, wayTo } = assistant
  return {
    ...assistant,
    choose: (...about) => choose(...about).catch(none),
    ...(wayTo ? { wayTo: (...about) => wayTo(...about).catch(none) } : {}),
  }
}

interface Advice {
  suggestion: Target | null
  agreed: boolean
}

async function askAssistant(
  step: PlanStep,
  ranked: readonly Ranked<Target>[],
  candidates: Target[],
  deps: FinderDeps & { assistant: Assistant },
): Promise<Advice> {
  const screen = await nameOf(deps.app)
  let left = candidates
  for (let tries = 0; tries < 2 && left.length > 0; tries++) {
    const { choice } = await askAbout(deps.assistant, step, left, screen)
    const suggestion = choice === null ? null : (left[choice - 1] ?? null)
    if (!suggestion) break
    if ((await deps.usable?.(suggestion)) ?? true) return { suggestion, agreed: agrees(ranked, suggestion) }
    // It chose something no step can be made for. Without that one, the right one may stand out.
    left = left.filter(item => item !== suggestion)
  }
  return { suggestion: null, agreed: false }
}

const isClosed = (info: ElementInfo): boolean =>
  info.enabled &&
  !info.behindClosedShadow &&
  Boolean(info.label) &&
  (info.expanded === false || (info.kind === 'tab' && info.selected === false))

async function wayTo(step: PlanStep, items: readonly Target[], deps: FinderDeps): Promise<WayThere | null> {
  const { assistant, harmless, app } = deps
  if (!harmless) return null
  const closed = items.filter(({ info }) => !info.isRecordData && isClosed(info))
  // The plan often names the way itself.
  const above = step.menuPath.at(-1)
  const named = above ? closed.filter(({ info }) => similarity(above, info.label) === 1) : []
  const [only] = named.length === 1 ? await harmless(named) : []
  if (only) return { open: only, reason: `"${step.label}" is inside it.` }
  const told = await harmless(closed.filter(mayBeTold).slice(0, MAX_CANDIDATES))
  if (!assistant?.wayTo || told.length === 0) return null
  const { choice } = await assistant.wayTo(
    step,
    told.map(({ info }) => info),
    await nameOf(app),
  )
  const open = choice === null ? null : told[choice - 1]
  return open ? { open, reason: `"${step.label}" is not on the screen and is most likely inside.` } : null
}

/** A record was chosen in a window, and what comes next is on the form behind it: the record has to be handed over. */
async function wayBack(target: Target, { app, harmless }: FinderDeps): Promise<WayThere | null> {
  if (!harmless || (await app.inFront([target])).length > 0) return null
  const arrow = await app.returnArrow(target)
  const [open] = arrow ? await harmless([arrow]) : []
  if (!open) return null
  return {
    open,
    reason: 'The next step is on the form behind the list.',
    words: {
      label: 'the arrow of the chosen row',
      name: 'Take over the chosen record',
      text: 'Click the arrow in the row you chose. This takes the record over into the form.',
    },
  }
}

const optionsFor = (
  listed: readonly Target[],
  suggestion: Target | null,
  marks: readonly Marked[],
): Option[] =>
  listed.map((item, index) => ({
    id: `pick:${index}`,
    label: `${item === suggestion ? 'Suggested: ' : ''}${place(item)}`,
    ...(marks[index]?.box ? { box: marks[index].box } : {}),
  }))

/**
 * Finds the one element a step means, or what has to be opened to get to it, or lets a person say so.
 * Returns null when the step is skipped.
 */
export async function find(step: PlanStep, given: FinderDeps): Promise<Found | WayThere | null> {
  const { app } = given
  let trouble = ''
  const assistant = given.assistant && forgiving(given.assistant, message => (trouble = message))
  const deps = { ...given, assistant }
  let outdated = 0
  for (let attempt = 0; ; attempt++) {
    await app.settle()
    const timeout = attempt === 0 ? deps.timeout : 2_000
    const { items, isPart, isCut } = await look(step, app, timeout)
    const wanted = await narrowRecords(step, items, app)
    const ranked = rank(step, wanted, ({ info }) => info)
    let decision = decide(ranked)
    if (decision.kind === 'certain' && isPart) decision = { kind: 'unsure', items: [decision.item] }
    if (decision.kind === 'twins') {
      // LN leaves a form in the page behind the window that opened over it, with fields of the same name.
      const free = await app.inFront(decision.items)
      if (free.length === 1)
        decision = isPart ? { kind: 'unsure', items: free } : { kind: 'certain', item: free[0]! }
      else if (free.length > 1) decision = { kind: 'twins', items: free }
    }
    if (decision.kind === 'certain')
      return (await wayBack(decision.item, deps)) ?? { target: decision.item, how: 'exact label' }
    if (decision.kind !== 'twins') {
      const found = await recordsNamed(step, items, app)
      const records = found.map(target => asNamed(step, target))
      const [record] = records
      if (record && records.length === 1) {
        if (!found[0]!.isDoubtful) return { target: record, how: 'the record that says this' }
        const buttons = items.filter(({ info }) => info.isRecordData && info.kind === 'button')
        const named = (await app.recordsWith(buttons, step.label, true)).map(target => asNamed(step, target))
        const others = 'items' in decision ? decision.items : []
        decision = { kind: 'unsure', items: [...others, ...named, record] }
      }
      if (records.length > 1) decision = { kind: 'twins', items: records }
    }

    let suggestion: Target | null = null
    let offered: Target[] = 'items' in decision ? decision.items : []
    if (decision.kind !== 'twins' && assistant) {
      const candidates = candidatesFor(step, wanted, offered)
      const before = await stateOf(app)
      const advice = await askAssistant(step, ranked, candidates, { ...deps, assistant })
      // Answers take seconds. One about a screen that is gone is worth nothing, and neither is a "no".
      if (outdated < MAX_OUTDATED && (await stateOf(app)) !== before) {
        outdated++
        continue
      }
      suggestion = advice.suggestion
      if (suggestion && advice.agreed) return { target: suggestion, how: 'AI and labels agree' }
      if (suggestion) offered = [suggestion, ...offered.filter(item => item !== suggestion)]
    }
    if (!suggestion && !ranked.some(({ score }) => score >= 0.55)) {
      const way = await wayTo(step, items, deps)
      if (way) return way
    }

    const { main } = await app.screen()
    const listed = offered.filter(item => item === suggestion || resembles(step, item.info)).slice(0, 6)
    const options = optionsFor(listed, suggestion, await app.mark(listed))
    const why = main.summary.passwordField
      ? 'The application asks for a sign-in. Sign in, then choose "Look again".'
      : main.summary.canvasOnly
        ? 'This screen is drawn as a picture, so its controls cannot be read. Apty cannot attach to them either.'
        : decision.kind === 'twins'
          ? `${listed.length} controls fit equally well.`
          : listed.length > 0
            ? isPart
              ? 'No record was found that says exactly this. One says this and more.'
              : step.section && listed.some(({ info }) => normalise(info.label) === normalise(step.label))
                ? `Nothing with this label is in a part of the screen named "${step.section}".`
                : 'Nothing carries exactly this label.'
            : 'Nothing on this screen fits. Bring the application to the right screen, then choose "Look again".'
    const question: HumanQuestion = {
      stepId: step.id,
      title: `Where is "${step.label}"?`,
      detail: [
        why,
        isCut && 'There is more to scroll through than was looked at.',
        trouble && `The AI could not help: ${trouble}`,
        saying(await app.message()),
      ]
        .filter(Boolean)
        .join(' '),
      options: [
        ...options,
        { id: 'retry', label: 'Look again' },
        { id: 'skip', label: 'Leave this step out' },
        { id: 'stop', label: 'Stop the run' },
      ],
    }
    trouble = ''
    const answer = await deps.ask(question).finally(() => app.clearPointer())
    if (answer === 'stop') throw new StoppedError()
    if (answer === 'skip') return null
    if (answer.startsWith('pick:')) {
      const picked = listed[Number(answer.slice(5))]
      const current = picked && (await app.renew(picked))
      if (current) return { target: current, how: 'chosen by you' }
    }
    if (attempt >= 9) throw new AuthoringError(`"${step.label}" could not be found.`)
  }
}

const isRecord = ({ kind }: PlanStep): boolean => kind === 'row' || kind === 'cell'

/**
 * What is on the screen, with the lists scrolled to where the step's control or record is. A record that says more
 * than its value counts only when none in the whole list says exactly that: "Springfield North" can stand first.
 */
async function look(
  step: PlanStep,
  app: AppDriver,
  timeout: number,
): Promise<{ items: Target[]; isPart: boolean; isCut: boolean }> {
  let isPart = false
  let isCut = false
  const onCut = () => (isCut = true)
  if (!isRecord(step)) {
    const items = await app.inventoryWith(step.label, { timeout, onCut })
    return { items, isPart, isCut }
  }
  const has = async (items: Target[], exactly: boolean) =>
    (await narrowRecords(step, items, app, exactly)).length > 0
  const items = await app.inventoryWith(step.label, {
    timeout,
    onCut,
    isEnough: async found => {
      if (await has(found, true)) return true
      isPart ||= await has(found, false)
      return false
    },
  })
  if (!isPart || (await has(items, true))) return { items, isPart: false, isCut }
  const again = await app.inventoryWith(step.label, { isEnough: found => has(found, false) })
  return { items: again, isPart, isCut }
}

/** For "open this record" the page compares the sample value itself, so no record text comes back. */
async function narrowRecords(
  step: PlanStep,
  items: Target[],
  app: AppDriver,
  exactly = false,
): Promise<Target[]> {
  if (!isRecord(step)) return items
  const data = step.sampleData
  // Without a value to look for, a button in a row is never what "open a record" means.
  const rows = items.filter(
    ({ info }) =>
      info.kind === step.kind ||
      (step.kind === 'cell' && info.isRecordData && (data || info.kind !== 'button')),
  )
  // Any row serves when none is named. Where several fit a name equally well, a person chooses.
  const matching = data ? await app.recordsWith(rows, data, exactly) : rows.slice(0, 1)
  return matching.map(target => asNamed(step, target))
}

/** The label is the plan's own, because the real one is withheld. */
const asNamed = (step: PlanStep, { frame, info }: Target): Target => ({
  frame,
  info: { ...info, label: step.label, isRecordData: true },
})

/**
 * "Select Springfield" can mean a record in a list, although the plan takes it for a control of that name. It has to
 * say exactly that: a missing button "New" is not the record "New York".
 */
async function recordsNamed(step: PlanStep, items: Target[], app: AppDriver): Promise<FoundRecord[]> {
  if (step.kind !== null || step.action !== 'click') return []
  const records = items.filter(({ info }) => info.isRecordData && info.kind !== 'button')
  const cells = records.filter(({ info }) => info.kind !== 'row')
  return app.recordsWith(cells.length > 0 ? cells : records, step.sampleData ?? step.label, true)
}

/** What a step is about since a person corrected it, if the label settles it. That can be a control in a form, too. */
export async function findCorrected(step: PlanStep, app: AppDriver): Promise<Target | null> {
  const items = await app.inventory()
  const decisionWhen = (isControl: boolean) => decide(rank(step, items, ({ info }) => info, isControl))
  const asPlanned = decisionWhen(false)
  if (asPlanned.kind === 'certain') return asPlanned.item
  const control = decisionWhen(true)
  if (control.kind !== 'certain') return null
  // The box beside a record is not what the name of the record means. In a form, the row is known to be one.
  const inRecords = items.filter(({ info }) => info.isRecordData)
  const records = await app.recordsWith(inRecords, step.label, true)
  if (records.length === 0 || records.some(({ isDoubtful }) => !isDoubtful)) return null
  // Words that can be pressed themselves are no heading of a field.
  const pressable = inRecords.filter(
    ({ info }) => info.tag !== 'tr' && ['link', 'button', 'other'].includes(info.kind),
  )
  const named = await app.recordsWith(pressable, step.label, true)
  return named.length === 0 ? control.item : null
}
