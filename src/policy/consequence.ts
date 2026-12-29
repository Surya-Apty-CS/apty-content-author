import { legible, normalise } from '../core/text.js'
import { MAYBE_RECORD, type Consequence, type ElementInfo } from '../core/types.js'
import type { AppProfile } from '../profiles/types.js'

/** Words on buttons that commit, send or destroy something, in the languages the applications ship in. */
const FINAL_WORDS = [
  'save submit delete remove approve reject post release send pay publish finalize finalise void archive purge confirm sign transmit authorize authorise resubmit unpost terminate',
  'speichern sichern loschen entfernen genehmigen ablehnen buchen freigeben senden absenden bezahlen veroffentlichen bestatigen autorisieren',
  'enregistrer sauvegarder supprimer approuver rejeter valider envoyer payer publier confirmer comptabiliser autoriser',
  'guardar grabar eliminar borrar aprobar rechazar contabilizar enviar pagar publicar confirmar autorizar',
  'salvar gravar excluir aprovar rejeitar contabilizar',
  'salva elimina approva rifiuta invia paga pubblica conferma registra autorizza',
  'opslaan verwijderen goedkeuren afwijzen boeken verzenden betalen bevestigen',
  'spara radera ta bort godkann skicka betala bekrafta gem slet godkend lagre slett godkjenn tallenna poista hyvaksy',
  'zapisz usun zatwierdz wyslij uloz smazat schvalit odeslat mentes torles kaydet sil onayla gonder',
  'сохранить удалить утвердить отправить провести',
  'einreichen stornieren veroffentliche soumettre presentar submeter indienen publiceren',
]
  .flatMap(line => line.split(' '))
  .map(normalise)

/**
 * Words that store something on one screen and are harmless on the next. "Update" keeps a record in one
 * application and draws a list again in another, so a person says which it is.
 */
const DOUBTFUL_WORDS = [
  'ok okay yes apply accept agree update insert commit execute run process complete finish done generate import upload transfer create refund reverse convert reconcile activate deactivate rebuild',
  'ja anwenden ubernehmen annehmen aktualisieren ausfuhren abschliessen fertigstellen anlegen erstellen',
  'oui appliquer accepter actualiser executer terminer creer',
  'si aplicar aceptar actualizar ejecutar finalizar crear',
  'sim aceitar atualizar executar concluir criar',
  'applica accetta aggiorna esegui completa crea',
  'toepassen accepteren bijwerken uitvoeren voltooien aanmaken',
]
  .flatMap(line => line.split(' '))
  .map(normalise)
const DOUBTFUL_WORDS_CJK = ['確認', '更新', '実行', '適用', '确定', '确认', '应用', '执行', '확인', '적용']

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
  '公開',
  '発行',
  '发布',
  '發佈',
  '게시',
]
const FINAL_PHRASES = [
  'check in',
  'check out',
  'place order',
  'create order',
  'cancel order',
  'close order',
  'create invoice',
  'sign off',
  'mark as paid',
  'post all',
  'run payroll',
  'write off',
  'put away',
  'close period',
  'close year',
]
/** These phrases only open or tidy something. What is left of a label without them still counts. */
const HARMLESS =
  /\b(?:save as$|post codes?|remove filters?|clear filters?|send to back|release notes?|(?:(?:close|cancel) order(?: (?:details?|panel|window|dialog|view|form|list|search|entry))+(?: esc)?|create invoice(?: (?:reports?|templates?))+)$)\b/g

const FINAL = new Set(FINAL_WORDS)
const DOUBTFUL = new Set(DOUBTFUL_WORDS)
/** Names taken from around a control. They do not tell what it does. */
export const BORROWED: ReadonlySet<string> = new Set(['nearby text', MAYBE_RECORD, 'column'])
/** Whether nothing but its picture tells one control from another. */
export const isKnownByPicture = (
  info: Pick<ElementInfo, 'label' | 'labelSource' | 'isRecordData'>,
): boolean => !normalise(info.label) || BORROWED.has(info.labelSource) || info.isRecordData
const NAMES_A_PLACE = new Set(['menu-item', 'tab', 'link'])

export type Pressable = Pick<
  ElementInfo,
  'label' | 'labelSource' | 'kind' | 'code' | 'inNavigation' | 'expanded'
>

/** Characters that show nothing can stand inside a word or between two, so a label with some is read in every way. */
const readings = (label: string): string[] => [...new Set([label, legible(label), legible(label, ' ')])]

/** Finds a final word or phrase with such characters, here all "\0", in it or around it. */
const FINAL_BETWEEN = new RegExp(
  `(?:^|[ \\0])(?:${[...FINAL_WORDS, ...FINAL_PHRASES]
    .map(said => [...said].map(letter => (letter === ' ' ? '[ \\0]' : letter)).join('\\0?'))
    .join('|')})(?:$|[ \\0])`,
)

/** Whether something final comes out when only some of these characters are taken for a space. */
function hidesFinalWord(label: string): boolean {
  const parts = legible(label, '\0').split('\0').map(normalise).filter(Boolean)
  // With one of them, the readings are all there is.
  return parts.length > 2 && FINAL_BETWEEN.test(parts.join('\0'))
}

export const isFinalWord = (label: string): boolean =>
  readings(label).some(said => FINAL.has(normalise(said)) || FINAL_WORDS_CJK.includes(said.trim()))

/** "std-file.save" also speaks for "std-file.save.all" and "std-file.save_and_close". */
const isFinalCode = (code: string, { finalCodes }: AppProfile): boolean =>
  finalCodes.some(final => code === final || code.startsWith(`${final}.`) || code.startsWith(`${final}_`))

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
  return !isFinalCode(code, profile) || SAVE_CODE.test(code)
}

const SEVERITY: Record<Consequence, number> = { none: 0, unclear: 1, final: 2 }
export const isWorse = (a: Consequence, b: Consequence): boolean => SEVERITY[a] > SEVERITY[b]

/** What pressing something would do, as far as its label and code tell. */
export const consequenceOf = (info: Pressable, profile: AppProfile): Consequence =>
  readings(info.label)
    .map(label => consequenceOfReading({ ...info, label }, profile))
    .reduce(
      (one, other) => (isWorse(other, one) ? other : one),
      hidesFinalWord(info.label) ? 'unclear' : 'none',
    )

function consequenceOfReading(info: Pressable, profile: AppProfile): Consequence {
  const code = info.code?.toLowerCase() ?? ''
  if (isFinalCode(code, profile)) return 'final'
  if (FINAL_WORDS_CJK.some(word => info.label.includes(word))) return 'final'
  // A sign such as "✓" is no name either.
  const isNameless =
    ['button', 'link'].includes(info.kind) && (!normalise(info.label) || BORROWED.has(info.labelSource))
  if (isNameless && !code) return 'unclear'
  const said = saidBy(info, profile)
  // A code that is not known, but says "save", "apply" or something in several words, such as "order.check_in", is no
  // better than none. It never makes anything harmless.
  const isTelling =
    /\..*_/.test(code) || code.split(/[._-]/).some(word => FINAL.has(word) || DOUBTFUL.has(word))
  return isNameless && isTelling && said === 'none' ? 'unclear' : said
}

/** What the label alone says. */
function saidBy(info: Pressable, { doubtfulLabels }: AppProfile): Consequence {
  const label = normalise(info.label)
  const rest = label.replace(HARMLESS, ' ')
  const says =
    FINAL_PHRASES.some(phrase => rest.includes(phrase)) || rest.split(' ').some(word => FINAL.has(word))
  if (!says) {
    // As a whole label only: "Create new" and "Process orders" open a screen far more often than they do it.
    const isDoubtful =
      DOUBTFUL.has(label) ||
      DOUBTFUL_WORDS_CJK.includes(info.label.trim()) ||
      doubtfulLabels.some(doubtful => normalise(doubtful) === label)
    return isDoubtful && !info.inNavigation ? 'unclear' : 'none'
  }
  if (!NAMES_A_PLACE.has(info.kind) || FINAL.has(label)) return 'final'
  // "Post Batches" in the navigation tree is a screen. In a pop-up menu or a link it can be the act itself.
  return info.kind === 'menu-item' && (info.inNavigation || info.expanded !== null) ? 'none' : 'unclear'
}
