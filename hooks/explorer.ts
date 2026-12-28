import type { ChangeKind, FileChange, Row } from '../types'
import type { Run } from './git'

const PAGE_CHARS = 60_000
const LINE_CHARS = 5_000
/** Rows drawn at most; past them the person opens fewer folders or searches. */
export const ROWS_SHOWN = 600
export const FOUND_SHOWN = 200
/** The most `$.fs.read` answers in one go. */
export const READ_BYTES = 4 * 1024 * 1024

/** Every file git knows or would add. What `.gitignore` leaves out, such as vendor and .env, stays out. */
export async function listPaths(run: Run, path: string) {
  const [all, gone] = await Promise.all([
    run(['git', 'ls-files', '-z', '-c', '-o', '--exclude-standard'], path),
    run(['git', 'ls-files', '-z', '-d'], path),
  ])
  if (all.exitCode !== 0) throw new Error(all.stderr.trim() || 'git ls-files failed')
  const deleted = new Set(gone.stdout.split('\0'))

  return [...new Set(all.stdout.split('\0'))].filter(one => one !== '' && !one.endsWith('/') && !deleted.has(one))
}

type Folder = { path: string; folders: Map<string, Folder>; files: string[]; changed: number }
const folderAt = (path: string): Folder => ({ path, folders: new Map(), files: [], changed: 0 })
const nameOf = (path: string) => path.slice(path.lastIndexOf('/') + 1)
const byName = new Intl.Collator('en', { numeric: true, sensitivity: 'base' }).compare

/** The rows of the tree with the `open` folders unfolded: folders first, then files. */
export function buildRows(paths: string[], changes: FileChange[], open: string[]): Row[] {
  const kinds = new Map(changes.map(one => [one.path, one.kind]))
  const root = folderAt('')
  for (const path of paths) {
    const parts = path.split('/')
    const isChanged = kinds.has(path)
    let folder = root
    for (let i = 0; i < parts.length - 1; i++) {
      const name = parts[i]!
      let next = folder.folders.get(name)
      if (!next) folder.folders.set(name, (next = folderAt(parts.slice(0, i + 1).join('/'))))
      if (isChanged) next.changed++
      folder = next
    }
    folder.files.push(path)
  }

  const opened = new Set(open)
  const rows: Row[] = []
  const walk = (folder: Folder, depth: number) => {
    for (const [first, child] of [...folder.folders].sort((a, b) => byName(a[0], b[0]))) {
      // A folder holding nothing but one folder shares its row, as in VS Code.
      let [name, one] = [first, child]
      while (one.files.length === 0 && one.folders.size === 1) {
        const [[next, inner]] = [...one.folders] as [[string, Folder]]
        name = `${name}/${next}`
        one = inner
      }
      const isOpen = opened.has(one.path)
      rows.push({ path: one.path, name, folder: '', depth, isFolder: true, isOpen, kind: '', changed: one.changed })
      if (isOpen) walk(one, depth + 1)
    }
    for (const path of [...folder.files].sort((a, b) => byName(nameOf(a), nameOf(b)))) rows.push(fileRow(path, kinds, depth, ''))
  }
  walk(root, 0)

  return rows
}

const fileRow = (path: string, kinds: Map<string, ChangeKind>, depth: number, folder: string): Row => ({
  path, name: nameOf(path), folder, depth, isFolder: false, isOpen: false, kind: kinds.get(path) ?? '', changed: 0,
})

/** The letters of `query` in order somewhere in `name`: `empserv` finds `EmployeeService`. */
function isSpread(name: string, query: string) {
  let at = 0
  for (const letter of query) {
    at = name.indexOf(letter, at) + 1
    if (at === 0) return false
  }

  return true
}

/** Files whose path holds every word of the query, those named by it first. */
export function findFiles(paths: string[], changes: FileChange[], query: string): Row[] {
  const kinds = new Map(changes.map(one => [one.path, one.kind]))
  const words = query.toLowerCase().split(/\s+/).filter(word => word !== '')
  const joined = words.join('')
  const found: { path: string; rank: number }[] = []
  for (const path of paths) {
    const lower = path.toLowerCase()
    const name = nameOf(lower)
    const rank = words.every(word => lower.includes(word))
      ? name.startsWith(words[0]!) ? 0 : words.every(word => name.includes(word)) ? 1 : 2
      : isSpread(name, joined) ? 3 : -1
    if (rank >= 0) found.push({ path, rank })
  }

  return found
    .sort((a, b) => a.rank - b.rank || a.path.length - b.path.length || byName(a.path, b.path))
    .map(({ path }) => fileRow(path, kinds, 0, path.slice(0, Math.max(0, path.length - nameOf(path).length - 1))))
}

/** The folders that must be open for `path` to show. */
export const foldersOver = (path: string) =>
  path.split('/').slice(0, -1).map((_, i, parts) => parts.slice(0, i + 1).join('/'))

/** A file's text in pages one drawing can take, each with the number of its first line. */
export function pageText(text: string, max = PAGE_CHARS) {
  const lines = text.replace(/\r/g, '').replace(/[\x00-\x08\x0b-\x1f\x7f]/g, '\u00b7').replace(/\n$/, '').split('\n')
  const pages: { text: string; startLine: number }[] = []
  let page: string[] = []
  let size = 0
  const end = (next: number) => {
    if (page.length > 0) pages.push({ text: page.join('\n'), startLine: next - page.length })
    page = []
    size = 0
  }
  lines.forEach((whole, i) => {
    const line = whole.length > LINE_CHARS ? `${whole.slice(0, LINE_CHARS)}… (${whole.length - LINE_CHARS} more characters)` : whole
    if (size + line.length > max) end(i + 1)
    page.push(line)
    size += line.length + 1
  })
  end(lines.length + 1)

  return { pages, lines: lines.length }
}
