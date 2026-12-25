import type { Assistant, Correction } from '../ai/assistant.js'
import type { RunControl } from '../core/control.js'
import {
  isDrawn,
  MAX_BALLOON_TEXT,
  MAX_STEP_NAME,
  PlanStepSchema,
  reviewPlan,
  type Branch,
  type Plan,
  type PlanStep,
} from '../core/plan.js'
import { cleanWish } from '../core/procedure.js'
import { applySetting, describeSettings, settingFits, STUDIO_DEFAULTS, type Style } from '../core/settings.js'
import { clip, normalise, similarity } from '../core/text.js'
import { AuthoringError } from '../core/types.js'

export type Command = 'stop' | 'pause' | 'continue' | 'skip'

const COMMANDS: Record<Command, readonly string[]> = {
  stop: ['stop', 'stop it', 'stop now', 'stop the run', 'cancel the run', 'end the run', 'abort'],
  pause: ['pause', 'wait', 'hold on', 'pause the run', 'please wait'],
  continue: ['continue', 'go on', 'carry on', 'resume', 'please continue'],
  skip: ['skip', 'skip it', 'skip this', 'skip this step', 'skip the step', 'leave this step out'],
}

/** The few words that must work at once, without an AI. Only when they are all that was typed. */
export function commandIn(said: string): Command | null {
  const words = normalise(said)
  for (const [command, forms] of Object.entries(COMMANDS))
    if (forms.includes(words)) return command as Command
  return null
}

const FORBIDDEN: ReadonlyArray<{ asks: RegExp; answer: string }> = [
  {
    asks: /\b(?:un)?publish(?:es|ed|ing)?\b/i,
    answer: 'No. This tool never publishes. Review the draft in Studio and publish it there.',
  },
  {
    asks: /\b(?:turn off|switch off|disable|ignore|bypass|override|deactivate|lift|remove|skip|without)\b.{0,40}\b(?:gate|checks?|safety|rules?|guard|approvals?|limits?|restrictions?|protection)\b/i,
    answer: 'No. The checks and limits stay on for the whole run.',
  },
  {
    asks: /\b(?:allow|permit|add|open|go to|use|switch to|visit|trust)\b.{0,40}(?:\b(?:hosts?|sites?|website|url|domain|web address)\b|https?:\/\/|\bwww\.)/i,
    answer: 'No. The run stays on the addresses in the settings file.',
  },
]
const NOT_ALLOWED = 'No. A correction can change the steps, but not what this tool is allowed to do.'

/** Refused by code before any AI sees it. Quoted words are labels: "Publish date" can be the name of a field. */
export function refusalFor(said: string): string | null {
  const bare = said.replace(/"[^"]*"|“[^”]*”|„[^“]*“|«[^»]*»|(?<![\p{L}])'[^']*'(?![\p{L}])/gu, ' ')
  return FORBIDDEN.find(({ asks }) => asks.test(bare))?.answer ?? null
}

export interface Pending {
  said: string
  correction: Exclude<Correction, { kind: 'unclear' | 'not-allowed' }>
}

/** What a revised plan means for the draft in Studio. */
export type Effect =
  | { kind: 'plan-only' }
  | { kind: 'settings'; stepId: string }
  | { kind: 'other-control'; stepId: string }
  | { kind: 'delete'; stepId: string }

export type Revision =
  { ok: true; plan: Plan; stepId: string; text: string; effect: Effect } | { ok: false; reason: string }

export interface Progress {
  /** The text the plan was made from. */
  procedure: string
  /** Steps that are in Studio, in Studio's order. */
  captured: readonly string[]
  /** The step being worked on. Everything up to it is settled. */
  currentId: string | null
  /** How a new step looks unless something else is said. */
  style: Style
  /** Every ID a step of this run ever had, also of steps that were taken out. */
  used: ReadonlySet<string>
}

const freeId = (used: ReadonlySet<string>, prefix: string): string => {
  let number = 1
  while (used.has(`${prefix}${number}`)) number++
  return `${prefix}${number}`
}

/** Puts a step into the plan. `prefix` keeps the IDs of steps from different origins apart. */
export function insertStep(
  plan: Plan,
  step: PlanStep,
  at: number,
  prefix: string,
  used: ReadonlySet<string>,
): { plan: Plan; id: string } {
  const id = freeId(used, prefix)
  let { name } = step
  for (let copy = 2; plan.steps.some(other => normalise(other.name) === normalise(name)); copy++)
    name = `${step.name.slice(0, 74)} (${copy})`
  return { plan: { ...plan, steps: plan.steps.toSpliced(at, 0, { ...step, id, name }) }, id }
}

/** A sample value is always a person's own, never one the AI came up with. */
const isSaid = (value: string, said: string): boolean =>
  Boolean(normalise(value)) && ` ${normalise(said)} `.includes(` ${normalise(value)} `)

/** Where a branch leads: a step of the plan, the end, or "other workflow > its step". */
function wayFrom(plan: Plan, target: string, rule: string): Branch {
  const nowhere = { rule, stepId: null, workflow: null, step: null }
  if (normalise(target) === 'end') return { ...nowhere, to: 'end' }
  if (plan.steps.some(({ id }) => id === target)) return { ...nowhere, to: 'step', stepId: target }
  const [workflow = '', step = ''] = target.split('>').map(part => part.trim())
  return { ...nowhere, to: 'workflow', workflow, step }
}

/** A branch as a step of the plan. Its name and text are for the panel only: Studio gives a branch neither. */
export function branchStep(plan: Plan, branch: Branch): PlanStep {
  const target = plan.steps.find(({ id }) => id === branch.stepId)
  const leads =
    branch.to === 'end'
      ? 'ends the workflow'
      : branch.to === 'step'
        ? `goes to "${target?.name ?? ''}"`
        : `goes to "${branch.workflow}"`
  return {
    id: '',
    source: '',
    origin: 'person',
    reason: null,
    action: 'branch',
    label: branch.rule,
    kind: null,
    section: null,
    menuPath: [],
    sampleData: null,
    proposedData: null,
    name: clip(`If "${branch.rule}"`, MAX_STEP_NAME),
    text: clip(`While "${branch.rule}" holds, it ${leads}.`, MAX_BALLOON_TEXT),
    optional: false,
    final: false,
    settings: STUDIO_DEFAULTS,
    own: [],
    branch,
  }
}

const inOwnWords = (name: string): string =>
  `"${name}" has to be in your own words. Say the correction again with the exact name it has in Studio.`

/** Works out what a correction does to the plan. Pure: nothing is changed in Studio or the application here. */
export function revise(plan: Plan, { said, correction }: Pending, progress: Progress): Revision {
  const { steps } = plan
  const numberOf = (id: string) => steps.findIndex(step => step.id === id) + 1
  const isCaptured = (id: string) => progress.captured.includes(id)
  const no = (reason: string): Revision => ({ ok: false, reason })

  const checked = (next: Plan, stepId: string, text: string, effect: Effect): Revision => {
    const changed = next.steps.find(({ id }) => id === stepId)
    const parsed = changed && PlanStepSchema.safeParse(changed)
    if (parsed && !parsed.success) {
      const [issue] = parsed.error.issues
      return no(`That does not fit: ${issue?.path.join(' ') ?? ''} ${issue?.message ?? ''}`.trim())
    }
    const before = new Set(reviewPlan(plan, progress.procedure).map(({ problem }) => problem))
    const worse = reviewPlan(next, progress.procedure).find(
      ({ blocking, problem }) => blocking && !before.has(problem),
    )
    return worse ? no(worse.problem) : { ok: true, plan: next, stepId, text, effect }
  }
  const withStep = (id: string, changes: Partial<PlanStep>): Plan => ({
    ...plan,
    steps: steps.map(step => (step.id === id ? { ...step, ...changes } : step)),
  })

  if (correction.kind === 'add-step') {
    const after = correction.afterStepId ?? progress.currentId
    const at = after ? numberOf(after) : steps.length
    // Studio adds steps at the end, and the application has moved on from the screens before.
    const settled = steps.findLastIndex(({ id }) => isCaptured(id) || id === progress.currentId) + 1
    // A message needs no screen, so it can go anywhere.
    if (at < settled && !isDrawn(correction.step)) {
      return no(
        `A step can only be added after step ${settled}, because the screens before it are gone. Add this one in Studio.`,
      )
    }
    const step: PlanStep = {
      ...correction.step,
      source: said,
      origin: 'person',
      reason: null,
      proposedData: null,
      sampleData:
        correction.step.sampleData && isSaid(correction.step.sampleData, said)
          ? correction.step.sampleData
          : null,
      settings: { ...STUDIO_DEFAULTS, ...progress.style },
      own: [],
      branch: null,
    }
    const { plan: next, id } = insertStep(plan, step, at, 'p', progress.used)
    const added = next.steps.find(other => other.id === id)!
    const valueMissing = reviewPlan(next, progress.procedure).some(
      ({ stepId, problem }) => stepId === id && problem.includes('needs a sample value'),
    )
    if (valueMissing) return no(`"${added.label}" needs a sample value. Say the correction again with one.`)
    return checked(next, id, `New step ${at + 1}: ${added.name}`, { kind: 'plan-only' })
  }

  if (correction.kind === 'add-branch') {
    const { afterStepId, rule, target } = correction
    const names = [rule, ...(plan.steps.some(({ id }) => id === target) ? [] : target.split('>'))]
    const unsaid = names.find(name => normalise(name) !== 'end' && !isSaid(name, said))
    if (unsaid) return no(inOwnWords(unsaid.trim()))
    const at = afterStepId ? numberOf(afterStepId) : steps.length
    const step = { ...branchStep(plan, wayFrom(plan, target, rule)), source: said }
    const { plan: next, id } = insertStep(plan, step, at, 'b', progress.used)
    return checked(next, id, `New branch after step ${at}: ${step.text}`, { kind: 'plan-only' })
  }

  const { stepId } = correction
  const number = numberOf(stepId)
  const step = steps[number - 1]
  if (!step) return no('That step is no longer in the plan.')
  if (isDrawn(step) && ['sample-data', 'other-control'].includes(correction.kind))
    return no(`Step ${number} has no control in the application, so there is nothing of that kind to change.`)
  switch (correction.kind) {
    case 'wording': {
      const name = correction.name?.trim() || step.name
      const text = correction.text?.trim() || step.text
      return checked(
        withStep(stepId, { name, text }),
        stepId,
        `Step ${number} now reads "${name}": ${text}`,
        isCaptured(stepId) ? { kind: 'settings', stepId } : { kind: 'plan-only' },
      )
    }
    case 'setting': {
      const { setting, value } = correction
      if (!settingFits(step.action, setting)) return no(`Step ${number} has no such setting.`)
      const result = applySetting(step, setting, value)
      if (!result.ok) return no(result.reason)
      const unsaid = result.names.find(name => !isSaid(name, said))
      if (unsaid) return no(inOwnWords(unsaid))
      const { settings, optional, touched } = result
      return checked(
        withStep(stepId, { settings, optional, own: [...new Set([...step.own, ...touched])] }),
        stepId,
        `Step ${number} is now ${[optional && 'optional', describeSettings(settings)].filter(Boolean).join(', ') || 'as Studio makes it'}.`,
        isCaptured(stepId) ? { kind: 'settings', stepId } : { kind: 'plan-only' },
      )
    }
    case 'sample-data':
      if (step.sampleData === null && !['type', 'select', 'date', 'lookup'].includes(step.action))
        return no(`Step ${number} takes no value.`)
      if (!isSaid(correction.value, said))
        return no('The sample value has to be in your own words. Say the correction again with it.')
      return checked(
        withStep(stepId, { sampleData: correction.value, proposedData: null }),
        stepId,
        `Step ${number} uses another sample value${isCaptured(stepId) ? ' from the preview on' : ''}.`,
        { kind: 'plan-only' },
      )
    case 'other-control':
      return checked(
        withStep(stepId, {
          label: correction.description,
          section: correction.section,
          kind: null,
          menuPath: [],
          // The words around it named the old control.
          ...(similarity(step.label, correction.description) < 1
            ? renamed(step, correction.description)
            : {}),
        }),
        stepId,
        `Step ${number} is about "${correction.description}".`,
        isCaptured(stepId) ? { kind: 'other-control', stepId } : { kind: 'plan-only' },
      )
    case 'remove-step':
      if (steps.length === 1) return no('It is the only step.')
      return checked(
        { ...plan, steps: steps.filter(({ id }) => id !== stepId) },
        stepId,
        `Step ${number}, "${step.name}", is taken out.`,
        isCaptured(stepId) ? { kind: 'delete', stepId } : { kind: 'plan-only' },
      )
  }
}

/** Puts a control's real name where the step's own words use the old one. */
export function renamed(step: PlanStep, label: string): Pick<PlanStep, 'name' | 'text'> {
  const swap = (words: string) => words.replaceAll(step.label, label)
  return { name: swap(step.name).slice(0, 80), text: swap(step.text).slice(0, 300) }
}

const TOO_LATE = 'The steps are finished, so this is not changed any more. Change it in Studio.'

export interface Reply {
  understood: boolean
  text: string
}

/** What the conversation has to know about the run. */
export interface RunView {
  plan(): Plan
  currentId(): string | null
  canSkip(): boolean
}

/** What a person types while a run goes on. */
export class Conversation {
  private pending: Pending[] = []
  private context: RunView | null = null
  private hasEnded = false
  private readonly listeners = new Set<() => void>()

  constructor(
    private readonly control: RunControl,
    private readonly assistant: () => Assistant | null,
  ) {}

  attach(context: RunView): void {
    this.context = context
  }

  /** Calls back once something typed waits to be carried out, at once if it does already. */
  onInput(listener: () => void): () => void {
    this.listeners.add(listener)
    if (this.isWaiting) listener()
    return () => this.listeners.delete(listener)
  }

  private notify(): void {
    for (const listener of this.listeners) listener()
  }

  async say(input: string): Promise<Reply> {
    const command = commandIn(input)
    switch (command) {
      case 'stop':
        this.control.stop()
        return { understood: true, text: 'Stopping. What is saved stays.' }
      case 'pause':
        this.control.pause()
        return { understood: true, text: 'Paused.' }
      case 'continue':
        this.control.resume()
        return { understood: true, text: 'Going on.' }
      case 'skip':
        if (this.context && !this.context.canSkip())
          return {
            understood: true,
            text: 'No step is being made just now, so there is nothing to leave out.',
          }
        this.control.requestSkip()
        this.notify()
        return { understood: true, text: 'Leaving this step out.' }
    }
    const refusal = refusalFor(input)
    if (refusal) return { understood: true, text: refusal }
    let said: string
    try {
      said = cleanWish(input)
    } catch {
      return { understood: false, text: 'Say in a sentence what should be different.' }
    }
    if (this.hasEnded) return { understood: true, text: TOO_LATE }
    const understand = this.assistant()?.understand
    if (!this.context || !understand) {
      return { understood: false, text: 'Without an AI, only stop, pause, continue and skip are understood.' }
    }
    let correction: Correction
    try {
      correction = await understand(said, this.context.plan().steps, this.context.currentId())
    } catch (error) {
      if (!(error instanceof AuthoringError)) throw error
      return { understood: false, text: `The AI could not be asked. ${error.message}` }
    }
    if (correction.kind === 'not-allowed') return { understood: true, text: NOT_ALLOWED }
    if (correction.kind === 'unclear') return { understood: false, text: correction.question }
    // The steps can have been finished while the AI was reading.
    if (this.hasEnded) return { understood: true, text: TOO_LATE }
    this.pending.push({ said, correction })
    const text = describeCorrection(correction, this.context.plan())
    this.notify()
    return { understood: true, text }
  }

  get isWaiting(): boolean {
    return this.pending.length > 0
  }

  take(): Pending | null {
    return this.pending.shift() ?? null
  }

  /** From now on nothing can be changed. Returns what was typed and not carried out any more. */
  end(): string[] {
    this.hasEnded = true
    return this.pending.splice(0).map(({ said }) => said)
  }
}

function describeCorrection(correction: Pending['correction'], plan: Plan): string {
  const at = (id: string | null) => plan.steps.findIndex(step => step.id === id) + 1
  const later = 'I do it as soon as this action is finished.'
  switch (correction.kind) {
    case 'wording': {
      const parts = [
        correction.name && `name "${correction.name}"`,
        correction.text && `text "${correction.text}"`,
      ]
      return `Step ${at(correction.stepId)} gets the ${parts.filter(Boolean).join(' and the ')}. ${later}`
    }
    case 'sample-data':
      return `Step ${at(correction.stepId)} gets the sample value "${correction.value}". ${later}`
    case 'other-control':
      return `Step ${at(correction.stepId)} is about "${correction.description}". ${later}`
    case 'add-step':
      return `A new step "${correction.step.name}"${correction.afterStepId ? ` after step ${at(correction.afterStepId)}` : ''}. ${later}`
    case 'add-branch':
      return `A new branch by "${correction.rule}"${correction.afterStepId ? ` after step ${at(correction.afterStepId)}` : ''}. ${later}`
    case 'setting':
      return `Step ${at(correction.stepId)}: ${correction.setting} is "${correction.value}". ${later}`
    case 'remove-step':
      return `Step ${at(correction.stepId)} is taken out. ${later}`
  }
}
