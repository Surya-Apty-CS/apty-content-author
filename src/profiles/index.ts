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

/** By the type an application has in Apty. */
const TYPES: Readonly<Record<string, AppProfile>> = {
  INFOR_LN: inforLn,
  INFOR_M3: inforM3,
  INFOR_CSI: inforCsi,
  INFOR_ONR: inforOnRamp,
  INFOR_FSM: inforFsm,
  INFOR_HRT: inforHrTalent,
  INFOR_CSD: inforCsd,
  SALESFORCE: salesforce,
  WORKDAY: workday,
  ORACLE: oracle,
  DYNAMICS365: dynamics,
  SERVICE_NOW: serviceNow,
}

export const profileOfType = (type: string | null): string | null => (type && TYPES[type]?.id) ?? null

export const isKnownProfile = (id: string): boolean => PROFILES.some(candidate => candidate.id === id)
