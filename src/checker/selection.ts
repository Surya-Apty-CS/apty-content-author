import type { AppDriver } from '../app/driver.js'
import type { StoredLookup, Target } from '../app/screen.js'
import type { CheckResult, SelectorProblem, StoredSelection } from '../core/types.js'
import { isPassingFrame } from '../page/selectors.js'
import { getProfile, type ProfileOverrides } from '../profiles/index.js'

export interface SelectionReview {
  checks: CheckResult[]
  passed: boolean
}

export interface SelectionFacts {
  lookup: StoredLookup
  problems: SelectorProblem[]
  /** The element the step is meant for, and the frame it is in. */
  wanted: { id: number; sameFrame: (index: number) => boolean }
  behindClosedShadow: boolean
  keepsHiddenCopies: boolean
  /** No steadier selector exists for this element. */
  nothingBetter: boolean
}

const plural = (count: number, one: string): string => `${count} ${one}${count === 1 ? '' : 's'}`

/** The four checks on where a stored selector leads. Pure, so that every case can be tested. */
export function reviewSelection(facts: SelectionFacts): SelectionReview {
  const { lookup, problems, wanted } = facts
  const checks: CheckResult[] = []
  const usable = lookup.hits.filter(({ result }) => result.rendered > 0 && result.chosenId !== null)
  const index = lookup.hits.findIndex(
    ({ result }, at) => wanted.sameFrame(at) && result.chosenId === wanted.id && result.chosenRendered,
  )
  const hit = index >= 0 ? lookup.hits[index]!.result : null
  const problem = lookup.hits.map(({ result }) => result.problem).find(Boolean)

  checks.push(
    hit
      ? { name: 'identity', status: 'pass', detail: 'Apty lands on the element that was meant.' }
      : {
          name: 'identity',
          status: 'fail',
          detail:
            problem ??
            (usable.length > 0 ? 'Apty would land on another element.' : 'Apty would find nothing.'),
        },
  )

  if (usable.length > 1) {
    checks.push({
      name: 'only-one',
      status: 'fail',
      detail: `It matches in ${usable.length} frames, so the balloon would show twice.`,
    })
  } else if (!hit || hit.rendered > 1) {
    checks.push({
      name: 'only-one',
      status: 'fail',
      detail: hit ? `It matches ${plural(hit.rendered, 'visible element')}.` : 'There is no single match.',
    })
  } else if (hit.matches > 1) {
    checks.push({
      name: 'only-one',
      status: facts.keepsHiddenCopies ? 'pass' : 'caution',
      detail: `One visible match and ${plural(hit.matches - 1, 'hidden copy').replace('copys', 'copies')}. Apty takes the visible one.`,
    })
  } else checks.push({ name: 'only-one', status: 'pass', detail: 'It matches one element.' })

  if (facts.behindClosedShadow) {
    checks.push({
      name: 'right-place',
      status: 'fail',
      detail: 'The element is inside a closed shadow root, which Apty cannot enter during playback.',
    })
  } else if (lookup.frames === 0) {
    checks.push({ name: 'right-place', status: 'fail', detail: 'The stored frame is not on the screen.' })
  } else if (lookup.hits.some(({ result }) => result.shadowHostMissing)) {
    checks.push({
      name: 'right-place',
      status: 'fail',
      detail: 'A stored component around the element is missing.',
    })
  } else if (lookup.hits.every(({ result }) => !result.onCapturedScreen)) {
    checks.push({ name: 'right-place', status: 'fail', detail: 'The step is tied to another screen.' })
  } else checks.push({ name: 'right-place', status: 'pass', detail: 'Its frame and screen are right.' })

  const serious = problems.filter(({ problem: text }) => !text.includes('position'))
  const describe = (list: SelectorProblem[]) =>
    list.map(({ part, problem: text }) => `${part} ${text}`).join('; ')
  if (serious.length > 0) checks.push({ name: 'lasting', status: 'fail', detail: describe(serious) })
  else if (problems.length > 0) {
    checks.push({
      name: 'lasting',
      status: facts.nothingBetter ? 'caution' : 'fail',
      detail: describe(problems),
    })
  } else checks.push({ name: 'lasting', status: 'pass', detail: 'Nothing in it is known to change.' })

  return { checks, passed: checks.every(({ status }) => status !== 'fail') }
}

/** The path a step should have: what lasts in the stored one, and otherwise our own name for that frame. */
export function lastingPath(
  stored: readonly string[],
  own: readonly string[],
): { path: string[]; isPassing: boolean } {
  if (stored.length !== own.length) return { path: [...own], isPassing: false }
  const path = stored.map((name, level) => {
    const better = own[level]!
    return isPassingFrame(name) && !isPassingFrame(better) ? better : name
  })
  return { path, isPassing: path.some(isPassingFrame) }
}

/**
 * Whether the frames around the element are still found when the page has loaded again. On the page it was captured
 * on, a path always fits.
 */
export function reviewPath(
  review: SelectionReview,
  stored: readonly string[],
  own: readonly string[],
): SelectionReview {
  const place = review.checks.find(({ name }) => name === 'right-place')
  const { path, isPassing } = lastingPath(stored, own)
  const isWrong = stored.length === own.length && path.some((name, level) => name !== stored[level])
  if (place?.status !== 'pass' || (!isWrong && !isPassing)) return review
  const text = 'A frame around it is named by something that changes between visits'
  const checks = review.checks.map(check =>
    check === place
      ? {
          name: place.name,
          status: isWrong ? ('fail' as const) : ('caution' as const),
          detail: isWrong ? `${text}.` : `${text}, and it has no better name.`,
        }
      : check,
  )
  return { checks, passed: review.passed && !isWrong }
}

const isBareTag = (selector: string): boolean => /^[a-z][\w-]*$/i.test(selector.trim())

/**
 * What may change about a selector. A bare tag is fine inside a component, whose own selector tells it apart,
 * but on a page it is whatever comes first.
 */
export async function lastingProblems(
  app: AppDriver,
  target: Target,
  selector: string,
): Promise<SelectorProblem[]> {
  const problems = await app.problems(target, selector)
  if (target.info.shadowDepth > 0 || !isBareTag(selector)) return problems
  return [
    ...problems,
    { part: selector, problem: 'names only a type of element, so it depends on its position' },
  ]
}

export async function checkSelection(
  app: AppDriver,
  selection: StoredSelection,
  target: Target,
  overrides: ProfileOverrides,
  nothingBetter: boolean,
): Promise<SelectionReview> {
  const [lookup, problems, { profileId }] = await Promise.all([
    app.lookUp(selection),
    lastingProblems(app, target, selection.selector),
    app.frames.call(target.frame, 'identity'),
  ])
  return reviewSelection({
    lookup,
    problems,
    wanted: { id: target.info.id, sameFrame: at => lookup.hits[at]?.frame === target.frame },
    behindClosedShadow: target.info.behindClosedShadow,
    keepsHiddenCopies: getProfile(profileId, overrides).keepsHiddenCopies,
    nothingBetter,
  })
}

export interface Proof {
  selection: StoredSelection
  review: SelectionReview
}

/** Our own steadiest selector that is shown to work right now. The first is best; `null` when none works. */
export async function prove(
  app: AppDriver,
  target: Target,
  overrides: ProfileOverrides,
  except: ReadonlySet<string> = new Set(),
): Promise<Proof | null> {
  let fallback: Proof | null = null
  for (const proposal of await app.proposals(target)) {
    if (except.has(proposal.selector)) continue
    const selection = await app.selectionFor(target, proposal.selector)
    const review = await checkSelection(
      app,
      selection,
      target,
      overrides,
      proposal.positional || isBareTag(proposal.selector),
    )
    if (!review.passed) continue
    if (review.checks.every(({ status }) => status === 'pass')) return { selection, review }
    fallback ??= { selection, review }
  }
  return fallback
}
