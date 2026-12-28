import type { Theme, TokenKind } from '../types'
import { highlight, languageOf, type Piece } from './highlight'
import { type DiffLine, linesOf } from './lines'

/** One line across the block: the same line on both sides, or what was replaced beside what replaced it. */
export type CodeRow = { old?: DiffLine; new?: DiffLine }
export type CodeProps = {
  path: string
  /** Hunks as git writes them; under `isPlain` the lines of a file, all of them unchanged. */
  source: string
  isSplit: boolean
  isPlain: boolean
  isFirst: boolean
  /** Whether a click on it takes the arrow keys. */
  hasKeys: boolean
  digits: number
  colors: Partial<Record<TokenKind, string>>
  background: string
  foreground: string
  number: string
}

/** What one part may take of the 100,000 characters a drawing holds. */
const PART_COST = 70_000
/** A line written out as it is drawn: its boxes and number, its text, and each colored piece of it. */
export const costOf = (line: DiffLine, pieces: number) => 450 + line.text.length * 1.1 + pieces * 110

/** Lines from inside a comment do not say so: its opening is above them. */
const isInsideComment = (lines: string[]) => /^\s*\*(?:[\s/]|$)/.test(lines.find(line => line.trim() !== '') ?? '')

/** The colored pieces of each line, each side read as the text it was. */
export function piecesFor(lines: DiffLine[], path: string) {
  const found = new Map<DiffLine, Piece[]>()
  const key = languageOf(path)
  for (const other of ['+', '-'] as const) {
    const side = lines.filter(line => line.sign !== other)
    const texts = side.map(line => line.text)
    const isInside = isInsideComment(texts)
    const pieces = highlight([...(isInside ? ['/*'] : []), ...texts].join('\n'), key)
    side.forEach((line, i) => found.set(line, pieces[i + Number(isInside)] ?? []))
  }

  return found
}

/** The lines as they are drawn, one below the other or the old beside the new. */
export function rowsOf(lines: DiffLine[], isSplit: boolean): CodeRow[] {
  if (!isSplit) return lines.map(line => (line.sign === '-' ? { old: line } : { new: line }))
  const rows: CodeRow[] = []
  let [removed, added]: DiffLine[][] = [[], []]
  const pair = () => {
    for (let i = 0; i < Math.max(removed!.length, added!.length); i++) {
      rows.push({ ...(removed![i] ? { old: removed![i] } : {}), ...(added![i] ? { new: added![i] } : {}) })
    }
    ;[removed, added] = [[], []]
  }
  for (const line of lines) {
    if (line.sign === ' ' || (line.sign === '-' && added!.length > 0)) pair()
    if (line.sign === ' ') rows.push({ old: line, new: line })
    else (line.sign === '-' ? removed! : added!).push(line)
  }
  pair()

  return rows
}

/** Cuts a hunk into parts one drawing each can take, never between an old line and the new one beside it. */
export function partsOf(source: string, path: string, isSplit: boolean): string[] {
  const lines = linesOf(source)
  const pieces = piecesFor(lines, path)
  const sizeOf = (line: DiffLine | undefined) => (line ? costOf(line, pieces.get(line)?.length ?? 0) : 100)
  const heading = source.split('\n', 1)[0]!.replace(/^@@.*?@@/, '')
  const parts: string[] = []
  let part: CodeRow[] = []
  let cost = 0
  const end = () => {
    if (part.length === 0) return
    const first = part[0]!
    const out = [`@@ -${(first.old ?? first.new)!.old} +${(first.new ?? first.old)!.new} @@${parts.length === 0 ? heading : ''}`]
    let added: string[] = []
    const flush = () => {
      out.push(...added)
      added = []
    }
    for (const row of part) {
      if (row.old && row.new === row.old) {
        flush()
        out.push(` ${row.old.text}`)
        continue
      }
      if (isSplit) {
        if (row.old) out.push(`-${row.old.text}`)
        if (row.new?.sign === '+') added.push(`+${row.new.text}`)
      } else {
        const line = (row.old ?? row.new)!
        out.push(line.sign + line.text)
      }
    }
    flush()
    parts.push(out.join('\n'))
    part = []
    cost = 0
  }
  for (const row of rowsOf(lines, isSplit)) {
    const next = isSplit ? sizeOf(row.old) + sizeOf(row.new) : sizeOf(row.old ?? row.new)
    if (cost + next > PART_COST) end()
    part.push(row)
    cost += next
  }
  end()

  return parts
}

/** VS Code's own dark colors, for a computer without VS Code. */
const USUAL: CodeProps['colors'] = {
  comment: '#6a9955', string: '#ce9178', number: '#b5cea8', keyword: '#c586c0', storage: '#569cd6', function: '#dcdcaa', type: '#4ec9b0',
  variable: '#9cdcfe', self: '#569cd6', property: '#9cdcfe', constant: '#4fc1ff', literal: '#569cd6', tag: '#569cd6', attribute: '#9cdcfe',
  key: '#9cdcfe', style: '#9cdcfe', heading: '#569cd6',
}

/** Only what the code needs of the theme, as every part carries it. */
export const paintOf = (theme: Theme): Pick<CodeProps, 'colors' | 'background' | 'foreground' | 'number'> => ({
  colors: Object.values(theme.tokens).some(style => style && style.color !== '' && style.color !== theme.foreground)
    ? Object.fromEntries(Object.entries(theme.tokens).flatMap(([kind, style]) => (style ? [[kind, style.color]] : [])))
    : USUAL,
  background: theme.background, foreground: theme.foreground, number: theme.number,
})
