import type { ChangeKind, FileChange, Hunk, LineRange, Pull, PullInfo, Step, Worktree } from '../types'

export type Ran = { exitCode: number; stdout: string; stderr: string }
export type Run = (argv: string[], cwd?: string, timeoutMs?: number) => Promise<Ran>

// One drawing takes 100,000 characters in all, the file list included.
const PAGE_CHARS = 60_000
const LINE_CHARS = 20_000
/** Unchanged lines around a change, as git shows by itself. */
const CONTEXT = 3
/** More context than any file has lines, so the diff holds the whole file. */
const WHOLE_FILE = '-U100000000'

// GIT_OPTIONAL_LOCKS=0: other sessions work in these worktrees, and a status or
// diff that refreshes the index would make their git commands hit index.lock.
// GIT_TERMINAL_PROMPT=0: a fetch that needs a password fails instead of waiting.
export const GIT_ENV = { GIT_OPTIONAL_LOCKS: '0', GIT_TERMINAL_PROMPT: '0' }

const git = async (run: Run, cwd: string | undefined, ...args: string[]) => {
  const ran = await run(['git', ...args], cwd)
  if (ran.exitCode !== 0) {
    throw new Error(ran.stderr.trim().split('\n')[0] || `git ${args[0]} failed`)
  }

  return ran.stdout
}

export const message = (error: unknown) =>
  error instanceof Error ? error.message : String(error)

export function parseWorktrees(text: string) {
  return text
    .split('\n\n')
    .map(block => block.trim().split('\n'))
    .map((lines, i) => {
      const path = lines[0]!.startsWith('worktree ') ? lines[0]!.slice('worktree '.length) : ''
      const branch = lines.find(l => l.startsWith('branch refs/heads/'))
      const lock = lines.find(l => l === 'locked' || l.startsWith('locked '))

      return {
        path,
        name: path.split('/').pop() ?? path,
        branch: branch?.slice('branch refs/heads/'.length) ?? '',
        // git lists the main checkout first.
        isMain: i === 0,
        isLocked: lock !== undefined,
        lockReason: lock?.slice('locked '.length) ?? '',
        isUsable: path !== '' && !lines.some(l => l === 'bare' || l.startsWith('prunable')),
      }
    })
    .filter(tree => tree.isUsable)
    .map(({ isUsable, ...tree }) => tree)
}

/** The newest tool calls naming a worktree that decide where a session works. */
const CALLS_WEIGHED = 10
const escaped = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/**
 * The worktree a session works in. A session started in the main checkout often
 * works in another worktree by its path, which its own folder does not show, so
 * the paths in its tool calls decide: the most named of the newest few, so that
 * one look elsewhere changes nothing. `known` is the last answer, used when no
 * call names a worktree.
 */
export function activePath(
  trees: { path: string; isMain: boolean; isCurrent: boolean }[],
  inputs: Record<string, unknown>[],
  known: string | undefined,
) {
  const here = trees.find(tree => tree.isCurrent)
  if (here && !here.isMain) return here.path
  const namedIn = treeNames(trees)

  const votes: string[] = []
  for (const input of [...inputs].reverse()) {
    if (votes.length === CALLS_WEIGHED) break
    const found = namedIn(input)
    // A call over several worktrees, such as a comparison, says nothing.
    if (found.length === 1) votes.push(found[0]!)
  }
  const count = (path: string) => votes.filter(vote => vote === path).length
  const [first, ...others] = votes
  if (first !== undefined) return others.reduce((best, path) => (count(path) > count(best) ? path : best), first)

  return trees.some(tree => tree.path === known) ? known : here?.path
}

/** Reads the worktrees a tool call names: the linked ones, else the main checkout. */
export function treeNames(trees: { path: string; isMain: boolean }[]) {
  const main = trees.find(tree => tree.isMain)
  const home = main?.path.match(/^\/(?:Users|home)\/[^/]+/)?.[0]
  const linked = trees
    .filter(tree => !tree.isMain)
    .map(tree => {
      const isInside = main !== undefined && tree.path.startsWith(`${main.path}/`)
      const relative = isInside ? `|(?<![\\w/.~-])(?:\\./)?${escaped(tree.path.slice(main.path.length + 1))}` : ''

      return { path: tree.path, pattern: new RegExp(`(?:${escaped(tree.path)}${relative})(?![\\w.-])`) }
    })
  // Plans and notes under the main checkout's .claude are written from any worktree.
  const inMain = main && new RegExp(`${escaped(main.path)}(?!/\\.claude\\b)(?![\\w.-])`)

  return (input: Record<string, unknown>) => {
    const named = [input.file_path, input.notebook_path, input.path, input.command].filter(one => typeof one === 'string')
    const text = home ? named.join('\n').replace(/(?<![\w/])~(?=\/)/g, home) : named.join('\n')
    const found = linked.filter(tree => tree.pattern.test(text))
    if (found.length > 0) return found.map(tree => tree.path)

    return main && inMain?.test(text) ? [main.path] : []
  }
}

export async function readPulls(run: Run): Promise<Pull[]> {
  const ran = await run([
    'gh', 'pr', 'list', '--state', 'open', '--limit', '1000',
    '--json', 'number,headRefName,baseRefName,url,isDraft,isCrossRepository',
  ])
  if (ran.exitCode !== 0) {
    throw new Error(ran.stderr.trim().split('\n')[0] || 'gh pr list failed')
  }
  const rows = JSON.parse(ran.stdout) as {
    number: number
    headRefName: string
    baseRefName: string
    url: string
    isDraft: boolean
    isCrossRepository: boolean
  }[]

  // A fork's branch can share a name with one of ours.
  return rows
    .filter(row => !row.isCrossRepository)
    .map(row => ({
      number: row.number,
      head: row.headRefName,
      base: row.baseRefName,
      url: row.url,
      isDraft: row.isDraft,
    }))
}

export async function readDefaultBranch(run: Run) {
  const head = await run(['git', 'symbolic-ref', '--short', 'refs/remotes/origin/HEAD'])

  return head.exitCode === 0 ? head.stdout.trim().replace(/^origin\//, '') : 'master'
}

/**
 * Brings `origin/<branch>` up to date and touches nothing else: no tags, no
 * FETCH_HEAD and no garbage collection, which other sessions may be using.
 */
export async function fetchBranches(run: Run, branches: string[]) {
  const fetch = (names: string[]) =>
    run([
      'git', 'fetch', '--quiet', '--no-tags', '--no-write-fetch-head', '--no-auto-maintenance', 'origin',
      ...names.map(name => `+refs/heads/${name}:refs/remotes/origin/${name}`),
    ])
  const all = await fetch(branches)
  if (all.exitCode === 0) return
  // One branch that is gone from the remote fails the whole fetch, so the rest
  // are fetched on their own.
  const failed: string[] = []
  for (const name of branches) {
    const one = await fetch([name])
    if (one.exitCode !== 0) failed.push(`${name}: ${one.stderr.trim().split('\n')[0] || 'git fetch failed'}`)
  }
  if (failed.length > 0) throw new Error(failed.join('; '))
}

export function parseShortstat(text: string) {
  const count = (word: RegExp) => Number(text.match(word)?.[1] ?? 0)

  return {
    files: count(/(\d+) files? changed/),
    added: count(/(\d+) insertion/),
    removed: count(/(\d+) deletion/),
  }
}

/** `status --porcelain -z`: a rename's old name is an entry of its own, skipped. */
export function parseStatus(text: string) {
  const parts = text.split('\0')
  const changed: { path: string; isUntracked: boolean }[] = []
  for (let i = 0; i < parts.length; i++) {
    const part = parts[i]!
    if (part.length < 4) continue
    changed.push({ path: part.slice(3), isUntracked: part.startsWith('??') })
    if (/[RC]/.test(part.slice(0, 2))) i++
  }

  return changed
}

/**
 * `diff --raw --numstat -z`: raw entries (`:modes shas X`, then the names) say
 * how each file changed; a numstat rename leaves the name empty and gives old
 * and new next.
 */
export function parseNumstat(text: string): FileChange[] {
  const parts = text.split('\0')
  const kinds = new Map<string, ChangeKind>()
  const files: FileChange[] = []
  for (let i = 0; i < parts.length; i++) {
    const raw = parts[i]!.match(/^:\S+ \S+ \S+ \S+ ([A-Z])/)
    if (raw) {
      const letter = raw[1]!
      const isPair = letter === 'R' || letter === 'C'
      if (isPair) i++
      const path = parts[++i] ?? ''
      kinds.set(path, letter === 'R' ? 'R' : letter === 'A' || letter === 'C' ? 'A' : letter === 'D' ? 'D' : 'M')
      continue
    }
    const match = parts[i]!.match(/^(\d+|-)\t(\d+|-)\t([\s\S]*)$/)
    if (!match) continue
    const isRename = match[3] === ''
    const from = isRename ? (parts[++i] ?? '') : ''
    const path = isRename ? (parts[++i] ?? '') : match[3]!
    files.push({
      path,
      kind: isRename ? 'R' : 'M',
      from,
      added: Number(match[1]) || 0,
      removed: Number(match[2]) || 0,
      isBinary: match[1] === '-',
      isUntracked: false,
    })
  }

  return files.map(file => ({ ...file, kind: kinds.get(file.path) ?? file.kind }))
}

const status = (run: Run, path: string) =>
  git(run, path, 'status', '--porcelain', '-z', '--untracked-files=all').then(parseStatus)

const NAMES_KEPT = 1500

async function baseRef(run: Run, path: string, base: string) {
  for (const ref of [`refs/remotes/origin/${base}`, `refs/heads/${base}`]) {
    const found = await run(['git', 'rev-parse', '--verify', '--quiet', ref], path)
    if (found.exitCode === 0) return ref
  }
  throw new Error(`${base} is not fetched here: run git fetch origin ${base}`)
}

export async function measure(
  run: Run,
  tree: Pick<Worktree, 'path' | 'name' | 'branch' | 'isCurrent' | 'isActive' | 'isMain' | 'isLocked' | 'lockReason'>,
  pulls: Pull[],
  defaultBranch: string,
  infos: Record<string, PullInfo> = {},
): Promise<Worktree> {
  const pull = pulls.find(one => one.head === tree.branch) ?? null
  const base = pull?.base ?? defaultBranch
  const isDone = !pull && tree.branch !== defaultBranch && /^(MERGED|CLOSED)$/.test(infos[tree.branch]?.state ?? '')
  const row = { ...tree, pull, base, from: '', files: 0, added: 0, removed: 0, uncommitted: 0, committedAt: 0, behind: 0, names: [] as string[], isDone, error: '' }
  try {
    const ref = await baseRef(run, tree.path, base)
    // From the merge base, as a PR does: commits that landed on the base since
    // the branch left it are not this branch's changes.
    const from = (await git(run, tree.path, 'merge-base', ref, 'HEAD')).trim()
    const [stat, dirty, last, names, behind] = await Promise.all([
      git(run, tree.path, 'diff', '--shortstat', '-M', from),
      status(run, tree.path),
      run(['git', 'log', '-1', '--format=%ct'], tree.path),
      run(['git', 'diff', '--name-only', '--no-renames', '-z', from], tree.path),
      run(['git', 'rev-list', '--count', `HEAD..${ref}`], tree.path),
    ])
    const sum = parseShortstat(stat)

    return {
      ...row,
      from,
      ...sum,
      files: sum.files + dirty.filter(one => one.isUntracked).length,
      uncommitted: dirty.length,
      behind: behind.exitCode === 0 ? Number(behind.stdout) || 0 : 0,
      names: [
        ...(names.exitCode === 0 ? names.stdout.split('\0').filter(name => name !== '') : []),
        ...dirty.filter(one => one.isUntracked).map(one => one.path),
      ].slice(0, NAMES_KEPT),
      committedAt: last.exitCode === 0 ? Number(last.stdout) * 1000 : 0,
    }
  } catch (error) {
    return { ...row, error: message(error) }
  }
}

/** Runs `work` over `items`, at most `width` at once, in the order given. */
export async function pool<T, R>(items: T[], width: number, work: (item: T, index: number) => Promise<R>) {
  const results: R[] = new Array(items.length)
  let next = 0
  const lane = async () => {
    while (next < items.length) {
      const i = next++
      results[i] = await work(items[i]!, i)
    }
  }
  await Promise.all(Array.from({ length: Math.min(width, items.length) }, lane))

  return results
}

/** Two states to compare; an empty `to` is the files as they are now. */
export type Span = { from: string; to: string; heads: Step['heads'] }

const ends = (span: Span) => (span.to === '' ? [span.from] : [span.from, span.to])

/** What a commit with no parent is compared with. */
const EMPTY_TREE = '4b825dc642cb6eb9a060e54bf8d69288fbee4904'
const COMMITS_LISTED = 200

/** The branch's own commits, newest first; a merge counts as what it brought in. */
export async function listCommits(run: Run, tree: Worktree) {
  const log = await git(
    run, tree.path, 'log', '--first-parent', '-n', String(COMMITS_LISTED), '--format=%H%x1f%P%x1f%ct%x1f%s', `${tree.from}..HEAD`,
  )

  return log
    .split('\n')
    .filter(line => line !== '')
    .map(line => {
      const [sha, parents, at, ...subject] = line.split('\x1f')

      return { sha: sha!, parent: parents!.split(' ')[0] || EMPTY_TREE, isMerge: parents!.includes(' '), at: Number(at) * 1000, subject: subject.join(' ') }
    })
}

/**
 * The files the branch itself differs in at either end, when it was moved onto a
 * newer base in between; without this the base's own changes would be listed too.
 */
async function ownFiles(run: Run, tree: Worktree, span: Span) {
  if (!span.heads || span.heads.from === span.heads.to) return undefined
  try {
    const ref = await baseRef(run, tree.path, tree.base)
    const [before, after] = await Promise.all(
      [span.heads.from, span.heads.to].map(async head => (await git(run, tree.path, 'merge-base', ref, head)).trim()),
    )
    if (before === after) return undefined
    const names = await Promise.all([
      git(run, tree.path, 'diff', '--name-only', '--no-renames', '-z', before!, span.from),
      git(run, tree.path, 'diff', '--name-only', '--no-renames', '-z', after!, span.to),
    ])

    return new Set(names.join('\0').split('\0').filter(name => name !== ''))
  } catch {
    return undefined
  }
}

export async function listFiles(run: Run, tree: Worktree, span: Span) {
  if (span.to !== '') {
    const [stat, own] = await Promise.all([
      git(run, tree.path, 'diff', '--raw', '--numstat', '-z', '-M', ...ends(span)),
      ownFiles(run, tree, span),
    ])

    return parseNumstat(stat)
      .filter(file => !own || own.has(file.path) || own.has(file.from))
      .sort((a, b) => a.path.localeCompare(b.path))
  }
  const [stat, dirty] = await Promise.all([
    git(run, tree.path, 'diff', '--raw', '--numstat', '-z', '-M', span.from),
    status(run, tree.path),
  ])
  const untracked = dirty
    .filter(one => one.isUntracked)
    .map(one => ({ path: one.path, kind: 'U' as const, from: '', added: 0, removed: 0, isBinary: false, isUntracked: true }))

  return [...parseNumstat(stat), ...untracked].sort((a, b) => a.path.localeCompare(b.path))
}

/** The whole file as one diff, and git's usual diff, which only names what each hunk is in. */
export async function readDiff(run: Run, tree: Worktree, span: Span, file: FileChange) {
  if (file.isUntracked) {
    // --no-index answers 1 when the two differ, which is the normal case here.
    const ran = await run(['git', 'diff', '--no-ext-diff', '--no-index', '--', '/dev/null', file.path], tree.path)
    if (ran.exitCode > 1) throw new Error(ran.stderr.trim() || 'git diff failed')

    return { whole: ran.stdout, usual: ran.stdout }
  }
  const names = file.from ? [file.from, file.path] : [file.path]

  const read = (context: string) =>
    git(run, tree.path, '--literal-pathspecs', 'diff', '--no-ext-diff', context, '-M', ...ends(span), '--', ...names)
  const [whole, usual] = await Promise.all([read(WHOLE_FILE), read(`-U${CONTEXT}`)])

  return { whole, usual }
}

const HUNK = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@(.*)$/

/**
 * Cuts a whole-file diff down to the lines near a change and the `revealed`
 * ones. Both come from one reading of the file, so revealed lines always fit.
 */
export function focus(whole: string, usual: string, revealed: LineRange[]) {
  const at = whole.search(/^@@ /m)
  if (at < 0) return { diff: whole, lastLine: 0 }
  const headings = new Map<number, string>()
  for (const line of usual.split('\n')) {
    const header = line.match(HUNK)
    if (header) headings.set(Number(header[3]), header[5]!)
  }

  const lines = whole.slice(at).replace(/\n$/, '').split('\n')
  // How far each line is from the nearest change, counted from both sides.
  const isNear = new Array<boolean>(lines.length).fill(false)
  const mark = (first: number, step: number) => {
    let away = Infinity
    for (let i = first; i >= 0 && i < lines.length; i += step) {
      const sign = lines[i]![0]
      if (sign === '\\') continue
      away = sign === '@' ? Infinity : sign === '+' || sign === '-' ? 0 : away + 1
      if (away <= CONTEXT) isNear[i] = true
    }
  }
  mark(0, 1)
  mark(lines.length - 1, -1)

  const out: string[] = []
  let hunk: string[] = []
  let [oldLine, newLine, oldStart, newStart, heading] = [0, 0, 0, 0, '']
  const endHunk = () => {
    if (hunk.length > 0) {
      out.push(`@@ -${oldStart},${oldLine - oldStart} +${newStart},${newLine - newStart} @@${heading}`, ...hunk)
    }
    hunk = []
    heading = ''
  }
  let isShown = false
  lines.forEach((line, i) => {
    const header = line.match(HUNK)
    if (header) {
      endHunk()
      oldLine = Number(header[1])
      newLine = Number(header[3])

      return
    }
    // `\\ No newline at end of file` goes with the line above it.
    if (line[0] === '\\') {
      if (isShown) hunk.push(line)

      return
    }
    isShown = isNear[i]! || revealed.some(range => newLine >= range.from && newLine <= range.to)
    if (!isShown) endHunk()
    else {
      if (hunk.length === 0) [oldStart, newStart] = [oldLine, newLine]
      const named = headings.get(newLine)
      // A heading names the function above the hunk; once that line shows, it says nothing.
      if (heading === '' && named && !hunk.some(one => one.slice(1).trim().startsWith(named.trim()))) heading = named
      hunk.push(line)
    }
    if (line[0] !== '+') oldLine++
    if (line[0] !== '-') newLine++
  })
  endHunk()

  return { diff: out.join('\n'), lastLine: newLine - 1 }
}

/** Splits each page into its hunks and finds the hidden lines between them. */
export function findGaps(pages: string[], lastLine: number): Hunk[][] {
  let next = 1
  const gap = (from: number, to: number) => (from <= to ? { from, to } : null)
  const split = pages.map(page =>
    page.split(/\n(?=@@ )/).map((text): Hunk => {
      const header = text.split('\n', 1)[0]!.match(HUNK)!
      const first = Number(header[3])
      const above = gap(next, first - 1)
      next = first + Number(header[4])

      return { text, above, below: null }
    }),
  )
  const last = split.at(-1)?.at(-1)
  if (last) last.below = gap(Math.max(next, 1), lastLine)

  return split
}

/**
 * The hunks alone, in pages one drawing can take. A hunk cut in two does not
 * parse, so each part gets a header counted from its own lines.
 */
export function paginate(diff: string, max = PAGE_CHARS): { pages: string[]; note: string } {
  const at = diff.search(/^@@ /m)
  if (at < 0) {
    return { pages: [], note: /^Binary files/m.test(diff) ? 'Binary file.' : 'No line changes (empty, renamed or mode changed).' }
  }
  const lines = diff
    .slice(at)
    .replace(/\r/g, '')
    .replace(/[\x00-\x08\x0b-\x1f\x7f]/g, '\u00b7')
    .replace(/\n$/, '')
    .split('\n')

  const pages: string[] = []
  let page: string[] = []
  let size = 0
  let hunk: string[] = []
  let [oldLine, newLine, oldCount, newCount, context] = [0, 0, 0, 0, '']

  const endHunk = () => {
    if (hunk.length === 0) return
    page.push(`@@ -${oldLine},${oldCount} +${newLine},${newCount} @@${context}`, ...hunk)
    oldLine += oldCount
    newLine += newCount
    oldCount = newCount = 0
    hunk = []
  }
  const endPage = () => {
    endHunk()
    if (page.length > 0) pages.push(page.join('\n'))
    page = []
    size = 0
  }

  for (const whole of lines) {
    const header = whole.match(/^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@(.*)$/)
    if (header) {
      endHunk()
      oldLine = Number(header[1])
      newLine = Number(header[2])
      context = header[3]!
      size += whole.length + 1
      continue
    }
    const line =
      whole.length > LINE_CHARS ? `${whole.slice(0, LINE_CHARS)}… (${whole.length - LINE_CHARS} more characters)` : whole
    // `\\ No newline at end of file` belongs to the line above it.
    if (size + line.length > max && hunk.length + page.length > 0 && line[0] !== '\\') endPage()
    hunk.push(line)
    size += line.length + 1
    if (line[0] !== '+' && line[0] !== '\\') oldCount++
    if (line[0] !== '-' && line[0] !== '\\') newCount++
  }
  endPage()

  return { pages, note: '' }
}

/** What would be lost, and who is in the folder, if the worktree were deleted. */
export async function checkRemoval(run: Run, tree: Worktree) {
  const branch = tree.branch === (await readDefaultBranch(run)) ? '' : tree.branch
  const [dirty, commits, open] = await Promise.all([
    status(run, tree.path),
    git(
      run, tree.path, 'rev-list', '--count', 'HEAD', '--not',
      ...(branch === '' ? [] : [`--exclude=${branch}`]), '--branches', '--remotes', '--tags',
    ),
    run(['lsof', '-w', '-d', 'cwd', '-F', 'cn']).catch(() => ({ exitCode: 1, stdout: '', stderr: '' })),
  ])

  return {
    uncommitted: dirty.length,
    branch,
    commits: Number(commits),
    usedBy: parseUsers(open.stdout, tree.path),
  }
}

/** `lsof -F cn`: a `c` line names the program, the `n` line after it its folder. */
export function parseUsers(text: string, path: string) {
  const names = new Set<string>()
  let name = ''
  for (const line of text.split('\n')) {
    if (line[0] === 'c') name = line.slice(1)
    const folder = line.slice(1)
    if (line[0] === 'n' && (folder === path || folder.startsWith(`${path}/`))) names.add(name)
  }

  return [...names].sort()
}

/**
 * The worktrees inside this one's folder. Deleting the outer folder takes them
 * along, and when they are git-ignored git neither counts nor refuses that.
 */
export const worktreesInside = <T extends { path: string }>(trees: T[], path: string) =>
  trees.filter(tree => tree.path.startsWith(`${path}/`))

export const insideMessage = (inside: { name: string }[]) =>
  `Another worktree is inside this one: ${inside.map(tree => tree.name).join(', ')}. Delete it first.`

/** Deletes the folder alone. Without `isForced` git refuses one with uncommitted work. */
export async function removeWorktree(run: Run, from: string, path: string, isForced: boolean) {
  const listed = await run(['git', '-C', from, 'worktree', 'list', '--porcelain'])
  if (listed.exitCode !== 0) throw new Error(listed.stderr.trim() || 'git worktree list failed')
  const trees = parseWorktrees(listed.stdout)
  if (trees.some(tree => tree.path === path && tree.isLocked)) throw new Error('It is locked. Unlock it first.')
  const inside = worktreesInside(trees, path)
  if (inside.length > 0) throw new Error(insideMessage(inside))
  const ran = await run(
    ['git', '-C', from, 'worktree', 'remove', ...(isForced ? ['--force'] : []), '--', path],
    undefined,
    10 * 60_000,
  )
  if (ran.exitCode !== 0) throw new Error(ran.stderr.trim() || 'git worktree remove failed')
}

/** Deletes the local branch, not the one on the remote, and answers the commit it was at. */
export async function deleteBranch(run: Run, from: string, branch: string) {
  const at = (await git(run, from, 'rev-parse', '--short', `refs/heads/${branch}`)).trim()
  // -D: what it holds was counted and agreed to; -d would refuse a squash-merged branch.
  await git(run, from, 'branch', '-D', '--', branch)

  return at
}

export async function setLock(run: Run, path: string, isLocked: boolean) {
  const ran = await run(['git', 'worktree', isLocked ? 'lock' : 'unlock', '--', path])
  if (ran.exitCode !== 0) throw new Error(ran.stderr.trim() || 'git could not change the lock')
}
