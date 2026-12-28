import type { Message, Snapshot } from '../types'
import type { Run } from './git'

/** Git drops the recorded files it no longer needs after two weeks, so older messages have nothing to show. */
export const KEPT_MS = 13 * 24 * 60 * 60_000
/** How many messages one session keeps for one worktree. */
export const KEPT_COUNT = 100
const TEXT_CHARS = 200

/** The tools that can change files. A subagent's calls are heard one by one like the session's own. */
export const isWriter = (tool: string) => /^(Bash|PowerShell|Edit|MultiEdit|Write|NotebookEdit)$/.test(tool)

/**
 * Writes the worktree's files as they are, uncommitted and untracked ones
 * included, as a git tree, and prints it with the commit it is on. A copy of the
 * index is used: the real one, the branch and the files are left alone. New files
 * over 5 MB are left out, so a database dump is not copied into the repository.
 */
const SNAPSHOT = `
set -e
head=$(git rev-parse HEAD)
if [ -z "$(git status --porcelain)" ]; then
  echo "$(git rev-parse 'HEAD^{tree}') $head"
  exit
fi
index=$(git rev-parse --absolute-git-dir)/index
temp=$(mktemp -d)
trap 'rm -rf "$temp"' EXIT
cp -p "$index" "$temp/index"
export GIT_INDEX_FILE="$temp/index"
git add -u
git ls-files -z -o --exclude-standard |
  xargs -0 sh -c 'for f; do if [ -L "$f" ] || { [ -f "$f" ] && [ "$(wc -c < "$f")" -le 5242880 ]; }; then printf "%s\\0" "$f"; fi; done' sh |
  git update-index --add -z --stdin
echo "$(git write-tree) $head"
`

export async function snapshot(run: Run, path: string): Promise<Snapshot | undefined> {
  const ran = await run(['sh', '-c', SNAPSHOT], path)
  const [tree, head] = ran.stdout.trim().split(' ')

  return ran.exitCode === 0 && tree && head ? { tree, head } : undefined
}

/** How a worktree made while a message was being worked on started out: the first commit it was on. */
export async function firstSnapshot(run: Run, path: string): Promise<Snapshot | undefined> {
  const log = await run(['git', 'reflog', 'show', '--format=%H', 'HEAD', '--'], path)
  const head = log.stdout.trim().split('\n').pop()
  if (log.exitCode !== 0 || !head) return undefined
  const tree = await run(['git', 'rev-parse', `${head}^{tree}`], path)

  return tree.exitCode === 0 ? { tree: tree.stdout.trim(), head } : undefined
}

/** Whether the person sent it, rather than a schedule, another session or the app. */
export const isFromPerson = (e: { text: string; isMeta?: true; origin: { kind: string; asUser?: true } }) =>
  !e.isMeta &&
  !/^(task-notification|scheduled-trigger|peer|peer-send-message|projects-relay|channel|coordinator|observer|observer-activity)$/.test(e.origin.kind) &&
  (e.origin.kind !== 'plugin' || e.origin.asUser === true) &&
  !/^\s*<(ci-monitor-event|side-sessions-event|task-notification)\b/.test(e.text)

/** The message on one line, without what the app adds around it. */
export function shortText(text: string) {
  const line = text
    .replace(/<system-reminder>[\s\S]*?<\/system-reminder>/g, ' ')
    .replace(/<\/?pasted_content[^>]*>/g, ' ')
    .replace(/[\x00-\x1f\x7f]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()

  return (line.length > TEXT_CHARS ? `${line.slice(0, TEXT_CHARS)}…` : line) || '(no text)'
}

export const keyOf = (path: string, session: string) => `messages:${path}:${session}`

/** Puts `message` in place of its earlier record; one that ended up changing nothing is taken out. */
export function keep(list: Message[], message: Message, now: number) {
  const others = list.filter(one => one.id !== message.id && now - one.at < KEPT_MS)

  return (message.from.tree === message.to.tree ? others : [...others, message])
    .sort((a, b) => a.at - b.at)
    .slice(-KEPT_COUNT)
}

export function age(ms: number) {
  const minutes = Math.floor(ms / 60_000)
  if (minutes < 1) return 'just now'
  if (minutes < 60) return `${minutes}m ago`
  if (minutes < 24 * 60) return `${Math.floor(minutes / 60)}h ago`

  return `${Math.floor(minutes / (24 * 60))}d ago`
}
