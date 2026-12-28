import { snapshot } from './messages'
import type { Run } from './git'

/** A path typed by the person, relative to the worktree. Throws with the reason when it cannot be used. */
export function cleanPath(text: string) {
  const parts = text.trim().replace(/^\.\//, '').replace(/\/+$/, '').split('/')
  if (parts.join('') === '') throw new Error('Write a name first.')
  if (text.trim().startsWith('/') || text.trim().startsWith('~')) throw new Error('Write it from the worktree’s folder, as in app/Models/User.php.')
  if (parts.some(part => part === '' || part === '.' || part === '..')) throw new Error('A part of this path is empty or leads out of its folder.')
  if (parts.some(part => part.toLowerCase() === '.git')) throw new Error('Files of git itself are left alone.')
  if (/[\x00-\x1f\x7f]/.test(text)) throw new Error('A name cannot hold this character.')

  return parts.join('/')
}

async function shell(run: Run, tree: string, script: string, ...args: string[]) {
  const ran = await run(['sh', '-c', `set -e\n${script}`, 'sh', ...args], tree)
  if (ran.exitCode !== 0) throw new Error(ran.stderr.trim().split('\n').pop() || 'It could not be done')
}

/** Makes an empty file with the folders over it. `set -C` refuses one that is there. */
export const createFile = (run: Run, tree: string, path: string) =>
  shell(run, tree, `
if [ -e "./$1" ] || [ -L "./$1" ]; then echo "$1 is there already" >&2; exit 1; fi
mkdir -p "./$(dirname "./$1")"
set -C
: > "./$1"`, path)

/** Renames or moves a file or folder, never over another. A Mac's disk takes a change of case for the same name. */
export const movePath = (run: Run, tree: string, from: string, to: string) =>
  shell(run, tree, `
if [ "$3" = "" ] && { [ -e "./$2" ] || [ -L "./$2" ]; }; then echo "$2 is there already" >&2; exit 1; fi
mkdir -p "./$(dirname "./$2")"
mv "./$1" "./$2"`, from, to, from.toLowerCase() === to.toLowerCase() ? 'same' : '')

/** Moves it to the Mac's Trash. An older macOS has no command for that, so there it is moved by hand. */
const trash = (run: Run, tree: string, path: string) =>
  shell(run, tree, `
if [ -x /usr/bin/trash ]; then /usr/bin/trash "./$1"
else mv "./$1" "$HOME/.Trash/$(basename "$1") $(date +%Y-%m-%d-%H%M%S)"; fi`, path)

/** Does `work` between two records of the files, which take it back. Undefined when these files could not all be recorded. */
export async function recorded(run: Run, tree: string, files: string[], work: () => Promise<void>) {
  const before = await snapshot(run, tree)
  let isKept = before !== undefined && files.length > 0
  if (before && isKept) {
    const held = await run(['git', 'ls-tree', '-r', '-z', '--name-only', '--full-tree', before.tree], tree)
    const names = new Set(held.stdout.split('\0'))
    isKept = held.exitCode === 0 && files.every(one => names.has(one))
  }
  await work()
  const after = isKept ? await snapshot(run, tree) : undefined

  return before && after ? { from: after.tree, to: before.tree } : undefined
}

export const trashPath = (run: Run, tree: string, path: string, files: string[]) => recorded(run, tree, files, () => trash(run, tree, path))
