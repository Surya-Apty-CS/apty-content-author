/** Groups that hold no text of the document itself. */
const LEFT_OUT = new Set(
  'fonttbl colortbl stylesheet info pict object header footer headerl headerr headerf footerl footerr footerf generator listtable listoverridetable themedata datastore footnote annotation xmlnstbl latentstyles fldinst'.split(
    ' ',
  ),
)
const SAID: Record<string, string> = {
  par: '\n',
  line: '\n',
  sect: '\n',
  page: '\n',
  row: '\n',
  cell: ' | ',
  tab: ' ',
  emdash: '—',
  endash: '–',
  lquote: '‘',
  rquote: '’',
  ldblquote: '“',
  rdblquote: '”',
  bullet: '-',
}

interface Group {
  isLeftOut: boolean
  isHidden: boolean
  /** Taken out by someone, and only still there because changes are kept. */
  isDeleted: boolean
  /** How many characters stand in for a Unicode one, for old programs. */
  fallback: number
}

/** The plain text of a file in the Rich Text Format, such as TextEdit and WordPad write. */
export function textOfRtf(data: Uint8Array): string {
  const source = new TextDecoder('latin1').decode(data)
  const page = /\\ansicpg(\d+)/.exec(source)?.[1] ?? '1252'
  const letters = decoderFor(page)
  const token = /\\([a-z]+)(-?\d+)? ?|\\'([0-9a-f]{2})|\\([^a-z])|([{}])|[\r\n]+|([^\\{}\r\n]+)/gi
  const groups: Group[] = []
  let group: Group = { isLeftOut: false, isHidden: false, isDeleted: false, fallback: 1 }
  let text = ''
  let skip = 0
  const add = (piece: string): void => {
    if (!group.isLeftOut && !group.isHidden && !group.isDeleted) text += piece
  }
  for (const [, word, number, hex, sign, brace, plain] of source.matchAll(token)) {
    if (brace === '{') {
      groups.push(group)
      group = { ...group }
    } else if (brace === '}') {
      group = groups.pop() ?? group
      skip = 0
    } else if (hex) {
      if (skip > 0) skip--
      else add(letters.decode(Uint8Array.of(parseInt(hex, 16))))
    } else if (plain) {
      add(plain.slice(skip))
      skip = Math.max(0, skip - plain.length)
    } else if (word === 'u') {
      add(String.fromCharCode((Number(number) + 65_536) % 65_536))
      skip = group.fallback
    } else if (word === 'uc') group.fallback = Number(number)
    else if (word === 'v') group.isHidden = number !== '0'
    else if (word === 'deleted') group.isDeleted = number !== '0'
    else if (word === 'plain') group.isHidden = group.isDeleted = false
    else if (word && LEFT_OUT.has(word)) group.isLeftOut = true
    else if (word) add(SAID[word] ?? '')
    // A group that starts with a star is for programs that know it, and never holds the document's own text.
    else if (sign === '*') group.isLeftOut = true
    else if (sign === '~') add(' ')
    // TextEdit writes a line's end as a backslash and a new line.
    else if (sign === '\n' || sign === '\r') add('\n')
    else if (sign && '\\{}'.includes(sign)) add(sign)
  }
  return text.replace(/(?: \| )+$/gm, '')
}

function decoderFor(page: string): TextDecoder {
  try {
    return new TextDecoder(page === '65001' ? 'utf-8' : `windows-${page}`)
  } catch {
    return new TextDecoder('windows-1252')
  }
}
