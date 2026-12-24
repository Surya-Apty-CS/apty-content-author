import { generic } from './generic.js'
import {
  inforCsd,
  inforCsi,
  inforFsm,
  inforHrTalent,
  inforLn,
  inforM3,
  inforOnRamp,
  inforPortal,
} from './infor.js'
import { athena, dynamics, oracle, salesforce, serviceNow, workday } from './others.js'
import type { AppProfile } from './types.js'

export type { AppProfile } from './types.js'

/** Order matters: the first profile whose marker is present wins, so shells come after what they hold. */
export const PROFILES: readonly AppProfile[] = [
  inforLn,
  inforM3,
  inforCsi,
  inforOnRamp,
  inforCsd,
  inforFsm,
  inforHrTalent,
  inforPortal,
  athena,
  salesforce,
  workday,
  dynamics,
  serviceNow,
  oracle,
  generic,
]

export type ProfileOverrides = Record<string, Partial<Omit<AppProfile, 'id'>>>

export function getProfile(id: string, overrides: ProfileOverrides = {}): AppProfile {
  const found = PROFILES.find(candidate => candidate.id === id) ?? generic
  const changes = overrides[found.id]
  if (!changes) return found
  // Settings can add to what must not be pressed, and never take anything away. That includes how a code is read.
  const added = (changes.finalCodes ?? []).map(code => code.toLowerCase())
  const finalCodes = [...new Set([...found.finalCodes, ...added])]
  const codes = [...found.codes, ...(changes.codes ?? [])]
  return { ...found, ...changes, codes, finalCodes, id: found.id }
}

export const isKnownProfile = (id: string): boolean => PROFILES.some(candidate => candidate.id === id)
