import type { FileChange, Worktree } from '../types'
import { fetchBranches, readDefaultBranch } from './git'
import type { Ran, Run } from './git'
import { snapshot } from './messages'

/** Hooks of the repository may run a test suite. */
const LONG_MS = 10 * 60_000
/** What git said, short enough for the pane. */
const said = (ran: Ran, fallback: string) =>
  (ran.stderr.trim() || ran.stdout.trim() || fallback).split('\n').slice(-6).join('\n').slice(0, 800)

async function must(run: Run, cwd: string, argv: string[], timeoutMs?: number) {
  const ran = await run(argv, cwd, timeoutMs)
  if (ran.exitCode !== 0) throw new Error(said(ran, `${argv.slice(0, 2).join(' ')} failed`))

  return ran.stdout
}

const headOf = async (run: Run, path: string) => (await must(run, path, ['git', 'rev-parse', 'HEAD'])).trim()
const pathsOf = (files: Pick<FileChange, 'path' | 'from'>[]) => [...new Set(files.flatMap(one => (one.from ? [one.from, one.path] : [one.path])))]

/**
 * Puts what changed between two recorded states onto the files as they are now.
 * git applies all of it or nothing, and the options undo what a person's own diff
 * settings would do to a patch.
 */
const APPLY = `
set -e
from=$1; to=$2; check=$3; shift 3
temp=$(mktemp)
trap 'rm -f "$temp"' EXIT
git --literal-pathspecs diff --no-color --no-ext-diff --no-textconv --no-renames --binary --full-index \\
  --src-prefix=a/ --dst-prefix=b/ "$from" "$to" -- "$@" > "$temp"
if [ -s "$temp" ]; then git apply --whitespace=nowarn $check "$temp"; fi
`

const applyChange = (run: Run, path: string, from: string, to: string, files: string[], isCheck: boolean) =>
  run(['sh', '-c', APPLY, 'sh', from, to, isCheck ? '--check' : '', ...files], path)

/** Which files the change still fits. One edited since at the same place is left out, whole. */
export async function fitting(run: Run, path: string, from: string, to: string, files: string[]) {
  if (files.length === 0) return { fits: [] as string[], others: [] as string[] }
  if ((await applyChange(run, path, from, to, files, true)).exitCode === 0) return { fits: files, others: [] as string[] }
  const fits: string[] = []
  for (const file of files) if ((await applyChange(run, path, from, to, [file], true)).exitCode === 0) fits.push(file)

  return { fits, others: files.filter(file => !fits.includes(file)) }
}

/** Does it, and answers the two states that take it back. */
export async function changeFiles(run: Run, path: string, from: string, to: string, files: string[]) {
  if (files.length === 0) throw new Error('There is nothing to change')
  const before = await snapshot(run, path)
  if (!before) throw new Error('The files could not be recorded first, so nothing was changed')
  const ran = await applyChange(run, path, from, to, files, false)
  if (ran.exitCode !== 0) throw new Error(said(ran, 'git apply failed'))
  const after = await snapshot(run, path)

  return { from: after?.tree ?? '', to: before.tree }
}

/** Takes files back to the last commit, once a copy that can be put back is recorded. */
export async function discard(run: Run, path: string, files: FileChange[]) {
  const before = await snapshot(run, path)
  if (!before) throw new Error('The files could not be recorded first, so nothing was discarded')
  for (const file of files) {
    if (file.kind === 'D') continue
    // The record leaves out new files over 5 MB.
    const kept = await run(['git', 'cat-file', '-e', `${before.tree}:${file.path}`], path)
    if (kept.exitCode !== 0) throw new Error(`${file.path} could not be recorded first (it may be over 5 MB), so nothing was discarded`)
  }
  const tracked = pathsOf(files.filter(one => !one.isUntracked))
  const fresh = files.filter(one => one.isUntracked).map(one => one.path)
  if (tracked.length > 0) await must(run, path, ['git', '--literal-pathspecs', 'restore', '--source=HEAD', '--staged', '--worktree', '--', ...tracked])
  if (fresh.length > 0) await must(run, path, ['git', '--literal-pathspecs', 'clean', '-f', '-q', '--', ...fresh])
  const after = await snapshot(run, path)

  return { from: after?.tree ?? '', to: before.tree }
}

/** Commits these files as they are now, and nothing else that may be staged. */
export async function commitFiles(run: Run, path: string, files: FileChange[], text: string) {
  const fresh = files.filter(one => one.isUntracked).map(one => one.path)
  if (fresh.length > 0) await must(run, path, ['git', '--literal-pathspecs', 'add', '--', ...fresh])
  const ran = await run(['git', '--literal-pathspecs', 'commit', '--quiet', '--only', '-m', text, '--', ...pathsOf(files)], path, LONG_MS)
    .catch((error: unknown) => ({ exitCode: 1, stdout: '', stderr: error instanceof Error ? error.message : String(error) }))
  if (ran.exitCode !== 0) {
    // Refused, as by a hook: the new files go back to being untracked.
    if (fresh.length > 0) await run(['git', '--literal-pathspecs', 'rm', '--cached', '--quiet', '--', ...fresh], path)
    throw new Error(said(ran, 'git commit failed'))
  }

  return (await must(run, path, ['git', 'log', '-1', '--format=%h'])).trim()
}

export type PushPlan = { head: string; remote: string; commits: number; replaced: number; lost: number }

/** What a push would do; `replaced` commits leave the remote branch, `lost` of them with changes this branch lacks. */
export async function planPush(run: Run, tree: Pick<Worktree, 'path' | 'branch' | 'base'>): Promise<PushPlan> {
  if (tree.branch === '') throw new Error('It is on no branch, so there is nothing to push')
  if (tree.branch === (await readDefaultBranch(run))) throw new Error('This is the default branch. Push it from a terminal if you mean to.')
  const head = await headOf(run, tree.path)
  const listed = await must(run, tree.path, ['git', 'ls-remote', '--heads', 'origin', `refs/heads/${tree.branch}`])
  const remote = listed.split('\t')[0]!.trim()
  const count = async (...args: string[]) => Number((await must(run, tree.path, ['git', 'rev-list', '--count', ...args])).trim())
  if (remote === '') return { head, remote, commits: await count('HEAD', '--not', '--remotes=origin'), replaced: 0, lost: 0 }
  await fetchBranches(run, [tree.branch])
  const [commits, replaced, lost] = await Promise.all([
    count(`${remote}..HEAD`),
    count(`HEAD..${remote}`),
    count('--right-only', '--cherry-pick', '--no-merges', `HEAD...${remote}`),
  ])
  if (commits === 0) throw new Error(replaced === 0 ? 'Everything is pushed already' : 'The branch on GitHub is ahead of this one, so there is nothing to push')

  return { head, remote, commits, replaced, lost }
}

/** The remote branch is replaced only while it is still where the plan saw it. */
export async function push(run: Run, tree: Pick<Worktree, 'path' | 'branch'>, plan: Pick<PushPlan, 'head' | 'remote' | 'replaced'>) {
  if ((await headOf(run, tree.path)) !== plan.head) throw new Error('The branch moved while you were deciding. Try again.')
  const lease = plan.replaced > 0 ? [`--force-with-lease=refs/heads/${tree.branch}:${plan.remote}`] : []
  await must(run, tree.path, ['git', 'push', '--quiet', '-u', ...lease, 'origin', `refs/heads/${tree.branch}:refs/heads/${tree.branch}`], LONG_MS)
}

export async function planRebase(run: Run, tree: Pick<Worktree, 'path' | 'branch' | 'base'>) {
  if (tree.branch === '') throw new Error('It is on no branch, so it cannot be rebased')
  if (tree.branch === tree.base) throw new Error('This is the base branch itself')
  await fetchBranches(run, [tree.base])
  const ref = `refs/remotes/origin/${tree.base}`
  const dirty = await must(run, tree.path, ['git', 'status', '--porcelain', '--untracked-files=no'])
  if (dirty.trim() !== '') throw new Error('Commit or discard the uncommitted changes first')
  const count = async (...args: string[]) => Number((await must(run, tree.path, ['git', 'rev-list', '--count', ...args])).trim())
  const [head, behind, commits, merges] = await Promise.all([
    headOf(run, tree.path), count(`HEAD..${ref}`), count('--no-merges', `${ref}..HEAD`), count('--merges', `${ref}..HEAD`),
  ])
  if (behind === 0) throw new Error(`It already holds everything in ${tree.base}`)

  return { head, onto: (await must(run, tree.path, ['git', 'rev-parse', ref])).trim(), behind, commits, merges }
}

/** Moves the branch onto its base, or leaves it exactly as it was and names what conflicts. */
export async function rebase(run: Run, path: string, head: string, onto: string) {
  if ((await headOf(run, path)) !== head) throw new Error('The branch moved while you were deciding. Try again.')
  const ran = await run(['git', '-c', 'core.editor=true', 'rebase', '--no-autostash', '--no-update-refs', onto], path, LONG_MS)
    .catch((error: unknown) => ({ exitCode: 1, stdout: '', stderr: error instanceof Error ? error.message : String(error) }))
  if (ran.exitCode === 0) return await headOf(run, path)
  const inConflict = (await run(['git', 'diff', '--name-only', '--diff-filter=U', '-z'], path)).stdout.split('\0').filter(one => one !== '')
  const isStarted = (await run(['sh', '-c', 'd=$(git rev-parse --absolute-git-dir); [ -d "$d/rebase-merge" ] || [ -d "$d/rebase-apply" ]'], path)).exitCode === 0
  if (isStarted) {
    const aborted = await run(['git', 'rebase', '--abort'], path)
    if (aborted.exitCode !== 0) throw new Error(`The rebase stopped half way and could not be taken back: ${said(aborted, 'git rebase --abort failed')}`)
  }
  throw new Error(inConflict.length > 0
    ? `Nothing was changed: it conflicts in ${inConflict.join(', ')}`
    : `Nothing was changed: ${said(ran, 'git rebase failed')}`)
}

/**
 * What bringing the base into the branch would do. The base is fetched first, and
 * the merge is tried without touching a file, so a conflict is known beforehand.
 */
export async function planUpdate(run: Run, tree: Pick<Worktree, 'path' | 'branch' | 'base'>) {
  if (tree.branch === '' || tree.branch === tree.base) throw new Error('This branch has no base to be updated from')
  await fetchBranches(run, [tree.base, tree.branch])
  const dirty = await must(run, tree.path, ['git', 'status', '--porcelain', '--untracked-files=no'])
  if (dirty.trim() !== '') throw new Error('Commit or discard the uncommitted changes first')
  const idOf = async (ref: string) => (await must(run, tree.path, ['git', 'rev-parse', ref])).trim()
  const count = async (range: string) => Number((await must(run, tree.path, ['git', 'rev-list', '--count', range])).trim())
  const [head, onto, remote] = await Promise.all([
    headOf(run, tree.path), idOf(`refs/remotes/origin/${tree.base}`), idOf(`refs/remotes/origin/${tree.branch}`),
  ])
  const [unpushed, unpulled] = await Promise.all([count(`${remote}..${head}`), count(`${head}..${remote}`)])
  if (unpushed > 0 && unpulled > 0) throw new Error('The branch here and the one on GitHub have both moved on, as after a rebase. Push or pull it first.')
  const start = unpulled > 0 ? remote : head
  const behind = await count(`${start}..${onto}`)
  if (behind === 0) throw new Error(`It already holds everything in ${tree.base}${unpulled > 0 ? ' on GitHub; only your copy is behind' : ''}`)
  const tried = await run(['git', 'merge-tree', '--write-tree', '--name-only', '--no-messages', '-z', start, onto], tree.path)
  if (tried.exitCode > 1) throw new Error(said(tried, 'git merge-tree failed'))
  if (tried.exitCode === 1) {
    const names = [...new Set(tried.stdout.split('\0').slice(1).filter(one => one !== ''))]
    throw new Error(`Nothing was changed: ${tree.base} conflicts with it in ${names.join(', ')}`)
  }

  return { head, onto, remote, behind, unpushed, unpulled }
}

/** Merges the base in, on top of what GitHub has of the branch. When it fails the branch is as it was. */
export async function updateBranch(run: Run, tree: Pick<Worktree, 'path' | 'branch' | 'base'>, head: string, onto: string, remote: string) {
  if ((await headOf(run, tree.path)) !== head) throw new Error('The branch moved while you were deciding. Try again.')
  try {
    // Does nothing when the branch here already holds what is on GitHub.
    await must(run, tree.path, ['git', 'merge', '--quiet', '--no-autostash', '--ff-only', remote])
    await must(run, tree.path, ['git', 'merge', '--quiet', '--no-autostash', '--no-squash', '--commit', '--ff', '-m', `Merge branch '${tree.base}' into ${tree.branch}`, onto], LONG_MS)
  } catch (error) {
    await run(['git', 'merge', '--abort'], tree.path)
    const back = await run(['git', 'reset', '--keep', head], tree.path)
    const reason = error instanceof Error ? error.message : String(error)
    throw new Error(back.exitCode === 0 ? `Nothing was changed: ${reason}` : `${reason}\nThe branch could not be taken back to ${head.slice(0, 9)}: ${said(back, 'git reset failed')}`)
  }

  return await headOf(run, tree.path)
}

/** Takes a rebase back while nothing was committed since; `--keep` refuses rather than lose an edit. */
export async function resetTo(run: Run, path: string, now: string, back: string) {
  if ((await headOf(run, path)) !== now) throw new Error('The branch has moved since, so it was left alone')
  await must(run, path, ['git', 'reset', '--keep', back])
}

/** The files two branches' commits would conflict in if merged. Nothing is checked out. */
export async function conflicts(run: Run, path: string, other: string) {
  const head = await headOf(run, other)
  const ran = await run(['git', 'merge-tree', '--write-tree', '--name-only', '--no-messages', '-z', 'HEAD', head], path)
  if (ran.exitCode > 1) throw new Error(said(ran, 'git merge-tree failed'))

  return ran.exitCode === 0 ? [] : [...new Set(ran.stdout.split('\0').slice(1).filter(one => one !== ''))]
}

/** The files each other worktree changes too. Branches that are done, or the same one, do not count. */
export function sharedFiles<T extends Pick<Worktree, 'path' | 'branch' | 'base' | 'names' | 'isDone'>>(trees: T[], tree: T) {
  const isCounted = (one: T) => !one.isDone && one.branch !== one.base
  if (!isCounted(tree)) return []
  const own = new Set(tree.names)

  return trees
    .filter(one => one.path !== tree.path && (one.branch === '' || one.branch !== tree.branch) && isCounted(one))
    .map(one => ({ tree: one, files: one.names.filter(name => own.has(name)) }))
    .filter(one => one.files.length > 0)
    .sort((a, b) => b.files.length - a.files.length)
}
