import type { Ran, Run } from './git'
import { fetchBranches } from './git'

const SETUP_MS = 10 * 60_000
const OUTPUT_CHARS = 1500

const last = (ran: Ran, fallback: string) => ran.stderr.trim().split('\n').slice(-4).join('\n') || fallback

export const slugOf = (branch: string) =>
  branch.trim().toLowerCase().replace(/[^a-z0-9._-]+/g, '-').replace(/^[-.]+|[-.]+$/g, '').slice(0, 60).replace(/[-.]+$/, '')

/** Beside the worktrees already there: `.claude/worktrees` when it is used or ignored, else a folder next to the checkout. */
export async function folderFor(run: Run, main: string, paths: string[], branch: string) {
  const inside = `${main}/.claude/worktrees`
  const isInside = paths.some(path => path.startsWith(`${inside}/`)) ||
    (await run(['git', 'check-ignore', '-q', `${inside}/new`], main)).exitCode === 0
  const slug = slugOf(branch)

  return slug === '' ? '' : `${isInside ? inside : `${main}-worktrees`}/${slug}`
}

/** The command that installs what the project needs, going by its lock file. */
export async function setupFor(run: Run, main: string) {
  const files = (await run(['sh', '-c', 'ls composer.lock pnpm-lock.yaml yarn.lock package-lock.json bun.lockb Gemfile.lock 2>/dev/null; true'], main)).stdout.split('\n')
  const known: [string, string][] = [
    ['composer.lock', 'composer install'], ['pnpm-lock.yaml', 'pnpm install'], ['yarn.lock', 'yarn install'],
    ['package-lock.json', 'npm ci'], ['bun.lockb', 'bun install'], ['Gemfile.lock', 'bundle install'],
  ]

  return known.filter(([file]) => files.includes(file)).map(([, command]) => command).join(' && ')
}

const exists = async (run: Run, main: string, ref: string) =>
  (await run(['git', 'rev-parse', '--verify', '--quiet', `${ref}^{commit}`], main)).exitCode === 0

/** `text` is a new branch's name, or for an existing one its name, `#12`, `12` or a PR's address. Answers the branch. */
export async function resolveBranch(run: Run, main: string, text: string, isNew: boolean) {
  const typed = text.trim()
  const number = isNew ? undefined : typed.match(/^#?(\d+)$/)?.[1] ?? typed.match(/\/pull\/(\d+)/)?.[1]
  let branch = typed.replace(/^origin\//, '')
  if (number) {
    const ran = await run(['gh', 'pr', 'view', number, '--json', 'headRefName,isCrossRepository'], main)
    if (ran.exitCode !== 0) throw new Error(last(ran, `PR ${number} was not found`))
    const pull = JSON.parse(ran.stdout) as { headRefName: string; isCrossRepository: boolean }
    if (pull.isCrossRepository) throw new Error('That PR comes from a fork, which cannot be opened from here')
    branch = pull.headRefName
  }
  if (branch === '' || (await run(['git', 'check-ref-format', '--branch', branch], main)).exitCode !== 0) {
    throw new Error(branch === '' ? 'Type a branch name first' : `“${branch}” is not a branch name git allows`)
  }

  return branch
}

export async function addWorktree(run: Run, main: string, path: string, branch: string, base: string, isNew: boolean) {
  const isLocal = await exists(run, main, `refs/heads/${branch}`)
  if (isNew && isLocal) throw new Error(`A branch named ${branch} is already there. Pick “Existing branch or PR”.`)
  let from: string[]
  if (isNew) {
    await fetchBranches(run, [base]).catch(() => undefined)
    const remote = `refs/remotes/origin/${base}`
    from = ['--no-track', '-b', branch, '--', path, (await exists(run, main, remote)) ? remote : `refs/heads/${base}`]
  } else if (isLocal) from = ['--', path, branch]
  else {
    await fetchBranches(run, [branch])
    from = ['--track', '-b', branch, '--', path, `refs/remotes/origin/${branch}`]
  }
  const ran = await run(['git', 'worktree', 'add', '--quiet', ...from], main, SETUP_MS)
  if (ran.exitCode !== 0) throw new Error(last(ran, 'git worktree add failed'))
}

/** Copies the main checkout's ignored .env files, and never over one that is there. */
const COPY_ENV = `
cd "$1"
for f in .env .env.*; do
  if [ -f "$f" ] && [ ! -e "$2/$f" ] && git check-ignore -q "$f"; then cp -p "$f" "$2/$f" && echo "$f"; fi
done
true
`

export const copyEnv = async (run: Run, main: string, path: string) =>
  (await run(['sh', '-c', COPY_ENV, 'sh', main, path])).stdout.split('\n').filter(one => one !== '')

/** Runs in a login shell, so tools the person's profile sets up are found. */
export async function runSetup(run: Run, path: string, command: string) {
  const ran = await run(['sh', '-c', 'exec "${SHELL:-/bin/sh}" -lc "$1"', 'sh', command], path, SETUP_MS)
  const output = `${ran.stdout}\n${ran.stderr}`.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '').replace(/[\x00-\x08\x0b-\x1f\x7f]/g, '').trim()
  if (ran.exitCode !== 0) throw new Error(`“${command}” failed:\n${output.slice(-OUTPUT_CHARS)}`)
}
