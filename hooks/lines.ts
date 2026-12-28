import type { Comment } from '../types'

export type DiffLine = { sign: ' ' | '+' | '-'; old: number; new: number; text: string }

/** The lines of one hunk with their numbers before and after. */
export function linesOf(hunk: string): DiffLine[] {
  const [head, ...rest] = hunk.split('\n')
  const at = head!.match(/^@@ -(\d+)(?:,\d+)? \+(\d+)/)
  if (!at) return []
  let [before, after] = [Number(at[1]), Number(at[2])]
  const lines: DiffLine[] = []
  for (const line of rest) {
    const sign = line[0] === '+' || line[0] === '-' ? line[0] : ' '
    if (line[0] === '\\') continue
    lines.push({ sign, old: before, new: after, text: line.slice(1) })
    if (sign !== '+') before++
    if (sign !== '-') after++
  }

  return lines
}

/** A comment on the lines from one press to another. Removed lines are named by where they were. */
export function commentOn(lines: DiffLine[], first: number, last: number): Pick<Comment, 'from' | 'to' | 'isOld' | 'code'> {
  const picked = lines.slice(Math.min(first, last), Math.max(first, last) + 1)
  const now = picked.filter(line => line.sign !== '-')
  const isOld = now.length === 0
  const numbers = (isOld ? picked : now).map(line => (isOld ? line.old : line.new))

  return {
    from: numbers[0] ?? 0, to: numbers.at(-1) ?? 0, isOld,
    code: picked.map(line => `${line.sign}${line.text.slice(0, 300)}`).slice(0, 40).join('\n'),
  }
}

export const placeOf = (one: Pick<Comment, 'path' | 'from' | 'to' | 'isOld'>) =>
  `${one.path}:${one.from}${one.to > one.from ? `-${one.to}` : ''}${one.isOld ? ' (removed)' : ''}`

/** The comments as one message. A fence longer than any in the code keeps the code apart from the words. */
export function writeUp(comments: Comment[]) {
  const [first] = comments
  if (!first) return ''
  const parts = comments.map((one, i) => {
    const ticks = Math.max(2, ...[...one.code.matchAll(/`+/g)].map(match => match[0].length)) + 1
    const fence = '`'.repeat(ticks)

    return `${i + 1}. ${placeOf(one)}\n${fence}diff\n${one.code}\n${fence}\n${one.text.trim()}`
  })

  return `Please look at ${comments.length === 1 ? 'this comment' : 'these comments'} on the branch ${first.branch}, in the worktree ${first.tree}:\n\n${parts.join('\n\n')}\n`
}
