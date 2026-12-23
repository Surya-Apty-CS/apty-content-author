import { normalise } from '../core/text.js'
import type { Consequence, ElementInfo } from '../core/types.js'
import type { AppProfile } from '../profiles/types.js'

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

/** Only storing. Not approving, posting, sending or deleting, and not "Save and" anything. */
const SAVE_WORDS = new Set(
  'save|speichern|enregistrer|sauvegarder|guardar|grabar|salvar|gravar|salva|opslaan|spara|gem|lagre|tallenna|zapisz|uloz|mentes|kaydet|сохранить|保存|儲存|저장'
    .split('|')
    .map(normalise),
)
const SAVE_CODE = /(?:^|\.)save$/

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
/** These phrases only open or tidy something. What is left of a label without them still counts. */
const HARMLESS = /\b(?:save as$|post code|remove filters?|clear filters?|send to back|release notes?)/g

const FINAL = new Set(FINAL_WORDS)
/** Names taken from around a control. They do not tell what it does. */
export const BORROWED: ReadonlySet<string> = new Set(['nearby text', 'column'])
const NAMES_A_PLACE = new Set(['menu-item', 'tab', 'link'])

export type Pressable = Pick<
  ElementInfo,
  'label' | 'labelSource' | 'kind' | 'code' | 'inNavigation' | 'expanded'
>

export const isFinalWord = (label: string): boolean =>
  FINAL.has(normalise(label)) || FINAL_WORDS_CJK.includes(label.trim())

/** The one final control a person can allow to be pressed, once per run. */
export function isPlainSave(
  info: Pressable & Pick<ElementInfo, 'isRecordData' | 'consequence'>,
  profile: AppProfile,
): boolean {
  // In a record, the label is the plan's own word for it, and says nothing about the button.
  if (info.isRecordData || info.consequence !== 'final') return false
  if (info.kind !== 'button' || BORROWED.has(info.labelSource) || !SAVE_WORDS.has(normalise(info.label)))
    return false
  const code = info.code?.toLowerCase() ?? ''
  const isKnown = profile.finalCodes.some(final => code === final || code.startsWith(`${final}.`))
  return !isKnown || SAVE_CODE.test(code)
}

const SEVERITY: Record<Consequence, number> = { none: 0, unclear: 1, final: 2 }
export const isWorse = (a: Consequence, b: Consequence): boolean => SEVERITY[a] > SEVERITY[b]

/** What pressing something would do, as far as its label and code tell. */
export function consequenceOf(info: Pressable, profile: AppProfile): Consequence {
  const code = info.code?.toLowerCase() ?? ''
  if (code && profile.finalCodes.some(final => code === final || code.startsWith(`${final}.`))) return 'final'
  if (FINAL_WORDS_CJK.some(word => info.label.includes(word))) return 'final'
  const label = normalise(info.label)
  if (['button', 'link'].includes(info.kind) && !code && (!label || BORROWED.has(info.labelSource))) {
    return 'unclear'
  }
  const rest = label.replace(HARMLESS, ' ')
  const says =
    FINAL_PHRASES.some(phrase => rest.includes(phrase)) || rest.split(' ').some(word => FINAL.has(word))
  if (!says) return 'none'
  if (!NAMES_A_PLACE.has(info.kind) || FINAL.has(label)) return 'final'
  // "Post Batches" in the navigation tree is a screen. In a pop-up menu or a link it can be the act itself.
  return info.kind === 'menu-item' && (info.inNavigation || info.expanded !== null) ? 'none' : 'unclear'
}
