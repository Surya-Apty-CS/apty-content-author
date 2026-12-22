import type { Assistant } from '../ai/assistant.js'
import type { AppDriver, Target } from '../app/driver.js'
import type { PlanStep } from '../core/plan.js'
import { similarity } from '../core/text.js'
import { AuthoringError, StoppedError } from '../core/types.js'
import { fits, agrees, decide, MAX_CANDIDATES, rank } from './target.js'
import type { HumanQuestion, Option } from './human.js'

export interface Found {
  target: Target
  how: 'exact label' | 'AI and labels agree' | 'chosen by you'
}

export interface FinderDeps {
  app: AppDriver
  assistant: Assistant | null
  ask(question: HumanQuestion): Promise<string>
  timeout: number
}

const place = ({ info }: Target): string =>
  [
    `${info.kind} "${info.label}"`,
    info.section && `in ${info.section}`,
    info.menuPath.length > 0 && `under ${info.menuPath.join(' > ')}`,
  ]
    .filter(Boolean)
    .join(' ')

/** Finds the one element a step means, or lets a person say so. Returns null when the step is skipped. */
export async function find(step: PlanStep, deps: FinderDeps): Promise<Found | null> {
  const { app } = deps
  for (let attempt = 0; ; attempt++) {
    await app.settle()
    const items = await app.inventoryWith(step.label, { timeout: attempt === 0 ? deps.timeout : 2_000 })
    const wanted = await narrowRecords(step, items, app)
    const ranked = rank(step, wanted, ({ info }) => info)
    const decision = decide(ranked)
    if (decision.kind === 'certain') return { target: decision.item, how: 'exact label' }

    let suggestion: Target | null = null
    let offered: Target[] = 'items' in decision ? decision.items : []
    if (decision.kind !== 'twins' && deps.assistant) {
      // Labels alone found little, so the AI also sees what else could carry out the action.
      const others = wanted.filter(
        item =>
          !offered.includes(item) &&
          item.info.label &&
          !item.info.isRecordData &&
          fits(step.action, item.info),
      )
      const candidates = [...offered, ...others].slice(0, MAX_CANDIDATES)
      if (candidates.length > 0) {
        const { main } = await app.screen()
        const answer = await deps.assistant.choose(
          step,
          candidates.map(({ info }) => info),
          main.summary.heading || main.summary.title,
        )
        suggestion = answer.choice === null ? null : candidates[answer.choice - 1]!
        if (suggestion && agrees(ranked, suggestion))
          return { target: suggestion, how: 'AI and labels agree' }
        if (suggestion) offered = [suggestion, ...offered.filter(item => item !== suggestion)]
      }
    }

    const { main } = await app.screen()
    const listed = offered
      .filter(item => item === suggestion || similarity(step.label, item.info.label) > 0)
      .slice(0, 6)
    const options: Option[] = listed.map((item, index) => ({
      id: `pick:${index}`,
      label: `${item === suggestion ? 'Suggested: ' : ''}${place(item)}`,
    }))
    const why = main.summary.passwordField
      ? 'The application asks for a sign-in. Sign in, then choose "Look again".'
      : main.summary.canvasOnly
        ? 'This screen is drawn as a picture, so its controls cannot be read. Apty cannot attach to them either.'
        : decision.kind === 'twins'
          ? `${listed.length} controls fit equally well.`
          : listed.length > 0
            ? 'Nothing carries exactly this label.'
            : 'Nothing on this screen fits. Bring the application to the right screen, then choose "Look again".'
    const answer = await deps.ask({
      stepId: step.id,
      title: `Where is "${step.label}"?`,
      detail: why,
      options: [
        ...options,
        { id: 'retry', label: 'Look again' },
        { id: 'skip', label: 'Leave this step out' },
        { id: 'stop', label: 'Stop the run' },
      ],
    })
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

/** For "open this record" the page compares the sample value itself, so no record text comes back. */
async function narrowRecords(step: PlanStep, items: Target[], app: AppDriver): Promise<Target[]> {
  if (step.kind !== 'row' && step.kind !== 'cell') return items
  const data = step.sampleData
  // Without a value to look for, a button in a row is never what "open a record" means.
  const rows = items.filter(
    ({ info }) =>
      info.kind === step.kind ||
      (step.kind === 'cell' && info.isRecordData && (data || info.kind !== 'button')),
  )
  const matching: Target[] = []
  for (const row of rows) {
    if (!data || (await app.frames.call(row.frame, 'valueMatches', row.info.id, data))) matching.push(row)
  }
  const first = matching[0]
  if (!first) return []
  // Any row serves when none is named. The label is the plan's own, because the real one is withheld.
  return [{ frame: first.frame, info: { ...first.info, label: step.label, isRecordData: true } }]
}
