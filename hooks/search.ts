import type { Browse, Found, FoundLine, Place } from '../types'
import type { Run } from './git'

/** Bytes of git's answer read at most, so a search for one common letter pair stays quick. */
const ANSWER_BYTES = 1_500_000
const LINES_PER_FILE = 50
export const LINES_SHOWN = 300
const TEXT_SHOWN = 160
export const LEAST_LETTERS = 2

/** `only` narrows it to files with these endings. */
export type Search = Pick<Browse, 'tree' | 'query' | 'isCased' | 'isWhole' | 'isPattern'> & { only?: string[] }
export const searchKey = (s: Search) => JSON.stringify([s.tree, s.query, s.isCased, s.isWhole, s.isPattern])
export const NOT_FOUND: Found = { key: '', files: [], total: 0, isCut: false, isLoading: false, error: '' }

const askFor = (search: Search) => [
  ...(search.isCased ? [] : ['-i']), ...(search.isWhole ? ['-w'] : []), search.isPattern ? '-P' : '-F', '-e', search.query,
  ...(search.only ? ['--', ...search.only.map(ending => `*.${ending}`)] : []),
]

const plain = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
/** What git looks for, as JavaScript finds it in a line. Throws for a pattern only git reads. */
function matcher(search: Search, flags = '') {
  const source = search.isPattern ? search.query : plain(search.query)

  return new RegExp(search.isWhole ? `(?<!\\w)(?:${source})(?!\\w)` : source, flags + (search.isCased ? '' : 'i'))
}

/** Every file holding what is searched for. */
export async function filesHolding(run: Run, search: Search) {
  const ran = await run(['git', 'grep', '--untracked', '-l', '-I', '-z', '--no-color', ...askFor(search)], search.tree, 60_000)
  if (ran.exitCode > 1) throw new Error(ran.stderr.trim().replace(/^fatal: /, '') || 'git grep failed')

  return ran.stdout.split('\0').filter(one => one !== '')
}

/** Replaces it line by line, as git finds it. Only a pattern reads `$1` in the new text. */
export function replaceText(text: string, search: Search, by: string) {
  const find = matcher(search, 'g')
  if (find.test('')) throw new Error('This pattern also fits nothing at all, so it cannot be replaced.')
  let count = 0
  const lines = text.split('\n').map(whole => {
    const line = whole.replace(/\r$/, '')
    const found = [...line.matchAll(find)].length
    if (found === 0) return whole
    count += found

    return (search.isPattern ? line.replace(find, by) : line.replace(find, () => by)) + whole.slice(line.length)
  })

  return { text: lines.join('\n'), count }
}

const FAMILIES = [['php'], ['ts', 'tsx', 'js', 'jsx', 'mjs', 'cjs', 'vue', 'svelte']]
export const familyOf = (path: string) => {
  const ending = path.slice(path.lastIndexOf('.') + 1).toLowerCase()

  return FAMILIES.find(one => one.includes(ending)) ?? [ending]
}

/** How the languages here introduce a name. It reads words, not grammar, so it is close and not exact. */
export function definitionPattern(name: string) {
  const word = `${plain(name)}(?!\\w)`

  return [
    `\\b(?:function|class|interface|trait|enum|type|const|let|var|def|func|fn|struct|mixin|extension|namespace|typedef)\\s+(?:\\([^)]*\\)\\s*)?[&*]?\\s*${word}`,
    `\\bconst\\s+[\\w?|]+\\s+${word}\\s*=`,
    `\\b(?:public|protected|private|static|readonly|var)\\s+(?:[\\w?|\\\\]+\\s+)*\\$?${word}`,
    `\\bcase\\s+${word}\\s*(?:=[^:]*)?;`,
    `^\\s*(?!return\\b|new\\b|else\\b|await\\b)(?:(?:public|private|protected|static|async|override|abstract|final|get|set)\\s+)*(?:[\\w<>?,.\\[\\]]+\\s+)?${word}\\s*(?:<[^>]*>)?\\([^;]*\\)\\s*(?::[^{;=]+)?(?:async\\s*)?\\{\\s*$`,
    `(?<![\\w.])${word}\\s*[:=]\\s*(?:async\\s*)?(?:\\([^)]*\\)|\\w+)\\s*(?::[^=]+)?=>`,
  ].join('|')
}

/** The places that introduce a name, the likeliest first: the file named after it, then the file asked from, tests last. */
export function definitionsIn(files: Found['files'], name: string, from: string): Place[] {
  const rank = (path: string) => {
    const base = path.slice(path.lastIndexOf('/') + 1)

    return base.slice(0, base.indexOf('.')) === name ? 0 : path === from ? 1 : /(^|\/)(tests?|spec|__tests__)\//i.test(path) ? 3 : 2
  }

  return files
    .flatMap(({ path, lines }) => lines.map(one => {
      const at = new RegExp(`(?<!\\w)${plain(name)}(?!\\w)`).exec(one.text.slice(one.from, one.to))

      return { path, line: one.line, column: one.column + (at?.index ?? 0), text: one.text }
    }))
    .sort((a, b) => rank(a.path) - rank(b.path))
}

/** Finds text in every file git knows or would add, the ignored ones left out, as the explorer lists them. */
export async function searchText(run: Run, search: Search): Promise<Found> {
  const argv = ['git', 'grep', '--untracked', '-n', '--column', '-I', '-z', '--no-color', '-m', `${LINES_PER_FILE}`, ...askFor(search)]
  const ran = await run(['sh', '-c', `"$@" | head -c ${ANSWER_BYTES}`, 'sh', ...argv], search.tree, 20_000)
  const error = ran.stdout === '' ? ran.stderr.trim().replace(/^fatal: /, '') : ''

  return { ...readFound(ran.stdout, search), key: searchKey(search), isLoading: false, error }
}

/** Reads `path NUL line NUL column NUL text` lines, as `git grep -z` writes them. */
export function readFound(stdout: string, search: Search): Pick<Found, 'files' | 'total' | 'isCut'> {
  const rows = stdout.split('\n')
  // The last piece is what follows the last newline: nothing, or a line cut short.
  const isShort = rows.pop() !== ''
  const files = new Map<string, FoundLine[]>()
  let [total, shown] = [0, 0]
  for (const row of rows) {
    const [path, line, column, ...rest] = row.split('\0')
    if (path === undefined || line === undefined || column === undefined || rest.length === 0) continue
    total++
    if (shown === LINES_SHOWN) continue
    shown++
    const whole = rest.join('\0').replace(/\r$/, '')
    files.set(path, [...(files.get(path) ?? []), cutLine(whole, Number(line), search)])
  }

  return { files: [...files].map(([path, lines]) => ({ path, lines })), total, isCut: isShort || total > shown }
}

function cutLine(whole: string, line: number, search: Search): FoundLine {
  let [column, length] = [-1, 0]
  try {
    const match = matcher(search).exec(whole)
    if (match) [column, length] = [match.index, match[0].length]
  } catch {
    // A pattern git reads and JavaScript does not: the line shows, with nothing marked.
  }
  const indent = whole.length - whole.trimStart().length
  // A long line shows the part around what was found.
  const start = column > indent + 60 ? column - 40 : Math.min(indent, Math.max(0, column < 0 ? indent : column))
  const lead = start > indent ? '…' : ''
  const text = lead + whole.slice(start, start + TEXT_SHOWN) + (whole.length > start + TEXT_SHOWN ? '…' : '')
  const from = column < 0 ? 0 : column - start + lead.length

  return { line, text, from, to: Math.min(text.length, from + length), column: Math.max(0, column) }
}
