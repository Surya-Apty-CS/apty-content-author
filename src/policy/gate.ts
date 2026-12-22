import type { PlanStep } from '../core/plan.js'
import { normalise } from '../core/text.js'
import type { ElementInfo } from '../core/types.js'
import type { AppProfile } from '../profiles/types.js'

export type Verdict =
  | { kind: 'allow' }
  /** The step is captured, checked and saved, and its element is never pressed. */
  | { kind: 'capture-only'; reason: string }
  | { kind: 'ask'; reason: string }
  | { kind: 'refuse'; reason: string }

/** Words on buttons that commit, send or destroy something, in the languages the applications ship in. */
const FINAL_WORDS = [
  'save submit delete remove approve reject post release send pay publish finalize finalise void archive purge confirm sign transmit',
  'speichern sichern loschen entfernen genehmigen ablehnen buchen freigeben senden absenden bezahlen veroffentlichen bestatigen',
  'enregistrer sauvegarder supprimer approuver rejeter valider envoyer payer publier confirmer comptabiliser',
  'guardar grabar eliminar borrar aprobar rechazar contabilizar enviar pagar publicar confirmar',
  'salvar gravar excluir aprovar rejeitar contabilizar',
  'salva elimina approva rifiuta invia paga pubblica conferma registra',
  'opslaan verwijderen goedkeuren afwijzen boeken verzenden betalen bevestigen',
  'spara radera ta bort godkann skicka betala bekrafta gem slet godkend lagre slett godkjenn tallenna poista hyvaksy',
  'zapisz usun zatwierdz wyslij uloz smazat schvalit odeslat mentes torles kaydet sil onayla gonder',
  'сохранить удалить утвердить отправить провести',
]
  .flatMap(line => line.split(' '))
  .map(normalise)

const FINAL_WORDS_CJK = [
  '保存',
  '削除',
  '承認',
  '送信',
  '登録',
  '確定',
  '删除',
  '提交',
  '批准',
  '发送',
  '儲存',
  '刪除',
  '저장',
  '삭제',
  '승인',
  '제출',
]
const FINAL_PHRASES = [
  'check in',
  'check out',
  'place order',
  'create order',
  'sign off',
  'mark as paid',
  'post all',
  'run payroll',
]
/** The words also appear in the names of things that only open a screen. */
const HARMLESS =
  /\b(?:save as|saved|post code|postal|remove filter|clear filter|confirmation number|send to back|release notes?)\b/

const FINAL = new Set(FINAL_WORDS)

export function looksFinal(info: Pick<ElementInfo, 'label' | 'kind' | 'code'>, profile: AppProfile): boolean {
  const code = info.code?.toLowerCase() ?? ''
  if (code && profile.finalCodes.some(final => code === final || code.startsWith(`${final}.`))) return true
  if (FINAL_WORDS_CJK.some(word => info.label.includes(word))) return true
  const label = normalise(info.label)
  if (!label || HARMLESS.test(label)) return false
  // In a menu or a tab bar these words name a screen ("Post Batches"), not an act, unless they stand alone.
  if (['menu-item', 'tab', 'link'].includes(info.kind)) return FINAL.has(label)
  return (
    FINAL_PHRASES.some(phrase => label.includes(phrase)) || label.split(' ').some(word => FINAL.has(word))
  )
}

const PRESSED = new Set(['button', 'link', 'menu-item', 'tab', 'option', 'other', 'row', 'cell'])

export function hostAllowed(url: string, allowed: readonly string[]): boolean {
  let host: string
  try {
    host = new URL(url).host
  } catch {
    return false
  }
  return allowed.some(entry =>
    entry.startsWith('*.') ? host.endsWith(entry.slice(1)) && host.length > entry.length - 1 : host === entry,
  )
}

export interface GateInput {
  step: Pick<PlanStep, 'action' | 'final'>
  info: ElementInfo
  profile: AppProfile
  pageUrl: string
  allowedHosts: readonly string[]
}

/** The last word before anything happens in the application. No answer of an AI can change it. */
export function judge({ step, info, profile, pageUrl, allowedHosts }: GateInput): Verdict {
  if (!hostAllowed(pageUrl, allowedHosts)) {
    return { kind: 'refuse', reason: 'The browser has left the application this run is allowed to use.' }
  }
  if (info.type === 'password') return { kind: 'refuse', reason: 'This tool never fills in passwords.' }
  if (info.type === 'file') return { kind: 'capture-only', reason: 'Choosing a file is left to the user.' }
  if (step.final) return { kind: 'capture-only', reason: 'The plan marks this step as final.' }
  const presses = ['click', 'check', 'uncheck', 'right-click', 'press-enter'].includes(step.action)
  if (presses && PRESSED.has(info.kind) && looksFinal(info, profile)) {
    return { kind: 'capture-only', reason: `"${info.label}" commits or removes something.` }
  }
  if (step.action === 'press-enter' && !['filter', 'lookup', 'combobox'].includes(info.kind)) {
    return { kind: 'ask', reason: `Pressing Enter in "${info.label}" may submit the form.` }
  }
  return { kind: 'allow' }
}
