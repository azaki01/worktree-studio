import { expect, mock, test } from 'claude-code/testing'

import { activePath, findGaps, focus, paginate, parseUsers, parseNumstat, parseStatus, parseWorktrees } from './git'
import {
  breakLine, deleteLines, duplicateLines, erasePair, indent, insert, move, moveLines, nameAt, newBuffer, swapAll, swapNext, textOf, toggleComment, typeLetter, undo,
} from './buffer'
import { cleanPath } from './files'
import { highlight } from './highlight'
import { definitionPattern, definitionsIn, readFound, replaceText } from './search'
import { isDarkColor, parseLoose, readTheme, themeFileIn, themesFor, usualTheme, wantedTheme } from './theme'
import { buildRows, findFiles, foldersOver, pageText } from './explorer'
import { sharedFiles } from './changes'
import { slugOf } from './create'
import { pullInfo, pullQuery } from './github'
import { commentOn, linesOf, writeUp } from './lines'
import { partsOf, rowsOf } from './code'
import { markFor, marksAround } from './scroll'
import { isFromPerson, keep, shortText } from './messages'

const PANE = {
  plugin: 'worktree-studio',
  component: 'Pane',
  requestId: 'worktrees',
  props: {
    title: 'Worktree Studio',
    isFocused: false,
    bodyColumns: 80,
    placement: 'dock',
    scroll: { offset: 0, bodyRows: 40 },
    view: {},
  },
} as const

const MENU = {
  plugin: 'worktree-studio',
  surface: 'desktop',
  component: 'ContextMenu',
  props: { row: { component: 'AssistantMessage', requestId: 'row' } },
} as const

const WORKTREES = [
  'worktree /repo\nHEAD a\nbranch refs/heads/master',
  'worktree /repo/wt/child\nHEAD b\nbranch refs/heads/feat/child',
  'worktree /repo/wt/solo\nHEAD c\nbranch refs/heads/fix/solo',
].join('\n\n')

const PULL = {
  number: 7, headRefName: 'feat/child', baseRefName: 'feat/parent', url: 'https://example.com/7', isDraft: false, isCrossRepository: false,
}

/** The code on screen, whichever element draws it. */
async function codeOn(ui: any): Promise<{ path: string; source: string; isSplit?: boolean }[]> {
  const own = (await ui.findAll({ type: 'Client' })).filter((one: any) => String(one.key).startsWith('code:')).map((one: any) => one.props.props)

  return [...(await ui.findAll({ type: 'Code' })).map((one: any) => one.props), ...own]
}

/** Stands for git and gh; `asked` keeps what was run. */
function answer(argv: readonly string[], cwd: string | undefined, gh: string) {
  const line = argv.join(' ')
  const ok = (stdout: string, exitCode = 0) => ({ exitCode, stdout, stderr: '', isStdoutTruncated: false, isStderrTruncated: false })
  if (argv[0] === 'gh' && argv[1] === 'api') return gh === '' ? { ...ok('', 1), stderr: 'gh: not logged in' } : ok('{"data":{"repository":{}}}')
  if (argv[0] === 'gh') return gh === '' ? { ...ok('', 1), stderr: 'gh: not logged in' } : ok(gh)
  if (line.includes('worktree list')) return ok(WORKTREES)
  if (argv[0] === 'lsof') return ok('p1\ncclaude\nn/repo/wt/child/app\np2\nczsh\nn/elsewhere\n')
  if (/worktree (remove|lock|unlock)|branch -D/.test(line)) return ok('')
  if (line.includes('rev-list')) return ok('0\n')
  if (line.includes('--git-common-dir')) return ok('/repo/.git\n')
  if (line.includes('--show-toplevel')) return ok('/repo\n')
  if (line.includes('symbolic-ref')) return ok('origin/master\n')
  if (line.includes('fetch')) return line.includes('feat/parent') && line.includes('master') ? { ...ok('', 1), stderr: 'gone' } : ok('')
  if (line.includes('rev-parse')) return ok('ref\n')
  if (line.includes('merge-base')) return ok(`base-of-${argv[2]}\n`)
  if (line.includes('--shortstat')) return ok(cwd === '/repo' ? '' : ' 1 file changed, 2 insertions(+), 1 deletion(-)\n')
  if (line.includes('status')) return ok(cwd === '/repo' ? '' : '?? new.php\0')
  if (line.includes('--numstat')) return ok('2\t1\tapp/Foo.php\0')
  if (line.includes('diff')) return ok('diff --git a/x b/x\n--- a/x\n+++ b/x\n@@ -1,2 +1,3 @@\n a\n-b\n+c\n+d\n')

  return ok('', 1)
}

/** Stands for the engine; `start` begins the session without running the command. */
async function start($: any, on: any, gh: string, over: (argv: readonly string[], cwd?: string) => string | { exitCode: number; stdout: string } | undefined = () => undefined) {
  const asked: string[] = []
  const stored: Record<string, unknown> = {}
  const clock = mock.clock(on, { now: 1_000_000 })
  let isOpen = false
  const seats: string[] = []
  on('command.register', () => ({ value: { command: 'worktrees' } }))
  on('ui.open', () => {
    isOpen = true
    seats.push('open')

    return { value: { isPlaced: true } }
  })
  on('ui.close', () => {
    isOpen = false
    seats.push('close')

    return { value: undefined }
  })
  on('store.get', (_: any, e: any) => ({ value: stored[e.key] }))
  on('store.set', (_: any, e: any) => {
    stored[e.key] = e.value

    return { value: undefined }
  })
  on('store.keys', () => ({ value: Object.keys(stored) }))
  on('store.delete', (_: any, e: any) => {
    delete stored[e.key]

    return { value: undefined }
  })
  on('session.append', (_: any, e: any, next: any) => next(e))
  on('session.id', () => ({ value: 'here' }))
  on('prompt.submit', (_: any, e: any) => ({ text: e.text }))
  on('turn.start', (_: any, e: any) => ({ turnId: e.turnId }))
  on('turn.complete', (_: any, e: any) => ({ text: e.answer }))
  let isRepo = true
  on('session.repo', () => ({ value: !isRepo ? null : { root: '/repo', remote: null, internal: false, name: null } }))
  const uses: Record<string, unknown>[] = []
  on('session.messages', () => ({
    value: [{ role: 'assistant', text: '', toolUses: uses.map((input, i) => ({ tool_use_id: `${i}`, tool: 'Bash', input })) }],
  }))
  on('session.attach', (_: any, e: any) => ({ clientId: e.clientId }))
  on('tool.call', () => ({ result: {} }))
  on('ui.panes', () => ({
    value: isOpen ? [{ id: 'worktrees', title: '', isShown: true, isFocused: false, isPlaced: true }] : [],
  }))
  on('session.start', (_: any, e: any) => ({ cwd: e.cwd }))
  on('process.run', (_: any, e: any) => {
    asked.push(e.argv.join(' '))

    const cwd = e.init?.cwd ?? e.cwd
    const said = over(e.argv, cwd)

    return { value: { ...answer(e.argv, cwd, gh), ...(typeof said === 'string' ? { stdout: said, exitCode: 0 } : said) } }
  })
  await $.session.start({ cwd: '/repo', surface: null, isInteractive: false })

  return { asked, uses, clock, stored, seats, leaveRepo: () => void (isRepo = false), isOpen: () => isOpen, close: () => void (isOpen = false) }
}

async function open(...args: Parameters<typeof start>) {
  const session = await start(...args)
  await args[0].command.run({ command: 'worktrees', args: '' })

  return session
}

/** Whether a worktree's Actions hold one. */
const offers = async (ui: any, path: string, action: string): Promise<boolean> =>
  (await ui.find({ key: `actions:${path}` }))?.props.options.some((one: { value: string }) => one.value === action) ?? false

async function until(check: () => Promise<unknown>) {
  for (let i = 0; i < 2000; i++) {
    if (await check()) return
    await Promise.resolve()
  }
  throw new Error(`never drew: ${check}`)
}

test('each worktree is compared with its PR base, or the default branch', async ($, on) => {
  const { asked } = await open($, on, JSON.stringify([PULL]))
  for (const surface of ['desktop', 'terminal'] as const) {
    const ui = await $.ui.mount({ ...PANE, surface })
    await until(() => ui.find({ type: 'Text', text: /^PR #7 · vs feat\/parent · 2 files · 1 uncommitted/ }))
    expect(await ui.find({ type: 'Text', text: /^2 files · 1 uncommitted/ })).toBeDefined()
    await ui.unmount()
  }
  expect(asked.some(line => line === 'git merge-base refs/remotes/origin/feat/parent HEAD')).toBe(true)
})

test('opening a worktree lists its files, and a file shows its diff', async ($, on) => {
  const { asked } = await open($, on, JSON.stringify([PULL]))
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  await until(() => ui.find({ key: 'tree:/repo/wt/child' }))
  await ui.press({ key: 'tree:/repo/wt/child' })
  await until(() => ui.find({ key: 'file:app/Foo.php' }))
  await ui.press({ key: 'file:app/Foo.php' })
  await until(async () => (await codeOn(ui))[0])
  expect(asked.some(line => line.includes('-M base-of-refs/remotes/origin/feat/parent -- app/Foo.php'))).toBe(true)

  await ui.press({ key: 'scope:uncommitted' })
  await until(async () => asked.some(line => line.includes('--numstat -z -M HEAD')))
  await ui.unmount()
})

test('a file opens from its row on the terminal too', async ($, on) => {
  await open($, on, JSON.stringify([PULL]))
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  await until(() => ui.find({ key: 'tree:/repo/wt/child' }))
  await ui.press({ key: 'tree:/repo/wt/child' })
  await until(() => ui.find({ key: 'file:app/Foo.php' }))
  await ui.press({ key: 'file:app/Foo.php' })
  await until(async () => (await codeOn(ui))[0])
  await ui.unmount()
})

test('without gh the pane says so and still compares with the default branch', async ($, on) => {
  await open($, on, '')
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  await until(() => ui.find({ type: 'Text', text: /gh: not logged in/ }))
  expect(await ui.find({ type: 'Text', text: /vs feat\/parent/ })).toBeUndefined()
  await ui.unmount()
})

test('git output with renames, binaries and detached heads is read', () => {
  expect(parseNumstat('1\t0\ta b.php\0' + '3\t2\t\0old.php\0new.php\0' + '-\t-\tlogo.png\0').map(f => [f.from, f.path, f.isBinary])).toEqual([
    ['', 'a b.php', false], ['old.php', 'new.php', false], ['', 'logo.png', true],
  ])
  expect(parseStatus('R  new.php\0old.php\0?? x.php\0').map(f => f.path)).toEqual(['new.php', 'x.php'])
  expect(parseWorktrees('worktree /a\nHEAD x\ndetached\n\nworktree /b\nHEAD y\nprunable gone').map(t => [t.path, t.branch])).toEqual([['/a', '']])
})

test('each file says how it changed: added, modified, deleted or renamed', () => {
  const raw = ':000000 100644 0 a A\0new.php\0:100644 100644 a b M\0app/Foo.php\0:100644 000000 a 0 D\0gone.php\0' +
    ':100644 100644 a b R090\0old.php\0moved.php\0'
  const stat = '4\t0\tnew.php\0' + '2\t1\tapp/Foo.php\0' + '0\t9\tgone.php\0' + '1\t1\t\0old.php\0moved.php\0'
  expect(parseNumstat(raw + stat).map(f => [f.kind, f.path, f.added, f.removed])).toEqual([
    ['A', 'new.php', 4, 0], ['M', 'app/Foo.php', 2, 1], ['D', 'gone.php', 0, 9], ['R', 'moved.php', 1, 1],
  ])
})

test('the base branches are fetched, each alone when fetching them together fails', async ($, on) => {
  const { asked } = await open($, on, JSON.stringify([PULL]))
  const fetched = (name: string) => `origin +refs/heads/${name}:refs/remotes/origin/${name}`
  await until(async () => asked.some(line => line.endsWith(fetched('feat/parent'))))
  expect(asked.some(line => line.endsWith(fetched('master')))).toBe(true)
})

test('an open pane follows edits by itself, and rests once closed', async ($, on) => {
  let added = 2
  const { asked, clock, close } = await open($, on, JSON.stringify([PULL]), (argv, cwd) =>
    argv.includes('--numstat') && cwd === '/repo/wt/child' ? `${added}\t1\tapp/Foo.php\0` : undefined,
  )
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  await until(() => ui.find({ key: 'tree:/repo/wt/child' }))
  await clock.advance(0)
  await ui.press({ key: 'tree:/repo/wt/child' })
  await until(() => ui.find({ type: 'Text', text: /^\+2/ }))
  added = 9
  await clock.advance(5_000)
  await until(() => ui.find({ type: 'Text', text: /^\+9/ }))

  close()
  await clock.advance(5_000)
  const before = asked.length
  await clock.advance(600_000)
  expect(asked.length).toBe(before)
  await ui.unmount()
})

test('every file and every part of a long diff can be reached', async ($, on) => {
  const many = Array.from({ length: 450 }, (_, i) => `1\t0\tf${String(i).padStart(3, '0')}.php\0`).join('')
  const long = '@@ -0,0 +1,3000 @@\n' + Array.from({ length: 3000 }, (_, i) => `+line ${i} ${'x'.repeat(40)}\n`).join('')
  const { clock } = await open($, on, '[]', argv =>
    argv.includes('--numstat') ? many : argv.includes('--literal-pathspecs') ? long : undefined,
  )
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  await until(() => ui.find({ key: 'tree:/repo/wt/solo' }))
  await clock.advance(0)
  await ui.press({ key: 'tree:/repo/wt/solo' })
  await until(() => ui.find({ type: 'Text', text: /Files 1–200 of 451/ }))
  await ui.press({ key: 'top-next' })
  await ui.press({ key: 'top-next' })
  await until(() => ui.find({ type: 'Text', text: /Files 401–451 of 451/ }))
  await ui.press({ key: 'file:f449.php' })
  await until(() => ui.find({ type: 'Text', text: /Part 1 of 3/ }))
  await ui.press({ key: 'diff-next' })
  await until(() => ui.find({ type: 'Text', text: /Part 2 of 3/ }))
  await ui.unmount()
})

/** A 100-line file with lines 40 and 80 changed, as git gives it whole and as usual. */
const FILE = Array.from({ length: 100 }, (_, i) => i + 1)
const changed = (n: number) => (n === 40 || n === 80 ? [`-old ${n}`, `+new ${n}`] : [` line ${n}`])
const piece = (from: number, to: number, heading: string) =>
  [`@@ -${from},${to - from + 1} +${from},${to - from + 1} @@${heading}`, ...FILE.slice(from - 1, to).flatMap(changed)].join('\n')
const WHOLE = `--- a\n+++ b\n${piece(1, 100, '')}\n`
const USUAL = `--- a\n+++ b\n${piece(37, 43, ' line 30')}\n${piece(77, 83, ' line 70')}\n`

test('a diff without revealed lines is the one git gives, and knows what it hides', () => {
  const { diff, lastLine } = focus(WHOLE, USUAL, [])
  expect(`--- a\n+++ b\n${diff}\n`).toBe(USUAL)
  const [hunks] = findGaps(paginate(diff).pages, lastLine)
  expect(hunks!.map(hunk => [hunk.above, hunk.below])).toEqual([
    [{ from: 1, to: 36 }, null],
    [{ from: 44, to: 76 }, { from: 84, to: 100 }],
  ])
})

test('revealed lines join the hunks they reach, and a heading goes once its line shows', () => {
  expect(focus(WHOLE, USUAL, [{ from: 32, to: 36 }]).diff).toBe(`${piece(32, 43, ' line 30')}\n${piece(77, 83, ' line 70')}`)
  expect(focus(WHOLE, USUAL, [{ from: 28, to: 36 }]).diff).toBe(`${piece(28, 43, '')}\n${piece(77, 83, ' line 70')}`)
  expect(focus(WHOLE, USUAL, [{ from: 44, to: 76 }]).diff).toBe(piece(37, 83, ' line 30'))
  const all = focus(WHOLE, USUAL, [{ from: 1, to: 100 }])
  expect(findGaps(paginate(all.diff).pages, all.lastLine)[0]!.map(hunk => [hunk.above, hunk.below])).toEqual([[null, null]])
})

test('new and deleted files hide nothing, and a missing last newline stays with its line', () => {
  for (const text of ['@@ -0,0 +1,2 @@\n+a\n+b', '@@ -1,2 +0,0 @@\n-a\n-b\n\\ No newline at end of file']) {
    const { diff, lastLine } = focus(text, text, [])
    expect(diff).toBe(text)
    expect(findGaps(paginate(diff).pages, lastLine)[0]!.map(hunk => [hunk.above, hunk.below])).toEqual([[null, null]])
  }
})

test('the arrows show more lines above and below, and closing the file hides them again', async ($, on) => {
  await open($, on, '[]', argv =>
    argv.includes('--literal-pathspecs') ? (argv.includes('-U3') ? USUAL : WHOLE) : undefined,
  )
  for (const surface of ['desktop', 'terminal'] as const) {
    const ui = await $.ui.mount({ ...PANE, surface })
    const says = (text: RegExp) => until(() => ui.find({ type: 'Text', text }))
    if (surface === 'desktop') {
      await until(() => ui.find({ key: 'tree:/repo/wt/solo' }))
      await ui.press({ key: 'tree:/repo/wt/solo' })
    }
    await until(() => ui.find({ key: 'file:app/Foo.php' }))
    await ui.press({ key: 'file:app/Foo.php' })
    await says(/^36 hidden lines$/)
    await says(/^33 hidden lines$/)
    expect(await ui.find({ key: 'reveal-further down:1' })).toBeUndefined()
    await ui.press({ key: 'reveal-further up:1' })
    await says(/^16 hidden lines$/)
    await ui.press({ key: 'reveal-further down:44' })
    await says(/^13 hidden lines$/)
    await ui.press({ key: 'reveal-hidden here:64' })
    await ui.press({ key: 'reveal-hidden here:84' })
    await until(async () => (await ui.find({ key: 'reveal-hidden here:84' })) === undefined)
    expect(await ui.find({ type: 'Text', text: /^13 hidden lines$/ })).toBeUndefined()
    await ui.press({ key: 'file:app/Foo.php' })
    await ui.press({ key: 'file:app/Foo.php' })
    await says(/^36 hidden lines$/)
    await ui.press({ key: 'file:app/Foo.php' })
    await ui.unmount()
  }
})

test('the parts of a diff hold every line once, under headers that count them', () => {
  const body = [' ctx', '-old', ...Array.from({ length: 40 }, (_, i) => `+new ${i}`), ' end', '\\ No newline at end of file']
  const { pages } = paginate(`--- a\n+++ b\n@@ -10,3 +10,42 @@ fn\n${body.join('\n')}\n@@ -90 +129 @@\n-x\n+y\n`, 120)
  expect(pages.length).toBeGreaterThan(2)
  const lines = pages.flatMap(page => page.split('\n'))
  expect(lines.filter(line => !line.startsWith('@@'))).toEqual([...body, '-x', '+y'])

  let next = 10
  for (const part of pages.join('\n').split(/^(?=@@ )/m)) {
    const [header, ...rest] = part.replace(/\n$/, '').split('\n')
    const [, , oldCount, start, count] = header!.match(/^@@ -(\d+),(\d+) \+(\d+),(\d+) @@/)!.map(Number)
    expect(count).toBe(rest.filter(line => line[0] === '+' || line[0] === ' ').length)
    expect(oldCount).toBe(rest.filter(line => line[0] === '-' || line[0] === ' ').length)
    expect(start).toBe(start === 129 ? 129 : next)
    next = start! + count!
  }
})

test('the app gets the pane in its sidebar by itself, and loads it once it is drawn', async ($, on) => {
  const { asked, clock, isOpen } = await start($, on, JSON.stringify([PULL]))
  expect(isOpen()).toBe(false)
  await $.session.attach({ surface: 'desktop', clientId: 'app' })
  expect(isOpen()).toBe(true)
  await clock.advance(60_000)
  expect(asked.some(line => line.startsWith('gh '))).toBe(false)

  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  await clock.advance(1)
  await until(() => ui.find({ type: 'Text', text: /vs feat\/parent/ }))
  await ui.unmount()
})

test('a pane the person closed stays out of new sessions until the command is run', async ($, on) => {
  const { stored, isOpen } = await start($, on, '[]')
  stored['is-wanted'] = false
  await $.session.attach({ surface: 'desktop', clientId: 'app' })
  expect(isOpen()).toBe(false)
  await $.command.run({ command: 'worktrees', args: '' } as any)
  expect(isOpen()).toBe(true)
  expect(stored['is-wanted']).toBe(true)
})

test('sessions on one repository share what GitHub answered', async ($, on) => {
  const { asked, stored, close } = await open($, on, JSON.stringify([PULL]))
  await until(async () => stored['synced:/repo/.git'])
  close()
  const before = asked.filter(line => line.startsWith('gh ') || line.includes('git fetch')).length
  await $.command.run({ command: 'worktrees', args: '' } as any)
  expect(asked.filter(line => line.startsWith('gh ') || line.includes('git fetch')).length).toBe(before)
})

test('deleting a worktree says what is lost and waits for a yes', async ($, on) => {
  const { asked, clock } = await open($, on, JSON.stringify([PULL]))
  const removed = () => asked.filter(line => line.includes('worktree remove'))
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  await until(() => ui.find({ key: 'tree:/repo/wt/child' }))
  await clock.advance(0)
  await ui.press({ key: 'tree:/repo/wt/child' })
  await ui.select({ key: 'actions:/repo/wt/child', value: 'remove' })
  await until(() => ui.find({ type: 'Text', text: /1 uncommitted file will be lost for good/ }))
  expect(await ui.find({ type: 'Text', text: /In use right now by: claude\./ })).toBeDefined()
  await ui.press({ key: 'remove-cancel' })
  expect(await ui.find({ key: 'remove-confirm' })).toBeUndefined()
  expect(removed()).toEqual([])

  await ui.select({ key: 'actions:/repo/wt/child', value: 'remove' })
  await until(() => ui.find({ key: 'remove-confirm' }))
  await ui.press({ key: 'remove-confirm' })
  await until(() => ui.find({ type: 'Text', text: /Deleted the worktree child and its branch feat\/child, which was at ref\./ }))
  expect(removed()).toEqual(['git -C /repo worktree remove --force -- /repo/wt/child'])
  expect(asked.at(-1)).toBe('git branch -D -- feat/child')
  await ui.unmount()
})

test('a worktree that changed since the question is not deleted', async ($, on) => {
  let dirty = '?? new.php\0'
  const { asked, clock } = await open($, on, '[]', (argv, cwd) =>
    argv.includes('status') && cwd === '/repo/wt/solo' ? dirty : undefined,
  )
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  await until(() => ui.find({ key: 'tree:/repo/wt/solo' }))
  await clock.advance(0)
  await ui.press({ key: 'tree:/repo/wt/solo' })
  await ui.select({ key: 'actions:/repo/wt/solo', value: 'remove' })
  await until(() => ui.find({ key: 'remove-confirm' }))
  dirty += '?? more.php\0'
  await ui.press({ key: 'remove-confirm' })
  await until(() => ui.find({ type: 'Text', text: /changed while you were deciding/ }))
  expect(await ui.find({ type: 'Text', text: /2 uncommitted files will be lost/ })).toBeDefined()
  expect(asked.some(line => line.includes('worktree remove'))).toBe(false)
  await ui.unmount()
})

test('the main checkout offers no delete', async ($, on) => {
  const { clock } = await open($, on, '[]')
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  await until(() => ui.find({ key: 'tree:/repo' }))
  await clock.advance(0)
  await ui.press({ key: 'tree:/repo' })
  await until(() => ui.find({ key: 'back' }))
  expect(await offers(ui, '/repo', 'remove')).toBe(false)
  await ui.unmount()
})

test('only programs inside the folder count as using it', () => {
  expect(parseUsers('p1\ncnode\nfcwd\nn/w/a\np2\nczsh\nfcwd\nn/w/ab\np3\ncphp\nfcwd\nn/w/a/b\n', '/w/a')).toEqual(['node', 'php'])
})

test('each row of the list deletes its own worktree, and only that one', async ($, on) => {
  const { asked, clock } = await open($, on, '[]')
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  await until(() => ui.find({ key: 'tree:/repo/wt/child' }))
  await clock.advance(0)
  expect(await offers(ui, '/repo', 'remove')).toBe(false)

  await ui.select({ key: 'actions:/repo/wt/child', value: 'remove' })
  await until(() => ui.find({ type: 'Text', text: /Delete the worktree child\?/ }))
  await ui.select({ key: 'actions:/repo/wt/solo', value: 'remove' })
  await until(() => ui.find({ type: 'Text', text: /Delete the worktree solo\?/ }))
  expect(await ui.find({ type: 'Text', text: /Delete the worktree child\?/ })).toBeUndefined()

  await ui.press({ key: 'remove-confirm' })
  await until(() => ui.find({ type: 'Text', text: /Deleted the worktree solo/ }))
  expect(asked.filter(line => line.includes('worktree remove'))).toEqual([
    'git -C /repo worktree remove --force -- /repo/wt/solo',
  ])
  expect(await ui.find({ key: 'tree:/repo/wt/child' })).toBeDefined()
  expect(await ui.find({ key: 'tree:/repo/wt/solo' })).toBeUndefined()
  await ui.unmount()
})

test('the command brings a pane that is already open to the front', async ($, on) => {
  const { clock, seats } = await open($, on, '[]')
  expect(seats).toEqual(['open'])

  const ran = $.command.run({ command: 'worktrees', args: '' } as any)
  await until(async () => seats.includes('close'))
  await clock.advance(100)
  await ran
  expect(seats).toEqual(['open', 'close', 'open'])
})

test('the right-click menu opens the pane, or brings an open one to the front', async ($, on) => {
  const { clock, stored, seats } = await start($, on, '[]')
  stored['is-wanted'] = false
  const ui = await $.ui.mount(MENU)
  await ui.press({ key: 'open-worktrees' })
  await until(async () => stored['is-wanted'] === true)
  expect(seats).toEqual(['open'])

  const pressed = ui.press({ key: 'open-worktrees' })
  await until(async () => seats.includes('close'))
  await clock.advance(100)
  await pressed
  expect(seats).toEqual(['open', 'close', 'open'])
  await ui.unmount()
})

test('outside a git repository the right-click menu is left alone', async ($, on) => {
  const { leaveRepo } = await start($, on, '[]')
  leaveRepo()
  const ui = await $.ui.mount(MENU)
  expect(await ui.find({ type: 'Button' })).toBeUndefined()
  await ui.unmount()
})

async function openSelecting(...args: Parameters<typeof start>) {
  const session = await open(...args)
  const ui = await args[0].ui.mount({ ...PANE, surface: 'desktop' })
  await until(() => ui.find({ key: 'tree:/repo/wt/child' }))
  await session.clock.advance(0)
  await ui.press({ key: 'bulk' })

  return { ...session, ui, removed: () => session.asked.filter(line => line.includes('worktree remove')) }
}

test('the selected worktrees are deleted together, after one question', async ($, on) => {
  const { ui, removed } = await openSelecting($, on, '[]')
  expect(await ui.find({ key: 'pick:/repo' })).toBeUndefined()
  expect(await offers(ui, '/repo/wt/child', 'remove')).toBe(false)
  expect(await ui.find({ key: 'bulk-delete' })).toBeUndefined()

  await ui.press({ key: 'bulk-all' })
  await ui.press({ key: 'bulk-delete' })
  await until(() => ui.find({ type: 'Text', text: /Delete 2 worktrees\?/ }))
  expect(await ui.find({ type: 'Text', text: /feat\/child · loses 1 uncommitted file · in use by claude/ })).toBeDefined()
  expect(removed()).toEqual([])
  await ui.press({ key: 'bulk-confirm' })
  await until(() => ui.find({ type: 'Text', text: /Deleted 2 worktrees and 2 branches\.$/ }))
  expect(removed()).toEqual([
    'git -C /repo worktree remove --force -- /repo/wt/child',
    'git -C /repo worktree remove --force -- /repo/wt/solo',
  ])
  expect(await ui.find({ key: 'tree:/repo' })).toBeDefined()
  await ui.unmount()
})

test('the ones with warnings can be left out of a bulk delete', async ($, on) => {
  const { ui, removed } = await openSelecting($, on, '[]', (argv, cwd) =>
    argv.includes('status') && cwd === '/repo/wt/solo' ? '' : undefined,
  )
  await ui.press({ key: 'bulk-all' })
  await ui.press({ key: 'bulk-delete' })
  await until(() => ui.find({ key: 'bulk-clean' }))
  await ui.press({ key: 'bulk-clean' })
  await until(() => ui.find({ type: 'Text', text: /Delete 1 worktree\?/ }))
  await ui.press({ key: 'bulk-confirm' })
  await until(() => ui.find({ type: 'Text', text: /Deleted 1 worktree and 1 branch\./ }))
  expect(removed()).toEqual(['git -C /repo worktree remove -- /repo/wt/solo'])
  expect(await ui.find({ key: 'tree:/repo/wt/child' })).toBeDefined()
  await ui.unmount()
})

test('a bulk delete keeps the one that changed since the question, and goes on with the rest', async ($, on) => {
  let dirty = '?? new.php\0'
  const { ui, removed } = await openSelecting($, on, '[]', (argv, cwd) =>
    argv.includes('status') && cwd === '/repo/wt/child' ? dirty : undefined,
  )
  await ui.press({ key: 'pick:/repo/wt/child' })
  await ui.press({ key: 'pick:/repo/wt/solo' })
  await ui.press({ key: 'bulk-delete' })
  await until(() => ui.find({ key: 'bulk-confirm' }))
  dirty += '?? more.php\0'
  await ui.press({ key: 'bulk-confirm' })
  await until(() => ui.find({ type: 'Text', text: /feat\/child: changed while you were deciding/ }))
  expect(removed()).toEqual(['git -C /repo worktree remove --force -- /repo/wt/solo'])
  expect(await ui.find({ type: 'Text', text: /1 of 1 selected/ })).toBeDefined()
  await ui.unmount()
})

test('changing the selection withdraws the question', async ($, on) => {
  const { ui, removed } = await openSelecting($, on, '[]')
  await ui.press({ key: 'pick:/repo/wt/child' })
  await ui.press({ key: 'bulk-delete' })
  await until(() => ui.find({ key: 'bulk-confirm' }))
  await ui.press({ key: 'pick:/repo/wt/solo' })
  expect(await ui.find({ key: 'bulk-confirm' })).toBeUndefined()
  await ui.press({ key: 'bulk' })
  expect(await offers(ui, '/repo/wt/child', 'remove')).toBe(true)
  expect(removed()).toEqual([])
  await ui.unmount()
})

test('a worktree holding another one is not deleted before it', async ($, on) => {
  let trees = `${WORKTREES}\n\nworktree /repo/wt/child/wt/inner\nHEAD d\nbranch refs/heads/inner`
  const { ui, removed } = await openSelecting($, on, '[]', argv => {
    if (argv.includes('remove')) trees = trees.split('\n\n').filter(one => !one.startsWith(`worktree ${argv.at(-1)}\n`)).join('\n\n')

    return argv.includes('list') && argv.includes('worktree') ? trees : undefined
  })
  await ui.press({ key: 'pick:/repo/wt/child' })
  await ui.press({ key: 'bulk-delete' })
  await until(() => ui.find({ type: 'Text', text: /feat\/child: Another worktree is inside this one: inner/ }))
  await ui.press({ key: 'bulk' })
  await ui.select({ key: 'actions:/repo/wt/child', value: 'remove' })
  await until(() => ui.find({ type: 'Text', text: /^Another worktree is inside this one: inner/ }))
  expect(removed()).toEqual([])

  await ui.press({ key: 'bulk' })
  await ui.press({ key: 'pick:/repo/wt/child' })
  await ui.press({ key: 'pick:/repo/wt/child/wt/inner' })
  await ui.press({ key: 'bulk-delete' })
  await until(() => ui.find({ key: 'bulk-confirm' }))
  await ui.press({ key: 'bulk-confirm' })
  await until(() => ui.find({ type: 'Text', text: /Deleted 2 worktrees/ }))
  expect(removed().map(line => line.split(' ').at(-1))).toEqual(['/repo/wt/child/wt/inner', '/repo/wt/child'])
  await ui.unmount()
})

test('a locked worktree cannot be deleted until it is unlocked', async ($, on) => {
  let locked = '\nlocked kept for later'
  const { asked, clock } = await open($, on, '[]', argv => {
    if (argv.includes('lock')) locked = '\nlocked'
    if (argv.includes('unlock')) locked = ''

    return argv.includes('list') && argv.includes('worktree') ? WORKTREES.replace('feat/child', `feat/child${locked}`) : undefined
  })
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  await until(() => ui.find({ type: 'Text', text: /^2 files · locked: kept for later/ }))
  await clock.advance(0)
  expect(await offers(ui, '/repo', 'lock')).toBe(false)
  expect(await offers(ui, '/repo/wt/child', 'remove')).toBe(false)
  await ui.press({ key: 'bulk' })
  expect(await ui.find({ key: 'pick:/repo/wt/child' })).toBeUndefined()
  expect(await ui.find({ key: 'pick:/repo/wt/solo' })).toBeDefined()
  await ui.press({ key: 'bulk' })

  await ui.select({ key: 'actions:/repo/wt/child', value: 'lock' })
  await until(() => offers(ui, '/repo/wt/child', 'remove'))
  await ui.select({ key: 'actions:/repo/wt/child', value: 'remove' })
  await until(() => ui.find({ key: 'remove-confirm' }))
  await ui.select({ key: 'actions:/repo/wt/child', value: 'lock' })
  await until(() => ui.find({ type: 'Text', text: /^2 files · locked/ }))
  expect(await ui.find({ key: 'remove-confirm' })).toBeUndefined()
  expect(asked.filter(line => /worktree (un)?lock/.test(line))).toEqual([
    'git worktree unlock -- /repo/wt/child',
    'git worktree lock -- /repo/wt/child',
  ])
  await ui.unmount()
})

test('a lock set elsewhere shows up by itself', async ($, on) => {
  let locked = ''
  const { clock } = await open($, on, '[]', argv =>
    argv.includes('list') && argv.includes('worktree') ? WORKTREES + locked : undefined,
  )
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  await until(() => offers(ui, '/repo/wt/solo', 'remove'))
  await clock.advance(0)
  locked = '\nlocked'
  await clock.advance(5_000)
  await until(() => ui.find({ type: 'Text', text: /^2 files · locked/ }))
  expect(await offers(ui, '/repo/wt/solo', 'remove')).toBe(false)
  await ui.unmount()
})

test('commits nothing else holds are named before the branch goes, and where it was after', async ($, on) => {
  const { asked, ui } = await openSelecting($, on, '[]', (argv, cwd) =>
    argv.includes('rev-list') && cwd === '/repo/wt/solo' ? '3\n' : argv.includes('status') || argv[0] === 'lsof' ? '' : undefined,
  )
  await ui.press({ key: 'bulk-all' })
  await ui.press({ key: 'bulk-delete' })
  await until(() => ui.find({ type: 'Text', text: /fix\/solo · loses 3 commits not pushed and on no other branch/ }))
  expect(await ui.find({ key: 'bulk-clean' })).toBeDefined()
  expect(await ui.find({ key: 'bulk-confirm', text: /Delete 2 worktrees and lose 3 commits/ })).toBeDefined()
  expect(asked.some(line => line.endsWith('--not --exclude=fix/solo --branches --remotes --tags'))).toBe(true)
  await ui.press({ key: 'bulk-confirm' })
  await until(() => ui.find({ type: 'Text', text: /Deleted 2 worktrees and 2 branches\. fix\/solo was at ref\./ }))
  expect(asked.filter(line => line.includes('branch -D'))).toEqual(['git branch -D -- feat/child', 'git branch -D -- fix/solo'])
  await ui.unmount()
})

test('a worktree whose branch gained a commit since the question is kept, with its branch', async ($, on) => {
  let commits = '0\n'
  const { asked, ui, removed } = await openSelecting($, on, '[]', argv => (argv.includes('rev-list') ? commits : undefined))
  await ui.press({ key: 'bulk' })
  await ui.select({ key: 'actions:/repo/wt/solo', value: 'remove' })
  await until(() => ui.find({ key: 'remove-confirm' }))
  commits = '1\n'
  await ui.press({ key: 'remove-confirm' })
  await until(() => ui.find({ type: 'Text', text: /changed while you were deciding/ }))
  expect(await ui.find({ type: 'Text', text: /1 commit not pushed and on no other branch/ })).toBeDefined()
  expect(removed()).toEqual([])
  expect(asked.some(line => line.includes('branch -D'))).toBe(false)
  await ui.unmount()
})

test('the default branch outlives its worktree', async ($, on) => {
  const { asked, ui } = await openSelecting($, on, '[]', argv =>
    argv.includes('symbolic-ref') ? 'origin/fix/solo\n' : undefined,
  )
  await ui.press({ key: 'bulk' })
  await ui.select({ key: 'actions:/repo/wt/solo', value: 'remove' })
  await until(() => ui.find({ type: 'Text', text: /The branch fix\/solo is kept/ }))
  await ui.press({ key: 'remove-confirm' })
  await until(() => ui.find({ type: 'Text', text: /Deleted the worktree solo\.$/ }))
  expect(asked.some(line => line.includes('branch -D'))).toBe(false)
  await ui.unmount()
})

test('the worktree a session works in is read from its tool calls', () => {
  const trees = ['', '/.claude/worktrees/split', '/.claude/worktrees/split-2'].map((end, i) => ({
    path: `/Users/me/API${end}`, isMain: i === 0, isCurrent: i === 0,
  }))
  const [main, split, split2] = trees.map(tree => tree.path) as [string, string, string]
  const at = (commands: string[], known?: string) => activePath(trees, commands.map(command => ({ command })), known)

  expect(at([])).toBe(main)
  expect(at([], split)).toBe(split)
  expect(at([], '/deleted')).toBe(main)
  expect(at([`cd ${main}; git worktree add ${split}`])).toBe(split)
  expect(at([`cd ${split2} && ls`])).toBe(split2)
  expect(at(['cat .claude/worktrees/split/a.php'])).toBe(split)
  expect(at(['cd ~/API/.claude/worktrees/split'])).toBe(split)
  expect(at(['cd /Users/me/Web/.claude/worktrees/split'])).toBe(main)
  // One look elsewhere, or a call over both, changes nothing.
  expect(at([`cd ${split}`, `cd ${split}`, `cd ${split2}`])).toBe(split)
  expect(at([`cd ${split}`, `diff ${split}/a ${split2}/a`])).toBe(split)
  // Older work gives way to newer, and notes in the main checkout do not count.
  expect(at([...Array(20).fill(`cd ${split}`), ...Array(6).fill(`cd ${split2}`)])).toBe(split2)
  expect(activePath(trees, [{ file_path: `${split}/a` }, { file_path: `${main}/.claude/plans/a.md` }, { content: main }], undefined)).toBe(split)
  // A session in a worktree of its own stays there.
  expect(activePath(trees.map((tree, i) => ({ ...tree, isCurrent: i === 2 })), [{ command: `cd ${split}` }], undefined)).toBe(split2)
})

test('the worktree the session works in comes first, and follows the session', async ($: any, on) => {
  const { uses, clock, close } = await start($, on, '[]')
  uses.push({ command: 'cd /repo/wt/solo; ls' })
  await $.command.run({ command: 'worktrees', args: '' })
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  const first = async () => (await ui.findAll({ type: 'Button' })).map((one: any) => `${one.key} ${one.props?.label ?? one.text}`).find((one: string) => one.startsWith('tree:')) ?? ''
  await until(async () => /fix\/solo \(this session\)/.test(await first()))
  expect(await offers(ui, '/repo/wt/solo', 'remove')).toBe(true)

  uses.push({ command: 'cd /repo/wt/child; ls' }, { command: 'cd /repo/wt/child; ls' })
  await $.tool.call({ tool: 'Bash', command: 'ls' })
  for (let i = 0; i < 3; i++) await clock.advance(5_000)
  await until(async () => /feat\/child \(this session\)/.test(await first()))
  await ui.unmount()
  close()
})

test('the commit view starts at the uncommitted changes, and goes back one commit at a time', async ($, on) => {
  const log = ['c2\x1fc1\x1f940\x1fSecond', 'c1\x1fc0 m9\x1f400\x1fFirst'].join('\n')
  const { asked } = await open($, on, '[]', argv => (argv.includes('log') ? `${log}\n` : undefined))
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  await until(() => ui.find({ key: 'tree:/repo/wt/solo' }))
  await ui.press({ key: 'tree:/repo/wt/solo' })
  await ui.press({ key: 'scope:commit' })
  await until(() => ui.find({ type: 'Text', text: /^Uncommitted changes · 2 commits$/ }))
  await until(async () => asked.some(line => line.endsWith('--numstat -z -M HEAD')))
  await until(() => ui.find({ key: 'file:new.php' }))
  expect(await ui.find({ key: 'step-next' })).toBeUndefined()
  await ui.press({ key: 'step-back' })
  await until(() => ui.find({ type: 'Text', text: /^Commit 2 of 2$/ }))
  await until(async () => asked.some(line => line.endsWith('--numstat -z -M c1 c2')))
  await ui.press({ key: 'file:app/Foo.php' })
  await until(async () => (await codeOn(ui))[0])
  expect(asked.some(line => line.endsWith('-U3 -M c1 c2 -- app/Foo.php'))).toBe(true)
  await ui.press({ key: 'step-back' })
  await until(() => ui.find({ type: 'Text', text: /^Commit 1 of 2$/ }))
  expect(await ui.find({ type: 'Text', text: /^A merge:/ })).toBeDefined()
  await until(async () => asked.some(line => line.endsWith('--numstat -z -M c0 c1')))
  await ui.select({ key: 'step', value: 'none' })
  await until(() => ui.find({ type: 'Text', text: /^Uncommitted changes · 2 commits$/ }))
  await until(() => ui.find({ key: 'file:new.php' }))
  await ui.unmount()
})

const COMPOSER = { kind: 'composer' } as const

test('each message keeps what it changed, one typed during a turn included', async ($: any, on) => {
  const now: Record<string, string> = { '/repo': 'm0', '/repo/wt/child': 'c0', '/repo/wt/solo': 's0' }
  const { asked, clock, stored } = await open($, on, '[]', (argv, cwd) => (argv[0] === 'sh' ? `${now[cwd!]} head\n` : undefined))
  const key = 'messages:/repo/wt/solo:here'
  const saved = () => ((stored[key] ?? []) as any[]).map(one => [one.text, one.from.tree, one.to.tree])
  const edit = async (tree: string) => {
    await $.tool.call({ tool: 'Edit', file_path: '/repo/wt/solo/a.php', old_string: 'a', new_string: 'b' })
    now['/repo/wt/solo'] = tree
  }
  const end = (turnId: string) => $.turn.complete({ turnId, answer: '', durationMs: 1, isAborted: false, reason: 'answer' })

  await $.prompt.submit({ text: 'First', wait: false, origin: COMPOSER })
  await $.turn.start({ text: 'First', turnId: 't1' })
  await edit('s1')
  // Another session's work, in a worktree this message did not touch.
  now['/repo/wt/child'] = 'c1'
  await end('t1')
  await until(async () => saved().length === 1)
  expect(saved()).toEqual([['First', 's0', 's1']])

  await clock.advance(60_000)
  // Queued behind the running turn: it starts with its own turn, not when typed.
  await $.prompt.submit({ text: 'Second', wait: false, origin: COMPOSER, turnId: 't1' })
  await edit('s2')
  await end('t1')
  await $.turn.start({ text: 'Second', turnId: 't2' })
  await edit('s3')
  await end('t2')
  await until(async () => saved().length === 2)
  expect(saved()).toEqual([['First', 's0', 's2'], ['Second', 's2', 's3']])

  // Typed during a turn and read within it: it starts there, without a turn of its own.
  await clock.advance(60_000)
  await $.turn.start({ text: '', turnId: 't2b' })
  await $.prompt.submit({ text: 'Third', wait: false, origin: COMPOSER, turnId: 't2b' })
  await edit('s4')
  await $.session.append({
    message: { type: 'attachment', name: 'queued_command', role: 'user', content: [{ type: 'text', text: 'The user sent: Third' }] },
  })
  await edit('s5')
  await end('t2b')
  await until(async () => saved().length === 3)
  expect(saved().slice(1)).toEqual([['Second', 's2', 's4'], ['Third', 's4', 's5']])

  // A message that changes nothing is not listed.
  await $.prompt.submit({ text: 'Only a question', wait: false, origin: COMPOSER })
  await $.turn.start({ text: 'Only a question', turnId: 't3' })
  await end('t3')
  expect(Object.keys(stored).filter(one => one.startsWith('messages:'))).toEqual([key])

  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  await until(() => ui.find({ key: 'tree:/repo/wt/solo' }))
  await ui.press({ key: 'tree:/repo/wt/solo' })
  await ui.press({ key: 'scope:message' })
  await until(() => ui.find({ type: 'Text', text: /^Message 3 of 3$/ }))
  await until(async () => asked.some(line => line.endsWith('--numstat -z -M s4 s5')))
  await ui.unmount()
})

test('only what the person sent starts a message, and its text is kept short', () => {
  const from = (kind: string, text = 'Hi') => isFromPerson({ text, origin: { kind } })
  expect([from('composer'), from('sdk'), from('bridge')]).toEqual([true, true, true])
  expect([from('task-notification'), from('peer'), from('sdk', '<ci-monitor-event>x')]).toEqual([false, false, false])
  expect(shortText('<system-reminder>x</system-reminder>Fix\n the  bug')).toBe('Fix the bug')
})

test('a message that undid its own changes is taken out, and old ones expire', () => {
  const at = 20 * 24 * 60 * 60_000
  const one = (id: string, to: string, when = at) => ({
    id, text: id, at: when, session: 's', branch: 'b', from: { tree: 'a', head: 'h' }, to: { tree: to, head: 'h' },
  })
  expect(keep([one('old', 'b', 0), one('x', 'b')], one('y', 'c'), at).map(m => m.id)).toEqual(['x', 'y'])
  expect(keep([one('x', 'b'), one('y', 'c')], one('y', 'a'), at).map(m => m.id)).toEqual(['x'])
})

test('the pane draws at every width, and a file leads on to the next', async ($, on) => {
  const list = Array.from({ length: 20 }, (_, i) => `3\t1\tapp/f${String(i).padStart(2, '0')}.php\0`).join('')
  await open($, on, JSON.stringify([PULL]), argv => (argv.includes('--numstat') ? list : undefined))
  for (const surface of ['desktop', 'terminal'] as const) {
    for (const bodyColumns of [30, 60, 140]) {
      const ui = await $.ui.mount({ ...PANE, surface, props: { ...PANE.props, bodyColumns } })
      await until(() => ui.find({ key: 'tree:/repo/wt/child' }))
      await ui.press({ key: 'tree:/repo/wt/child' })
      await until(() => ui.find({ key: 'file:app/f00.php' }))
      expect((await ui.findAll({ key: 'filter' })).length).toBe(1)
      await ui.press({ key: 'file:app/f00.php' })
      await until(() => ui.find({ key: 'file-next' }))
      await ui.press({ key: 'file-next' })
      await until(async () => (await codeOn(ui))[0]?.path === 'app/f01.php')
      expect(await ui.find({ key: 'file:app/f02.php' })).toBeUndefined()
      await ui.press({ key: 'file-back' })
      await until(async () => (await codeOn(ui))[0]?.path === 'app/f00.php')
      await ui.press({ key: 'file-list' })
      expect((await codeOn(ui))[0]).toBeUndefined()
      await ui.press({ key: 'back' })
      await ui.unmount()
    }
  }
})

test('the list groups worktrees, newest first, and names only an unusual base', async ($, on) => {
  await open($, on, JSON.stringify([PULL]), (argv, cwd) =>
    argv.includes('--format=%ct') ? '400' : argv.includes('--shortstat') && cwd === '/repo/wt/solo' ? '' : undefined,
  )
  for (const surface of ['desktop', 'terminal'] as const) {
    const ui = await $.ui.mount({ ...PANE, surface })
    await until(() => ui.find({ type: 'Text', text: /^PR #7 · vs feat\/parent · 2 files · last commit 10m ago · 1 uncommitted$/ }))
    for (const title of [/^This session$/, /^Open pull requests$/, /^No pull request$/, /compared with master$/]) {
      expect(await ui.find({ type: 'Text', text: title })).toBeDefined()
    }
    const rows = (await ui.findAll({ type: 'Button' })).map((one: any) => String(one.key)).filter(key => key.startsWith('tree:'))
    expect(rows).toEqual(['tree:/repo', 'tree:/repo/wt/child', 'tree:/repo/wt/solo'])
    await ui.unmount()
  }
})

const PATHS = ['app/Models/User.php', 'app/Models/Team.php', 'app/helpers.php', 'docs/a/b/plan10.md', 'docs/a/b/plan9.md', 'README.md']
const CHANGED = [{ path: 'app/Models/User.php', kind: 'M' as const, from: '', added: 1, removed: 0, isBinary: false, isUntracked: false }]

test('the tree puts folders first, joins lone ones and marks what changed', () => {
  const rows = (open: string[]) => buildRows(PATHS, CHANGED, open).map(row => `${'  '.repeat(row.depth)}${row.name}${row.kind}${row.changed || ''}`)
  expect(rows([])).toEqual(['app1', 'docs/a/b', 'README.md'])
  expect(rows(['app', 'app/Models', 'docs/a/b'])).toEqual([
    'app1', '  Models1', '    Team.php', '    User.phpM', '  helpers.php', 'docs/a/b', '  plan9.md', '  plan10.md', 'README.md',
  ])
  expect(foldersOver('app/Models/User.php')).toEqual(['app', 'app/Models'])
})

test('search finds files by name first, then by folder, then by letters in order', () => {
  const found = (query: string) => findFiles(PATHS, CHANGED, query).map(row => row.path)
  expect(found('user')).toEqual(['app/Models/User.php'])
  expect(found('models php')).toEqual(['app/Models/Team.php', 'app/Models/User.php'])
  expect(found('hlprs')).toEqual(['app/helpers.php'])
  expect(found('nothing')).toEqual([])
})

test('a long file is cut in parts that keep the line numbers', () => {
  const { pages, lines } = pageText(Array.from({ length: 10 }, (_, i) => `line ${i + 1}`).join('\n'), 30)
  expect(lines).toBe(10)
  expect(pages.map(page => [page.startLine, page.text.split('\n')[0]])).toEqual([[1, 'line 1'], [5, 'line 5'], [9, 'line 9']])
})

/** Files in memory, with VS Code's settings and one theme among them. */
function disk(on: any, extra: Record<string, string> = {}) {
  const files = new Map<string, { text: string; version: number }>()
  const put = (path: string, text: string) => files.set(path, { text, version: (files.get(path)?.version ?? 0) + 1 })
  put('/home/Library/Application Support/Code/User/settings.json', '{\n  // mine\n  "workbench.colorTheme": "Mine",\n}')
  put('/home/.vscode/extensions/mine/package.json', '{"contributes":{"themes":[{"label":"Mine","path":"./mine.json"}]}}')
  put('/home/.vscode/extensions/mine/mine.json', '{"colors":{"editor.background":"#101010"},"tokenColors":[{"scope":"variable","settings":{"foreground":"#ff0000"}}]}')
  for (const path of PATHS) put(`/repo/wt/solo/${path}`, `<?php // ${path}\n$user = 1;\n`)
  for (const [path, text] of Object.entries(extra)) put(path, text)
  const at = (path: string) => {
    const file = files.get(path)
    if (!file) throw new Error(`no such file: ${path}`)

    return file
  }
  on('fs.read', (_: any, e: any) => ({ value: at(e.path).text }))
  on('fs.stat', (_: any, e: any) => {
    const { text, version } = at(e.path)

    return { value: { kind: 'file', size: new TextEncoder().encode(text).length, mtimeMs: version, isLink: false, version } }
  })
  on('fs.write', (_: any, e: any) => {
    if (e.ifVersion !== undefined && (files.get(e.path)?.version ?? 0) !== e.ifVersion) return { value: { isSet: false, version: 0 } }
    put(e.path, e.text)

    return { value: { isSet: true, version: files.get(e.path)!.version } }
  })

  return { put, text: (path: string) => at(path).text }
}
const list = (argv: readonly string[]) => {
  if (argv[0] === 'git' && argv.includes('ls-files')) return argv.includes('-c') ? `${PATHS.join('\0')}\0` : ''
  if (argv[0] === 'sh' && argv[2]?.includes('$HOME')) return '/home'
  if (argv[0] === 'sh' && argv[2]?.includes('grep -l')) return '/home/.vscode/extensions/mine/package.json\n'

  return undefined
}
const USER = '/repo/wt/solo/app/Models/User.php'

async function explore($: any, surface: 'desktop' | 'terminal') {
  const ui = await $.ui.mount({ ...PANE, surface })
  await until(() => ui.find({ key: 'tree:/repo/wt/solo' }))
  await ui.press({ key: 'tree:/repo/wt/solo' })
  await ui.press({ key: 'scope:explore' })
  await until(() => ui.find({ key: 'row:app' }))

  return ui
}

test('the theme is the one VS Code names, with what it includes', () => {
  expect(parseLoose('{ // a\n "u": "http://x", /* b */ "l": [1, 2,], }')).toEqual({ u: 'http://x', l: [1, 2] })
  const settings = { 'workbench.colorTheme': 'One', 'window.autoDetectColorScheme': true, 'workbench.preferredLightColorTheme': 'Day' }
  expect(wantedTheme(settings, false)).toBe('Day')
  expect(wantedTheme({ ...settings, 'window.autoDetectColorScheme': false }, false)).toBe('One')
  expect(themeFileIn({ contributes: { themes: [{ id: 'Dark Modern', label: '%x%', path: './d.json' }] } }, 'Default Dark Modern')).toBe('./d.json')
  const theme = readTheme('One', [
    { colors: { 'editor.background': '#111111' }, tokenColors: [{ scope: 'comment, string', settings: { foreground: '#222222', fontStyle: 'italic' } }] },
    { colors: { 'editor.background': '#999999', 'editor.foreground': '#eeeeee' }, tokenColors: [{ scope: ['string'], settings: { foreground: '#333333' } }] },
  ])
  expect([theme.background, theme.foreground, theme.tokens.string]).toEqual(['#111111', '#eeeeee', { color: '#222222', isItalic: true }])
})

test('code is colored by what each word is, over lines too', () => {
  const kinds = (text: string, key: string) =>
    highlight(text, key).map((pieces, i) => pieces.map(one => `${text.split('\n')[i]!.slice(one.from, one.to)}:${one.kind}`))
  expect(kinds('$this->name . User::find(1);', 'php')).toEqual([['$this:self', 'name:property', '.:operator', 'User:type', 'find:function', '1:number'].filter(one => one !== '.:operator')])
  expect(kinds('/* a\nb */ const x = `c\nd`', 'ts')).toEqual([['/* a:comment'], ['b */:comment', 'const:storage', 'x:variable', '=:operator', '`c:string'], ['d`:string']])
  expect(kinds('{"a": "b"}', 'json')).toEqual([['"a":key', '"b":string']])
})

test('typing, undo, new lines, indents and comments change the text as an editor does', () => {
  const b = newBuffer('if (a) {}\nb')
  move(b, { line: 0, column: 8 }, false)
  breakLine(b)
  for (const letter of 'xy') insert(b, letter, 'type')
  expect(textOf(b)).toBe('if (a) {\n    xy\n}\nb')
  undo(b, 'past')
  expect(textOf(b)).toBe('if (a) {\n    \n}\nb')
  undo(b, 'past')
  expect(textOf(b)).toBe('if (a) {}\nb')
  undo(b, 'future')
  undo(b, 'future')
  expect(textOf(b)).toBe('if (a) {\n    xy\n}\nb')
  move(b, { line: 1, column: 0 }, false)
  move(b, { line: 2, column: 1 }, true)
  toggleComment(b, '//')
  expect(textOf(b)).toBe('if (a) {\n//     xy\n// }\nb')
  toggleComment(b, '//')
  indent(b, 1)
  expect(textOf(b)).toBe('if (a) {\n        xy\n    }\nb')
})

test('light and dark try the own theme first, and work without VS Code', () => {
  expect(themesFor({ 'workbench.colorTheme': 'Mine' }, 'light', false)).toEqual(['Mine', 'Light Modern'])
  const both = { 'workbench.colorTheme': 'Mine', 'workbench.preferredDarkColorTheme': 'Night' }
  expect(themesFor(both, 'system', true)).toEqual(['Mine', 'Night', 'Dark Modern'])
  expect(themesFor({ ...both, 'window.autoDetectColorScheme': true }, 'system', true)).toEqual(['Night', 'Mine', 'Dark Modern'])
  expect(themesFor(undefined, 'vscode', true)).toEqual([])
  expect([isDarkColor('#282c34'), isDarkColor('#fff'), isDarkColor('#fafafaff')]).toEqual([true, false, false])
  expect([usualTheme(false).background, usualTheme(false).tokens.keyword?.color, usualTheme(true).background]).toEqual(['#ffffff', '#af00db', '#1f1f1f'])
})

test('the look picked is drawn, and System follows the Mac', async ($: any, on) => {
  disk(on)
  let isMacDark = false
  const { clock, stored } = await open($, on, '[]', argv => (argv[0] === 'defaults' ? (isMacDark ? 'Dark' : '') : list(argv)))
  const ui = await explore($, 'desktop')
  await ui.input({ key: 'search', text: 'user' })
  await until(() => ui.find({ key: 'row:app/Models/User.php' }))
  await ui.press({ key: 'row:app/Models/User.php' })
  const file = await $.ui.mount({ ...PANE, requestId: 'worktree-file', surface: 'desktop' })
  await until(() => file.find({ key: 'editor' }))
  const shows = (color: string) => until(async () => JSON.stringify(await file.drawn({ in: 'editor' })).includes(color))
  await shows('#101010')
  await file.select({ key: 'look', value: 'light' })
  await shows('#ffffff')
  // The own theme is a dark one, so it serves for dark.
  await file.select({ key: 'look', value: 'dark' })
  await shows('#101010')
  await file.select({ key: 'look', value: 'system' })
  await shows('#ffffff')
  expect(stored.look).toBe('system')
  isMacDark = true
  await clock.advance(5_000)
  await shows('#101010')
})

test('the look picked dresses the whole app, and VS Code gives it back', async ($: any, on) => {
  const themes: unknown[] = []
  on('theme.set', (_: any, e: any) => {
    themes.push(e.overrideColorScheme)

    return { value: { isDrawn: true, requestId: 'theme' } }
  })
  on('theme.clear', () => {
    themes.push('cleared')

    return { value: { isDrawn: false, reason: 'cleared' } }
  })
  let isMacDark = false
  const { clock, stored, close } = await open($, on, '[]', argv => (argv[0] === 'defaults' ? (isMacDark ? 'Dark' : '') : undefined))
  await $.session.attach({ clientId: 'app', surface: 'desktop' })
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  await until(() => ui.find({ key: 'look' }))
  // A theme of another mod stands until a look is picked.
  expect(themes).toEqual([])
  await ui.select({ key: 'look', value: 'dark' })
  await until(async () => themes.length === 1)
  await ui.select({ key: 'look', value: 'system' })
  await until(async () => themes.length === 2)
  // With every pane closed too.
  await ui.unmount()
  close()
  isMacDark = true
  await clock.advance(15_000)
  await until(async () => themes.length === 3)
  // Picked in another session.
  stored.look = 'vscode'
  await clock.advance(15_000)
  await until(async () => themes.length === 4)
  await clock.advance(60_000)
  expect(themes).toEqual(['dark', 'light', 'dark', 'cleared'])
})

test('what git found is read with its place in the line, long lines cut around it', () => {
  const search = { tree: '/t', query: 'needle', isCased: false, isWhole: false, isPattern: false }
  const { files, total, isCut } = readFound(`a.php\0${12}\0${5}\0    a Needle\na.php\0${20}\0${301}\0${'x'.repeat(300)}needle\nb.ph`, search)
  expect([files.length, total, isCut]).toEqual([1, 2, true])
  const [first, second] = files[0]!.lines
  expect(first).toEqual({ line: 12, text: 'a Needle', from: 2, to: 8, column: 6 })
  expect([second!.column, second!.text.slice(second!.from, second!.to)]).toEqual([300, 'needle'])
})

test('a file is edited, saved, and never written over a change made elsewhere', async ($: any, on) => {
  const files = disk(on)
  const copied: string[] = []
  on('ui.copy', (_: any, e: any) => {
    copied.push(e.text)

    return { value: { isCopied: true } } as never
  })
  on('ui.scroll', () => ({}))
  await open($, on, '[]', argv => (argv[0] === 'pbpaste' ? 'pasted' : list(argv)))
  const ui = await explore($, 'desktop')
  await ui.input({ key: 'search', text: 'user' })
  await until(() => ui.find({ key: 'row:app/Models/User.php' }))
  await ui.press({ key: 'row:app/Models/User.php' })
  const file = await $.ui.mount({ ...PANE, requestId: 'worktree-file', surface: 'desktop' })
  await until(() => file.find({ key: 'editor' }))
  await until(async () => JSON.stringify(await file.drawn({ in: 'editor' })).includes('#ff0000'))
  expect(JSON.stringify(await file.drawn({ in: 'editor' }))).toContain('#101010')

  const start = files.text(USER)
  const type = async (...keys: any[]) => {
    for (const key of keys) await file.key({ in: 'editor', ...(typeof key === 'string' ? { key } : key) })
  }
  await type('down', 'A', 'space', 'b')
  await until(() => file.find({ key: 'save' }))
  expect(files.text(USER)).toBe(start)
  await type({ key: 's', meta: true })
  await until(async () => !(await file.find({ key: 'save' })))
  expect(files.text(USER)).toBe(start.replace('$user', 'A b$user'))

  await type({ key: 'v', meta: true })
  await until(async () => JSON.stringify(await file.drawn({ in: 'editor' })).includes('pasted'))
  files.put(USER, 'theirs\n')
  await type({ key: 's', meta: true })
  await until(() => file.find({ key: 'keep-mine' }))
  expect(files.text(USER)).toBe('theirs\n')
  await file.press({ key: 'take-disk' })
  await until(async () => JSON.stringify(await file.drawn({ in: 'editor' })).includes('theirs'))
  expect(await file.find({ key: 'save' })).toBeUndefined()

  await type({ key: 'c', meta: true })
  await until(async () => copied.length > 0)
  await type('x')
  await until(() => file.find({ key: 'save' }))
  await file.press({ key: `close:${USER}` })
  await until(() => file.find({ key: 'close-save' }))
  await file.press({ key: 'close-stay' })
  expect(await file.find({ key: 'editor' })).toBeDefined()
  await file.press({ key: `close:${USER}` })
  await file.press({ key: 'close-drop' })
  await until(async () => !(await file.find({ key: 'editor' })))
  expect(files.text(USER)).toBe('theirs\n')
  await file.unmount()
  await ui.unmount()
})

test('text is searched in every file, and a line found opens in the editor', async ($: any, on) => {
  disk(on, { [USER]: Array.from({ length: 3000 }, (_, i) => `$line${i} = "value ${i}";`).join('\n') })
  on('ui.scroll', () => ({}))
  const asked: (readonly string[])[] = []
  const { clock } = await open($, on, '[]', argv => {
    if (argv[0] === 'sh' && argv.includes('grep')) {
      asked.push(argv)

      return `app/Models/User.php\x002001\x0010\0$line2000 = "value 2000";\n`
    }

    return list(argv)
  })
  const ui = await explore($, 'desktop')
  await ui.input({ key: 'search', text: 'value 2000' })
  await until(() => ui.find({ key: 'isCased' }))
  await clock.advance(300)
  await until(() => ui.find({ key: 'hit:app/Models/User.php:2001' }))
  expect(asked[0]!.slice(-3)).toEqual(['-F', '-e', 'value 2000'])
  await ui.press({ key: 'isCased' })
  await until(() => ui.find({ key: 'isCased', text: /Aa/ }))
  await clock.advance(300)
  await until(async () => asked.length === 2)
  expect(asked[1]).not.toContain('-i')
  await until(() => ui.find({ key: 'hit:app/Models/User.php:2001' }))
  const pressed = ui.press({ key: 'hit:app/Models/User.php:2001' })
  const file = await $.ui.mount({ ...PANE, requestId: 'worktree-file', surface: 'desktop' })
  await until(() => file.find({ key: 'editor' }))
  for (let i = 0; i < 20; i++) await clock.advance(20)
  await pressed
  // 3,000 lines fit no drawing whole: only those around what shows are drawn.
  const drawn = JSON.stringify(await file.drawn({ in: 'editor' }))
  expect(drawn.length < 100_000).toBe(true)
  expect(drawn).toContain('"value 5\\"'.replace('"', ''))
  await file.unmount()
  await ui.unmount()
})

test('the explorer opens folders and searches, and a file opens in its own tab', async ($: any, on) => {
  const opened: string[] = []
  const filled: string[] = []
  disk(on)
  on('prompt.fill', (_: any, e: any) => {
    filled.push(e.text)

    return { isFilled: true, text: e.text, cursor: 0 }
  })
  await open($, on, '[]', argv => (argv[0] === 'open' ? (opened.push(argv.join(' ')), '') : list(argv)))
  for (const surface of ['desktop', 'terminal'] as const) {
    const ui = await explore($, surface)
    if (!(await ui.find({ key: 'row:app/helpers.php' }))) await ui.press({ key: 'row:app' })
    await until(() => ui.find({ key: 'row:app/helpers.php' }))
    await ui.input({ key: 'search', text: 'user' })
    await until(() => ui.find({ key: 'row:app/Models/User.php' }))
    expect(await ui.find({ key: 'row:app' })).toBeUndefined()
    await ui.press({ key: 'row:app/Models/User.php' })

    const file = await $.ui.mount({ ...PANE, requestId: 'worktree-file', surface })
    // The editor is the desktop app's; elsewhere the file is shown to read.
    await until(() => file.find(surface === 'desktop' ? { key: 'editor' } : { type: 'Code' }))
    await file.press({ key: 'mention' })
    expect(filled.at(-1)).toBe('@/repo/wt/solo/app/Models/User.php ')
    await file.press({ key: 'editor-app' })
    expect(opened.at(-1)).toBe('open -a Visual Studio Code /repo/wt/solo/app/Models/User.php')
    await file.unmount()
    await ui.press({ key: 'search-clear' })
    await until(() => ui.find({ key: 'row:app' }))
    await ui.press({ key: 'back' })
    await ui.unmount()
  }
})

test('a worktree opens in VS Code from its row and from inside it', async ($: any, on) => {
  const { asked } = await open($, on, '[]', argv => (argv[0] === 'open' ? '' : undefined))
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  await until(() => offers(ui, '/repo/wt/solo', 'code'))
  // The main checkout has it too, though it can be neither locked nor deleted.
  expect(await offers(ui, '/repo', 'code')).toBe(true)
  await ui.select({ key: 'actions:/repo/wt/solo', value: 'code' })
  await ui.press({ key: 'tree:/repo/wt/solo' })
  await until(() => ui.find({ key: 'back' }))
  await ui.select({ key: 'actions:/repo/wt/solo', value: 'code' })
  expect(asked.filter(one => one === 'open -a Visual Studio Code /repo/wt/solo').length).toBe(2)
  await ui.unmount()
})

test('the branch name is copied from a row and from inside the worktree', async ($: any, on) => {
  const copied: string[] = []
  on('ui.copy', (_: any, e: any) => {
    copied.push(e.text)

    return { value: { isCopied: true } } as never
  })
  await open($, on, '[]')
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  await until(() => offers(ui, '/repo/wt/solo', 'branch'))
  await ui.select({ key: 'actions:/repo/wt/solo', value: 'branch' })
  await ui.press({ key: 'tree:/repo/wt/solo' })
  await until(() => ui.find({ key: 'back' }))
  await ui.select({ key: 'actions:/repo/wt/solo', value: 'branch' })
  expect(copied).toEqual(['fix/solo', 'fix/solo'])
  // It goes back to its own name, ready for the next pick.
  const { value, options } = (await ui.find({ key: 'actions:/repo/wt/solo' })).props
  expect(options.find((one: { value: string }) => one.value === value).label).toBe('Actions')
  await ui.unmount()
})

const INFO = {
  number: 9, state: 'OPEN', isDraft: false, isCrossRepository: false, mergeable: 'MERGEABLE', reviewDecision: null, url: 'https://example.com/9',
  commits: { nodes: [{ commit: { statusCheckRollup: null } }] },
}
/** GitHub's answer to the question about each branch's PR; the branches are asked in the order given. */
const infosOf = (...nodes: object[][]) => JSON.stringify({ data: { repository: Object.fromEntries(nodes.map((list, i) => [`p${i}`, { nodes: list }])) } })
const HUNK = '@@ -1,2 +1,3 @@\n a\n-b\n+c\n+d'

test('a branch shows its open PR, or its newest, with checks and review', () => {
  const rollup = (state: string, count: number) => ({ nodes: [{ commit: { statusCheckRollup: { state, contexts: { checkRunCountsByState: [{ state, count }, { state: 'SUCCESS', count: 4 }], statusContextCountsByState: [] } } } }] })
  const failed = pullInfo([{ ...INFO, state: 'MERGED', number: 10 }, { ...INFO, commits: rollup('FAILURE', 2), reviewDecision: 'CHANGES_REQUESTED', mergeable: 'CONFLICTING' }] as any)
  expect([failed?.number, failed?.checks, failed?.failed, failed?.review, failed?.isConflicting]).toEqual([9, 'failed', 2, 'changes', true])
  expect(pullInfo([{ ...INFO, state: 'MERGED' }] as any)?.state).toBe('MERGED')
  expect(pullInfo([{ ...INFO, isCrossRepository: true }] as any)).toBeUndefined()
  expect(pullInfo([{ ...INFO, commits: rollup('PENDING', 1) }] as any)?.checks).toBe('running')
  expect(pullQuery(['a"b'])).toContain('headRefName:"a\\"b"')
})

test('a hunk is drawn side by side, and commented on by its lines', () => {
  const beside = rowsOf(linesOf(HUNK), true).map(row => [row.old?.text, row.new?.text])
  expect(beside.length).toBeLessThan(linesOf(HUNK).length)
  expect(rowsOf(linesOf(HUNK), false).length).toBe(linesOf(HUNK).length)
  const lines = linesOf(HUNK)
  expect(commentOn(lines, 3, 2)).toEqual({ from: 2, to: 3, isOld: false, code: '+c\n+d' })
  expect(commentOn(lines, 1, 1)).toEqual({ from: 2, to: 2, isOld: true, code: '-b' })
  const text = writeUp([{ id: 1, tree: '/t', branch: 'b', path: 'a.md', from: 2, to: 3, isOld: false, code: '+```', text: 'Why? ' }])
  expect(text).toContain('1. a.md:2-3\n````diff\n+```\n````\nWhy?')
})

test('worktrees meet in the files both change; finished ones do not count', () => {
  const one = (path: string, names: string[], isDone = false, branch = path) => ({ path, branch, base: 'master', names, isDone })
  const trees = [one('a', ['x', 'y']), one('b', ['y']), one('c', ['x'], true), one('d', ['z']), one('e', ['x'], false, 'master')]
  expect(sharedFiles(trees, trees[0]!).map(each => [each.tree.path, each.files])).toEqual([['b', ['y']]])
  expect(sharedFiles(trees, trees[2]!)).toEqual([])
  expect(slugOf(' feat/My Change!! ')).toBe('feat-my-change')
})

test('a row says what its PR needs, and merged ones are cleaned up after a question', async ($, on) => {
  const failing = { ...INFO, commits: { nodes: [{ commit: { statusCheckRollup: { state: 'FAILURE', contexts: { checkRunCountsByState: [{ state: 'FAILURE', count: 2 }], statusContextCountsByState: [] } } } }] } }
  const { asked } = await open($, on, JSON.stringify([PULL]), argv =>
    argv[1] === 'api' ? infosOf([failing], [{ ...INFO, state: 'MERGED', number: 12 }]) : undefined)
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  await until(() => ui.find({ type: 'Text', text: /2 checks failed/ }))
  await until(() => ui.find({ type: 'Text', text: /PR #12 merged/ }))
  expect(await offers(ui, '/repo/wt/solo', 'pull')).toBe(true)
  await ui.press({ key: 'clean-up' })
  await until(() => ui.find({ key: 'bulk-confirm' }))
  expect(await ui.find({ type: 'Text', text: /fix\/solo.*PR merged/ })).toBeDefined()
  expect(asked.some(line => line.includes('worktree remove'))).toBe(false)
  await ui.press({ key: 'bulk-confirm' })
  await until(async () => asked.some(line => line.includes('worktree remove') && line.includes('/repo/wt/solo')))
  expect(asked.some(line => line.includes('worktree remove') && line.includes('/repo/wt/child'))).toBe(false)
  await ui.unmount()
})

/** Opens the worktree solo at one of its tabs. */
async function openSolo(ui: any, scope: string) {
  await until(() => ui.find({ key: 'tree:/repo/wt/solo' }))
  await ui.press({ key: 'tree:/repo/wt/solo' })
  await ui.press({ key: `scope:${scope}` })
}

test('comments on lines of a diff go to the message box together', async ($, on) => {
  const filled: string[] = []
  on('prompt.fill', (_: any, e: any) => {
    filled.push(e.text)

    return { isFilled: true, text: e.text, cursor: 0 } as any
  })
  on('ui.toast', () => ({ value: undefined }) as any)
  await open($, on, '[]')
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  await openSolo(ui, 'all')
  await until(() => ui.find({ key: 'file:app/Foo.php' }))
  await ui.press({ key: 'file:app/Foo.php' })
  await until(() => ui.find({ key: 'comment-on:0' }))
  await ui.press({ key: 'comment-on:0' })
  await until(() => ui.find({ key: 'line:2' }))
  await ui.press({ key: 'line:2' })
  await ui.press({ key: 'line:3' })
  await ui.input({ key: 'comment', text: 'Use one line' })
  await until(() => ui.find({ key: 'comments-send' }))
  expect(await ui.find({ type: 'Text', text: /app\/Foo\.php:2-3/ })).toBeDefined()
  await ui.press({ key: 'comments-send' })
  await until(async () => filled.length > 0)
  expect(filled[0]).toContain('+c\n+d\n```\nUse one line')
  await until(async () => (await ui.find({ key: 'comments-send' })) === undefined)
  await ui.unmount()
})

test('only ticked files are committed, and a push that replaces is asked about', async ($, on) => {
  on('ui.toast', () => ({ value: undefined }) as any)
  const { asked } = await open($, on, '[]', argv => {
    const line = argv.join(' ')
    if (/ (commit|add|push) /.test(line)) return ''
    if (line.includes('log -1 --format=%h')) return 'abc1234\n'
    if (line.includes('ls-remote')) return 'feed\trefs/heads/fix/solo\n'
    if (line.includes('rev-list --count') && !line.includes('refs/')) return '1\n'
    if (line === 'git rev-parse HEAD') return 'head1\n'

    return undefined
  })
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  await openSolo(ui, 'uncommitted')
  await until(() => ui.find({ key: 'tick:new.php' }))
  await ui.input({ key: 'commit-text', text: '' })
  expect(asked.some(line => line.includes('commit --quiet'))).toBe(false)
  await ui.press({ key: 'tick:new.php' })
  await ui.input({ key: 'commit-text', text: 'Fix it', kind: 'change' })
  await ui.press({ key: 'commit-push' })
  await until(() => ui.find({ key: 'job-confirm' }))
  const commit = asked.find(line => line.includes('commit --quiet'))!
  expect(commit.endsWith('--only -m Fix it -- app/Foo.php')).toBe(true)
  expect(asked.some(line => line.startsWith('git push'))).toBe(false)
  await ui.press({ key: 'job-confirm' })
  await until(async () => asked.some(line => line.startsWith('git push') && line.includes('--force-with-lease=refs/heads/fix/solo:feed')))
  await ui.unmount()
})

test('discarding and rebasing wait for a yes', async ($, on) => {
  const { asked } = await open($, on, '[]', argv => {
    const line = argv.join(' ')
    if (line.includes('rev-list --count')) return '3\n'
    if (line.includes('status --porcelain --untracked-files=no')) return ''
    if (line === 'git rev-parse HEAD') return 'head1\n'
    if (argv[0] === 'sh' && line.includes('write-tree')) return 'tree1 head1\n'
    if (/cat-file|restore|rebase/.test(line)) return ''

    return undefined
  })
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  await until(async () => offers(ui, '/repo/wt/solo', 'rebase'))
  await ui.select({ key: 'actions:/repo/wt/solo', value: 'rebase' })
  await until(() => ui.find({ key: 'job-confirm' }))
  expect(asked.some(line => line.includes(' rebase '))).toBe(false)
  await ui.press({ key: 'job-cancel' })
  await openSolo(ui, 'uncommitted')
  await until(() => ui.find({ key: 'file:app/Foo.php' }))
  await ui.press({ key: 'file:app/Foo.php' })
  await until(() => ui.find({ key: 'discard' }))
  await ui.press({ key: 'discard' })
  await until(() => ui.find({ key: 'job-confirm' }))
  expect(asked.some(line => line.includes(' restore '))).toBe(false)
  await ui.press({ key: 'job-confirm' })
  await until(() => ui.find({ key: 'job-back' }))
  expect(asked.some(line => line.endsWith('restore --source=HEAD --staged --worktree -- app/Foo.php'))).toBe(true)
  await ui.unmount()
})

test('a new worktree is made from the form', async ($, on) => {
  const { asked, stored } = await open($, on, '[]', argv => {
    const line = argv.join(' ')
    if (/worktree add|check-ref-format/.test(line)) return ''
    if (line.includes('ls composer.lock')) return 'composer.lock\n'
    if (line.includes('-lc')) return 'ok'
    if (line.includes('git check-ignore -q "$f"')) return '.env\n'

    return undefined
  })
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  await until(() => ui.find({ key: 'new' }))
  await ui.press({ key: 'new' })
  await until(() => ui.find({ key: 'new-branch' }))
  expect((await ui.find({ key: 'new-setup' }))?.props.value).toBe('composer install')
  await ui.press({ key: 'new-create' })
  await until(() => ui.find({ type: 'Text', text: /Type a branch name first/ }))
  await ui.input({ key: 'new-branch', text: 'fix/solo-2', kind: 'change' })
  await ui.press({ key: 'new-create' })
  await until(() => ui.find({ type: 'Text', text: /already there/ }))
  // The app draws a button beside a field that names one, and the form has its own.
  expect((await ui.find({ key: 'new-branch' }))?.props.submitLabel).toBeUndefined()
  await ui.press({ key: 'new-kind:existing' })
  await ui.press({ key: 'new-create' })
  await until(() => ui.find({ type: 'Text', text: /^Made fix\/solo-2 in \/repo-worktrees\/fix-solo-2\. Copied \.env\. Ran composer install\./ }))
  expect(asked.some(line => line.includes('worktree add --quiet -- /repo-worktrees/fix-solo-2 fix/solo-2'))).toBe(true)
  expect(stored['setup:/repo']).toBe('composer install')
  await ui.unmount()
})

test('/studio with a name opens that file, and it is listed as recent', async ($, on) => {
  on('fs.stat', () => ({ value: { size: 2, isLink: false, mtimeMs: 1, version: 1 } }) as any)
  on('fs.read', () => ({ value: 'hi' }) as any)
  on('ui.scroll', () => ({ value: undefined }) as any)
  const { stored } = await start($, on, '[]', argv => (argv[1] === 'ls-files' ? (argv.includes('-d') ? '' : 'app/Foo.php\0app/FooBar.php\0') : undefined))
  const ran = (await $.command.run({ command: 'worktrees', args: 'foo' } as any)) as any
  expect(ran.text).toBe('Opened app/Foo.php.')
  expect(stored.recent).toEqual([{ tree: '/repo', path: 'app/Foo.php' }])
  expect(((await $.command.run({ command: 'worktrees', args: 'zzz' } as any)) as any).text).toContain('No file in master')
})

test('what one message changed is undone after a yes, and can be put back', async ($, on) => {
  const { asked, stored } = await start($, on, '[]', argv => {
    if (argv[0] !== 'sh') return undefined

    return argv.join(' ').includes('write-tree') ? 'tree9 head1\n' : argv.join(' ').includes('git apply') ? '' : undefined
  })
  const state = (tree: string) => ({ tree, head: 'head1' })
  stored['messages:/repo/wt/solo:here'] = [
    { id: 'm1', text: 'Add it', at: 999_000, session: 'here', branch: 'fix/solo', from: state('before'), to: state('after') },
  ]
  await $.command.run({ command: 'worktrees', args: '' } as any)
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  await openSolo(ui, 'message')
  await until(() => ui.find({ key: 'undo' }))
  await ui.press({ key: 'undo' })
  await until(() => ui.find({ key: 'job-confirm' }))
  const applied = () => asked.filter(line => line.startsWith('sh') && line.includes('git apply') && !line.includes(' --check app/'))
  expect(applied()).toEqual([])
  await ui.press({ key: 'job-confirm' })
  await until(() => ui.find({ key: 'job-back' }))
  expect(applied()[0]).toContain('sh after before  app/Foo.php')
  await ui.press({ key: 'job-back' })
  await until(() => ui.find({ type: 'Text', text: /Put back as it was/ }))
  await ui.unmount()
})

test('a PR branch is updated from its base, freshly read, after a yes', async ($, on) => {
  const { asked } = await open($, on, JSON.stringify([PULL]), argv => {
    const line = argv.join(' ')
    if (line.includes('status --porcelain --untracked-files=no') || /git (merge|merge-tree|push|reset) /.test(line)) return ''
    if (line.includes('rev-parse refs/remotes/origin/feat/parent')) return 'base1\n'
    if (/rev-parse (HEAD|refs\/remotes\/origin\/feat\/child)$/.test(line)) return 'head1\n'
    if (line.includes('rev-list --count')) return line.includes('..base1') ? '4\n' : '0\n'

    return undefined
  })
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  await until(async () => offers(ui, '/repo/wt/child', 'update'))
  expect(await offers(ui, '/repo/wt/solo', 'update')).toBe(false)
  const before = asked.length
  await ui.select({ key: 'actions:/repo/wt/child', value: 'update' })
  await until(() => ui.find({ key: 'job-confirm' }))
  expect(asked.slice(before).some(line => line.startsWith('git fetch') && line.includes('refs/heads/feat/parent'))).toBe(true)
  expect(asked.some(line => /^git (merge|push) /.test(line))).toBe(false)
  await ui.press({ key: 'job-confirm' })
  await until(() => ui.find({ type: 'Text', text: /^Updated feat\/child with feat\/parent and pushed it/ }))
  expect(asked.some(line => line.startsWith('git merge') && line.endsWith("into feat/child base1"))).toBe(true)
  expect(asked.find(line => line.startsWith('git push'))).not.toContain('force')
  await ui.unmount()
})

test('worktrees changing the same files are listed, checked, folded and opened', async ($, on) => {
  await open($, on, '[]', (argv, cwd) => {
    const line = argv.join(' ')
    if (line.includes('merge-tree')) return 'tree\0app/Foo.php\0'
    if (line.includes('--name-only')) return cwd === '/repo' ? '' : 'app/Foo.php\0app/Bar.php\0'

    return undefined
  })
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  await openSolo(ui, 'all')
  await until(() => ui.find({ key: 'meets' }))
  expect(await ui.find({ key: 'meets:/repo/wt/child' })).toBeUndefined()
  await ui.press({ key: 'meets' })
  await until(() => ui.find({ key: 'meets:/repo/wt/child' }))
  expect(await ui.find({ type: 'Text', text: /^3 files · Foo\.php, Bar\.php, new\.php$/ })).toBeDefined()
  await ui.press({ key: 'clashes' })
  await until(() => ui.find({ type: 'Text', text: /conflict|No conflicts/i }))
  await ui.press({ key: 'meets' })
  await until(async () => (await ui.find({ key: 'meets:/repo/wt/child' })) === undefined)
  await ui.press({ key: 'meets' })
  await until(() => ui.find({ key: 'meets:/repo/wt/child' }))
  await ui.press({ key: 'meets:/repo/wt/child' })
  await until(async () => (await ui.find({ key: 'tree' }))?.props.value === '/repo/wt/child')
  await ui.unmount()
})

test('a conflict raises a red flag on the folded list without being asked for', async ($, on) => {
  // git answers 1 when the merge would conflict.
  await open($, on, '[]', argv => (argv.includes('merge-tree') ? { exitCode: 1, stdout: 'tree\0app/Foo.php\0' } : undefined))
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  await openSolo(ui, 'all')
  await until(() => ui.find({ type: 'Text', text: /^  ⚑ 1 conflict$/ }))
  expect((await ui.find({ type: 'Text', text: /^  ⚑ 1 conflict$/ }))?.props.color).toBe('error')
  expect(await ui.find({ key: 'meets:/repo/wt/child' })).toBeUndefined()
  await ui.press({ key: 'meets' })
  await until(() => ui.find({ key: 'meets:/repo/wt/child' }))
  expect(await ui.find({ type: 'Text', text: /^● Conflict$/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /^1 file · Foo\.php$/ })).toBeDefined()
  await ui.unmount()
})

test('the arrow keys and the bar\'s own arrows go from file to file, stopping at the ends', async ($: any, on) => {
  const list = Array.from({ length: 450 }, (_, i) => `3\t1\tapp/f${String(i).padStart(3, '0')}.php\0`).join('')
  const { asked, clock } = await open($, on, JSON.stringify([PULL]), argv => (argv.includes('--numstat') ? list : undefined))
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  await until(() => ui.find({ key: 'tree:/repo/wt/child' }))
  await ui.press({ key: 'tree:/repo/wt/child' })
  await until(() => ui.find({ key: 'browser' }))
  const shows = async (name: string) => {
    await until(async () => JSON.stringify(await ui.drawn({ in: 'browser' })).includes(`${name}.php`))
    await clock.advance(100)
    await until(async () => (await codeOn(ui))[0]?.path === `app/${name}.php`)
  }
  await ui.key({ in: 'browser', key: 'right' })
  await shows('f000')
  expect(JSON.stringify(await ui.drawn({ in: 'browser' }))).toMatch(/1 \/ 45\d/)
  // A bar too narrow for the name keeps the place; one with the room shows both.
  await ui.resize({ in: 'browser', columns: 20, rows: 1 })
  await until(async () => !JSON.stringify(await ui.drawn({ in: 'browser' })).includes('f000.php'))
  expect(JSON.stringify(await ui.drawn({ in: 'browser' }))).toMatch(/1 \/ 45\d/)
  await ui.resize({ in: 'browser', columns: 60, rows: 1 })
  await until(async () => JSON.stringify(await ui.drawn({ in: 'browser' })).includes('f000.php'))
  // The bar's own arrows, at its ends; between them a click only takes the keys.
  await ui.pointer({ in: 'browser', type: 'down', x: 58, y: 0, button: 'left' })
  await shows('f001')
  await ui.pointer({ in: 'browser', type: 'down', x: 30, y: 0, button: 'left' })
  await ui.pointer({ in: 'browser', type: 'down', x: 1, y: 0, button: 'left' })
  await shows('f000')
  await ui.key({ in: 'browser', key: 'left' })
  await ui.key({ in: 'browser', key: 'right' })
  await shows('f001')
  for (let i = 0; i < 5; i++) await ui.key({ in: 'browser', key: 'right' })
  await shows('f006')
  // A held key reads only the file it stops at; f002 and f003 were read ahead.
  expect(asked.some((line: string) => line.includes('-- app/f004.php'))).toBe(false)
  await ui.key({ in: 'browser', key: 'left' })
  await shows('f005')
  // Past a page of the list, and back to the page that holds the file.
  await ui.press({ key: 'file-list' })
  await until(() => ui.find({ key: 'file:app/f190.php' }))
  await ui.press({ key: 'file:app/f190.php' })
  await shows('f190')
  for (let i = 0; i < 35; i++) await ui.key({ in: 'browser', key: 'right' })
  await shows('f225')
  await ui.press({ key: 'file-list' })
  await until(() => ui.find({ key: 'file:app/f226.php' }))
  await ui.unmount()
})

test('the bar walks the files in every tab, one file alone included', async ($: any, on) => {
  const log = ['c2\x1fc1\x1f940\x1fSecond', 'c1\x1fc0\x1f400\x1fFirst'].join('\n')
  const { clock } = await open($, on, '[]', argv => {
    if (argv.includes('log')) return `${log}\n`
    if (!argv.includes('--numstat')) return argv.includes('ls-files') || argv.includes('status') ? '' : undefined
    const line = argv.join(' ')

    return line.endsWith('c1 c2') ? '1\t0\ta.php\0' + '1\t0\tb.php\0' : line.endsWith('c0 c1') ? '1\t0\tonly.php\0' : line.endsWith('HEAD') ? '1\t0\tx.php\0' + '1\t0\ty.php\0' : undefined
  })
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  const says = async (text: string) => {
    const drawn = async () => JSON.stringify(await ui.drawn({ in: 'browser' }))
    await until(async () => (await drawn()).includes(text)).catch(async () => {
      throw new Error(`the bar does not say ${text}: ${(await drawn()).match(/"children":\["[^"]*"\]/g)}`)
    })
  }
  const next = async (name: string) => {
    await ui.key({ in: 'browser', key: 'right' })
    await says(name)
    await clock.advance(100)
    await until(async () => (await codeOn(ui))[0]?.path === name)
  }
  await openSolo(ui, 'uncommitted')
  await until(() => ui.find({ key: 'file:y.php' }))
  await next('x.php')
  await next('y.php')
  await ui.press({ key: 'scope:commit' })
  await until(() => ui.find({ key: 'file:y.php' }))
  await next('x.php')
  await ui.press({ key: 'step-back' })
  await until(() => ui.find({ key: 'file:b.php' }))
  await next('a.php')
  await next('b.php')
  await ui.press({ key: 'step-back' })
  await until(() => ui.find({ key: 'file:only.php' }))
  await next('only.php')
  await ui.press({ key: 'file-list' })
  await says('arrow keys')
  await ui.unmount()
})

test('the bar says why there is nothing to browse', async ($: any, on) => {
  await open($, on, '[]', argv =>
    argv.includes('log') ? 'c2\x1fc1\x1f940\x1fSecond\n' : argv.includes('--numstat') || argv.includes('ls-files') || argv.includes('status') ? '' : undefined)
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  await openSolo(ui, 'commit')
  await until(async () => JSON.stringify(await ui.drawn({ in: 'browser' })).includes('Pick a commit to browse its files'))
  await ui.press({ key: 'scope:uncommitted' })
  await until(async () => JSON.stringify(await ui.drawn({ in: 'browser' })).includes('No files to browse'))
  await ui.key({ in: 'browser', key: 'right' })
  expect(await ui.find({ key: 'file-list' })).toBeUndefined()
  await ui.unmount()
})

test('up and down go from mark to mark, never past those drawn', () => {
  expect(marksAround(0).slice(0, 3)).toEqual([0, 3, 6])
  expect([markFor(0, 3), markFor(3, 3), markFor(6, -3), markFor(0, -3)]).toEqual([3, 6, 3, 0])
  // The end of a pane is seldom on a mark; the next one still lies the right way.
  for (const offset of [100, 101, 102]) {
    expect(markFor(offset, 3)).toBeGreaterThan(offset)
    expect(markFor(offset, -3)).toBeLessThan(offset)
  }
  for (const rows of [3, -3, 45, -45, 900, -900]) expect(marksAround(100)).toContain(markFor(100, rows))
  expect(markFor(4, -900)).toBe(0)
})

test('the marks are drawn once Up or Down is used, around where the pane stands', async ($: any, on) => {
  const { clock } = await open($, on, JSON.stringify([PULL]))
  const at = (offset: number) => ({ ...PANE.props, scroll: { offset, bodyRows: 10 } })
  const ui = await $.ui.mount({ ...PANE, props: at(0), surface: 'desktop' })
  await openSolo(ui, 'all')
  await until(() => ui.find({ key: 'browser' }))
  await ui.key({ in: 'browser', key: 'right' })
  await clock.advance(100)
  await until(async () => (await codeOn(ui))[0])
  expect(await ui.find({ key: 'mark:3' })).toBeUndefined()
  await ui.key({ in: 'browser', key: 'down' })
  await until(() => ui.find({ key: 'mark:3' }))
  // Scrolling leaves the file open and the bar in place.
  expect((await codeOn(ui))[0]).toBeDefined()
  expect(JSON.stringify(await ui.drawn({ in: 'browser' }))).toContain('1 / ')
  await ui.unmount()
  const lower = await $.ui.mount({ ...PANE, props: at(300), surface: 'desktop' })
  await until(() => lower.find({ key: 'mark:303' }))
  expect(await lower.find({ key: 'mark:3' })).toBeUndefined()
  await lower.unmount()
})

test('an open file is shown in full and back, and the next one starts with its changes', async ($: any, on) => {
  await open($, on, '[]', argv => (argv.includes('--literal-pathspecs') ? (argv.includes('-U3') ? USUAL : WHOLE) : undefined))
  for (const surface of ['desktop', 'terminal'] as const) {
    const ui = await $.ui.mount({ ...PANE, surface })
    if (surface === 'desktop') await openSolo(ui, 'all')
    const shown = async () => (await codeOn(ui)).map(one => one.source).join('\n')
    await until(() => ui.find({ key: 'file:app/Foo.php' }))
    await ui.press({ key: 'file:app/Foo.php' })
    await until(() => ui.find({ key: 'whole' }))
    expect(await shown()).not.toContain('line 20')
    await ui.press({ key: 'whole' })
    await until(() => ui.find({ key: 'whole-end' }))
    for (const line of ['line 1\n', 'line 20', 'line 60', 'line 100']) expect(await shown()).toContain(line)
    expect(await ui.find({ type: 'Text', text: /hidden line/ })).toBeUndefined()
    await ui.press({ key: 'whole-end' })
    await until(() => ui.find({ type: 'Text', text: /^36 hidden lines$/ }))
    // Closing the file forgets the choice.
    await ui.press({ key: 'whole' })
    await until(() => ui.find({ key: 'whole-end' }))
    await ui.press({ key: 'file:app/Foo.php' })
    await ui.press({ key: 'file:app/Foo.php' })
    await until(() => ui.find({ type: 'Text', text: /^36 hidden lines$/ }))
    await ui.press({ key: 'file:app/Foo.php' })
    await ui.unmount()
  }
})

test('a long file in full opens at the part with the change, and a new file offers nothing more', async ($: any, on) => {
  const long = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, i) => ` row ${from + i} ${'x'.repeat(90)}`).join('\n')
  const usual = `--- a\n+++ b\n@@ -1497,6 +1497,7 @@\n${long(1497, 1499)}\n+added\n${long(1500, 1502)}\n`
  const whole = `--- a\n+++ b\n@@ -1,2000 +1,2001 @@\n${long(1, 1499)}\n+added\n${long(1500, 2000)}\n`
  await open($, on, '[]', argv => (argv.includes('--literal-pathspecs') ? (argv.includes('-U3') ? usual : whole) : undefined))
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  await openSolo(ui, 'all')
  await until(() => ui.find({ key: 'file:app/Foo.php' }))
  await ui.press({ key: 'file:app/Foo.php' })
  await until(() => ui.find({ key: 'whole' }))
  await ui.press({ key: 'whole' })
  await until(() => ui.find({ type: 'Text', text: /^Part 3 of 4$/ }))
  expect((await codeOn(ui)).map(one => one.source).join('\n')).toContain('+added')
  await ui.press({ key: 'whole' })
  await until(() => ui.find({ type: 'Text', text: /hidden lines$/ }))
  expect((await codeOn(ui)).map(one => one.source).join('\n')).toContain('+added')
  await ui.press({ key: 'file:app/Foo.php' })
  await ui.press({ key: 'file:new.php' })
  await until(async () => (await codeOn(ui))[0])
  expect(await ui.find({ key: 'whole' })).toBeUndefined()
  await ui.unmount()
})

test('old lines stand beside what replaced them, and a line with no partner stands alone', () => {
  const hunk = '@@ -1,5 +1,5 @@ run()\n a\n-b\n-c\n+B\n d\n+E\n f'
  expect(rowsOf(linesOf(hunk), true).map(row => [row.old?.text, row.new?.text])).toEqual([['a', 'a'], ['b', 'B'], ['c', undefined], ['d', 'd'], [undefined, 'E'], ['f', 'f']])
  expect(partsOf(hunk, 'a.php', true)).toEqual([hunk.replace('-1,5 +1,5', '-1 +1')])
})

test('a long hunk is cut into parts that join up to the same lines', () => {
  const body = Array.from({ length: 900 }, (_, i) => (i % 9 === 4 ? `-$old = run('${i}');\n+$new = run('${i}', true);` : `     $total[${i}] = $this->sum(self::RATE, '${i}');`)).join('\n')
  const hunk = `@@ -10,900 +10,900 @@ class A\n${body}`
  for (const isSplit of [false, true]) {
    const parts = partsOf(hunk, 'a.php', isSplit)
    expect(parts.length).toBeGreaterThan(2)
    expect(parts.flatMap(linesOf)).toEqual(linesOf(hunk))
    expect(parts.filter(one => one.includes('class A')).length).toBe(1)
  }
})

test('code fills the pane at every width, side by side where there is room, also when it is long', async ($: any, on) => {
  const body = Array.from({ length: 700 }, (_, i) => (i % 6 === 4 ? `-        $old = $this->run('${i}', self::RATE, $total);\n+        $new = $this->run('${i}', self::RATE, $total, true);` : `         $total[${i}] = $this->sum(self::RATE, '${i}', $other->rate) + 12;`)).join('\n')
  const long = `--- a\n+++ b\n@@ -10,700 +10,700 @@ class A\n${body}\n`
  const { stored } = await open($, on, '[]', argv => (argv.includes('--literal-pathspecs') ? long : undefined))
  stored['is-split'] = true
  for (const bodyColumns of [160, 90, 40]) {
    const ui = await $.ui.mount({ ...PANE, props: { ...PANE.props, bodyColumns }, surface: 'desktop' })
    if (bodyColumns === 160) await openSolo(ui, 'all')
    await until(() => ui.find({ key: 'file:app/Foo.php' }))
    if (bodyColumns === 160) await ui.press({ key: 'file:app/Foo.php' })
    await until(async () => (await codeOn(ui))[0])
    if (bodyColumns === 160 && !(await codeOn(ui))[0]!.isSplit) await ui.press({ key: 'split' })
    await until(async () => (await codeOn(ui))[0]?.isSplit === bodyColumns >= 80)
    const parts = (await ui.findAll({ type: 'Client' })).filter((one: any) => String(one.key).startsWith('code:'))
    expect(parts.length).toBeGreaterThan(2)
    for (const one of parts) {
      expect(one.props.width).toBe('100%')
      const drawn = JSON.stringify(await ui.drawn({ in: one.key }))
      expect(drawn.length).toBeGreaterThan(1000)
      expect(drawn.length).toBeLessThan(100_000)
      expect(drawn).toContain('$total')
      expect(drawn).toContain('#ce9178')
    }
    await ui.unmount()
  }
})

test('brackets and quotes close by themselves, and only where they should', () => {
  const type = (text: string, at: number, letters: string) => {
    const b = newBuffer(text)
    move(b, { line: 0, column: at }, false)
    for (const letter of letters) typeLetter(b, letter)

    return `${textOf(b).slice(0, b.caret.column)}|${textOf(b).slice(b.caret.column)}`
  }
  expect(type('', 0, 'run("a", [1])')).toBe('run("a", [1])|')
  expect(type('', 0, 'f(')).toBe('f(|)')
  expect(type('', 0, "don't")).toBe("don't|")
  expect(type('name', 0, '(')).toBe('(|name')
  // A closing mark that was there before is not swallowed.
  expect(type('f()', 2, ')')).toBe('f()|)')

  const b = newBuffer('a b')
  move(b, { line: 0, column: 2 }, false)
  move(b, { line: 0, column: 3 }, true)
  typeLetter(b, '"')
  expect(textOf(b)).toBe('a "b"')
  const c = newBuffer('')
  typeLetter(c, '{')
  expect(erasePair(c)).toBe(true)
  expect(textOf(c)).toBe('')
  expect(erasePair(c)).toBe(false)
  typeLetter(c, '{')
  breakLine(c)
  expect(textOf(c)).toBe('{\n    \n}')
})

test('lines are doubled, moved and deleted, and matches replaced, each undone at once', () => {
  const b = newBuffer('a\nb\nc')
  move(b, { line: 1, column: 1 }, false)
  duplicateLines(b)
  expect([textOf(b), b.caret.line]).toEqual(['a\nb\nb\nc', 2])
  moveLines(b, 1)
  expect([textOf(b), b.caret.line]).toEqual(['a\nb\nc\nb', 3])
  moveLines(b, 1)
  expect(textOf(b)).toBe('a\nb\nc\nb')
  deleteLines(b)
  expect(textOf(b)).toBe('a\nb\nc')
  for (let i = 0; i < 3; i++) undo(b, 'past')
  expect(textOf(b)).toBe('a\nb\nc')
  const one = newBuffer('x')
  deleteLines(one)
  expect(textOf(one)).toBe('')

  const t = newBuffer('Rate rate\n$rate(1)')
  swapNext(t, 'rate', '$&')
  expect(textOf(t)).toBe('Rate rate\n$rate(1)')
  swapNext(t, 'rate', '$&')
  expect(textOf(t)).toBe('$& rate\n$rate(1)')
  expect(nameAt(t)).toBe('rate')
  swapAll(t, 'rate', 'x')
  expect(textOf(t)).toBe('$& x\n$x(1)')
  undo(t, 'past')
  expect(textOf(t)).toBe('$& rate\n$rate(1)')
})

test('replacing in files keeps line endings and reads $1 only in a pattern', () => {
  const search = { tree: '/t', query: 'a.b', isCased: true, isWhole: false, isPattern: false }
  expect(replaceText('a.b axb\r\nA.B\n', search, '$&')).toEqual({ text: '$& axb\r\nA.B\n', count: 1 })
  expect(replaceText('a.b axb\r\n', { ...search, query: 'a(.)b$', isPattern: true }, '[$1]')).toEqual({ text: 'a.b [x]\r\n', count: 1 })
  expect(replaceText('user users', { ...search, query: 'user', isWhole: true }, 'x').text).toBe('x users')
  expect(() => replaceText('a', { ...search, query: 'x*', isPattern: true }, 'y')).toThrow('fits nothing')
  for (const bad of ['../x', '/etc/x', 'a//b', '.git/config', ' ', 'a/.GIT/x', '~/x']) expect(() => cleanPath(bad)).toThrow()
  expect(cleanPath(' ./app/New File.php ')).toBe('app/New File.php')
})

test('a definition is told from a use, and the likeliest place comes first', () => {
  const fits = (name: string, line: string) => new RegExp(definitionPattern(name)).test(line)
  for (const line of [
    'final class User extends Model', '    public static function User(array $a): self', '    protected ?string $User = null;', '    case User = 1;',
    '  async User(item: Item): Promise<void> {', 'export const User = () => 1', 'func (s *Shop) User() error {', '    private const int User = 3;',
  ]) expect(fits('User', line)).toBe(true)
  for (const line of ['return new User();', 'User::make([]);', '$this->User(1);', 'class Users', 'use App\\Models\\User;', 'if (User(1)) {', 'return User(1) {']) expect(fits('User', line)).toBe(false)
  const at = (path: string, text: string) => ({ path, lines: [{ line: 3, text, from: 0, to: text.length, column: 4 }] })
  const places = definitionsIn([at('tests/A.php', 'class User'), at('app/B.php', 'class User'), at('app/User.php', 'class User')], 'User', 'app/B.php')
  expect(places.map(one => one.path)).toEqual(['app/User.php', 'app/B.php', 'tests/A.php'])
  expect(places[0]!.column).toBe(10)
})

test('files are made, renamed and trashed from the explorer', async ($: any, on) => {
  const files = disk(on)
  on('ui.scroll', () => ({}))
  let answer: string | { exitCode: number; stdout: string } = ''
  const ran: string[][] = []
  const script = (argv: readonly string[]) => (argv[0] !== 'sh' ? '' : argv[2]!.includes('set -C') ? 'new' : argv[2]!.includes('\nmv ') ? 'move' : argv[2]!.includes('/usr/bin/trash') ? 'trash' : '')
  await open($, on, '[]', argv => {
    if (script(argv) === '') return argv[0] === 'sh' && argv[2]!.includes('write-tree') ? 'tree9 head1\n' : list(argv)
    ran.push([script(argv), ...argv.slice(4)])
    if (script(argv) === 'new' && answer === '') files.put(`/repo/wt/solo/${argv[4]}`, '')

    return answer
  })
  const ui = await explore($, 'desktop')
  await ui.press({ key: 'new-file' })
  await until(() => ui.find({ key: 'chore-name' }))
  await ui.input({ key: 'chore-name', text: '../out.php', kind: 'change' })
  await ui.input({ key: 'chore-name', text: '../out.php' })
  await until(() => ui.find({ type: 'Text', text: /leads out of its folder/ }))
  expect(ran).toEqual([])
  answer = { exitCode: 1, stdout: '' }
  await ui.input({ key: 'chore-name', text: 'app/New.php', kind: 'change' })
  await ui.input({ key: 'chore-name', text: 'app/New.php' })
  await until(() => ui.find({ type: 'Text', text: /could not be done/ }))
  answer = ''
  await ui.input({ key: 'chore-name', text: 'app/New.php' })
  await until(async () => !(await ui.find({ key: 'chore-name' })))
  expect(ran.at(-1)).toEqual(['new', 'app/New.php'])

  await until(() => ui.find({ key: 'more:app' }))
  await ui.press({ key: 'more:app' })
  await until(() => ui.find({ key: 'chore-new' }))
  await ui.press({ key: 'chore-rename' })
  await until(() => ui.find({ key: 'chore-name' }))
  await ui.input({ key: 'chore-name', text: 'app/inner', kind: 'change' })
  await ui.input({ key: 'chore-name', text: 'app/inner' })
  await until(() => ui.find({ type: 'Text', text: /cannot go into itself/ }))
  await ui.press({ key: 'chore-cancel' })

  await ui.press({ key: 'more:app' })
  await until(() => ui.find({ key: 'chore-trash' }))
  await ui.press({ key: 'chore-trash' })
  await until(() => ui.find({ key: 'job-confirm' }))
  expect(ran.some(one => one[0] === 'trash')).toBe(false)
  await ui.press({ key: 'job-confirm' })
  await until(() => ui.find({ type: 'Text', text: /^Moved app to the Trash/ }))
  expect(ran.at(-1)).toEqual(['trash', 'app'])
  await ui.unmount()
})

test('a renamed file keeps its tab and what was not saved in it', async ($: any, on) => {
  const files = disk(on)
  on('ui.scroll', () => ({}))
  await open($, on, '[]', argv => {
    if (argv[0] === 'sh' && argv[2]!.includes('\nmv ')) {
      files.put(`/repo/wt/solo/${argv[5]}`, files.text(`/repo/wt/solo/${argv[4]}`))

      return ''
    }

    return list(argv)
  })
  const ui = await explore($, 'desktop')
  await ui.input({ key: 'search', text: 'user' })
  await until(() => ui.find({ key: 'row:app/Models/User.php' }))
  await ui.press({ key: 'row:app/Models/User.php' })
  const file = await $.ui.mount({ ...PANE, requestId: 'worktree-file', surface: 'desktop' })
  await until(() => file.find({ key: 'editor' }))
  await file.key({ in: 'editor', key: 'Z' })
  await until(() => file.find({ key: 'save' }))
  await ui.press({ key: 'more:app/Models/User.php' })
  await until(() => ui.find({ key: 'chore-rename' }))
  await ui.press({ key: 'chore-rename' })
  await until(() => ui.find({ key: 'chore-name' }))
  await ui.input({ key: 'chore-name', text: 'app/Models/Member.php', kind: 'change' })
  await ui.input({ key: 'chore-name', text: 'app/Models/Member.php' })
  const next = '/repo/wt/solo/app/Models/Member.php'
  await until(() => file.find({ key: `tab:${next}` }))
  expect(await file.find({ key: `tab:${USER}` })).toBeUndefined()
  await until(async () => JSON.stringify(await file.drawn({ in: 'editor' })).includes('Z'))
  await file.key({ in: 'editor', key: 's', meta: true })
  await until(async () => files.text(next).startsWith('Z<?php'))
  expect(files.text(USER).startsWith('<?php')).toBe(true)
  await file.unmount()
  await ui.unmount()
})

test('the editor replaces, goes to a line and to a definition, and back', async ($: any, on) => {
  const files = disk(on, { [USER]: '<?php\n$a = Team::make();\n$a = 2;\n', '/repo/wt/solo/app/Models/Team.php': '<?php\n\nclass Team {}\n' })
  on('ui.scroll', () => ({}))
  const said: string[] = []
  on('ui.toast', (_: any, e: any) => {
    said.push(e.text)

    return { value: undefined } as never
  })
  let hits = 'app/Models/Team.php\x003\x001\0class Team {}\n'
  const { clock } = await open($, on, '[]', argv => (argv[0] === 'sh' && argv.includes('grep') ? hits : list(argv)))
  const ui = await explore($, 'desktop')
  await ui.input({ key: 'search', text: 'user' })
  await until(() => ui.find({ key: 'row:app/Models/User.php' }))
  await ui.press({ key: 'row:app/Models/User.php' })
  const file = await $.ui.mount({ ...PANE, requestId: 'worktree-file', surface: 'desktop' })
  await until(() => file.find({ key: 'editor' }))
  await file.input({ key: 'find', text: '$a', kind: 'change' })
  await until(() => file.find({ key: 'replace' }))
  await file.input({ key: 'replace', text: '$team', kind: 'change' })
  await file.press({ key: 'replace-every' })
  await until(() => file.find({ key: 'save' }))
  await file.key({ in: 'editor', key: 's', meta: true })
  await until(async () => files.text(USER) === '<?php\n$team = Team::make();\n$team = 2;\n')
  await file.input({ key: 'find', text: '', kind: 'change' })

  await file.input({ key: 'line', text: '2:9' })
  for (let i = 0; i < 10; i++) await clock.advance(20)
  await file.key({ in: 'editor', key: 'right' })
  await file.key({ in: 'editor', key: 'f12' })
  await until(() => file.find({ key: 'tab:/repo/wt/solo/app/Models/Team.php' }))
  for (let i = 0; i < 10; i++) await clock.advance(20)
  await until(async () => JSON.stringify(await file.drawn({ in: 'editor' })).includes('class'))
  await file.press({ key: 'trail-back' })
  await until(async () => JSON.stringify(await file.drawn({ in: 'editor' })).includes('$team'))

  hits = 'app/A.php\x003\x001\0class Team {}\napp/B.php\x004\x001\0class Team {}\n'
  for (let i = 0; i < 10; i++) await clock.advance(20)
  await file.input({ key: 'line', text: '2:9' })
  for (let i = 0; i < 10; i++) await clock.advance(20)
  await file.key({ in: 'editor', key: 'right' })
  await file.press({ key: 'definition' })
  await until(() => file.find({ key: 'place:app/B.php:4' }))
  await file.unmount()
  await ui.unmount()
})

test('text is replaced in files after a yes, and one edited meanwhile is left alone', async ($: any, on) => {
  const files = disk(on)
  on('ui.scroll', () => ({}))
  const { clock } = await open($, on, '[]', argv => {
    if (argv.includes('grep')) return argv.includes('-l') ? 'app/Models/User.php\0app/Models/Team.php\0' : 'app/Models/User.php\x002\x001\0$user = 1;\n'
    if (argv.includes('ls-tree')) return 'app/Models/User.php\0app/Models/Team.php\0'

    return argv[0] === 'sh' && argv[2]!.includes('write-tree') ? 'tree9 head1\n' : list(argv)
  })
  const ui = await explore($, 'desktop')
  await ui.input({ key: 'search', text: '$user' })
  await until(() => ui.find({ key: 'isCased' }))
  await clock.advance(300)
  await until(() => ui.find({ key: 'replace-all' }))
  await ui.input({ key: 'replace-all', text: '$member' })
  await until(() => ui.find({ key: 'job-confirm' }))
  expect(await ui.find({ type: 'Text', text: /^2 places in 2 files/ })).toBeDefined()
  expect(files.text(USER)).toContain('$user')
  await ui.press({ key: 'job-confirm' })
  await until(() => ui.find({ key: 'job-back' }))
  expect(files.text(USER)).toContain('$member = 1;')
  await ui.unmount()
})

test('a click in the code takes the arrows, and keeps them from file to file', async ($: any, on) => {
  on('ui.scroll', () => ({}))
  disk(on, { '/repo/wt/solo/a.php': Array.from({ length: 95 }, (_, i) => `line ${i + 1}`).join('\n') })
  const names = ['a', 'b', 'c', 'd', 'e']
  const { asked, clock } = await open($, on, '[]', argv => {
    if (argv.includes('--numstat')) return names.map(name => `1\t0\t${name}.php\0`).join('')
    // A file of several hunks, then ones with a single hunk or none.
    if (argv.at(-1) === 'a.php') return `${HUNK}\n@@ -90,1 +90,2 @@\n far\n+below\n`
    if (argv.at(-1) === 'c.php') return ''

    return list(argv)
  })
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  await openSolo(ui, 'all')
  await until(() => ui.find({ key: 'file:a.php' }))
  await ui.press({ key: 'file:a.php' })
  await until(() => ui.find({ key: 'code:1:0' }))
  const bar = async (text: string) => until(async () => JSON.stringify(await ui.drawn({ in: 'browser' })).includes(text))
  const reads = (name: string) => asked.filter((line: string) => line.includes(' diff ') && line.endsWith(` ${name}.php`)).length
  await clock.advance(200)
  await ui.key({ in: 'code:1:0', key: 'right' })
  await bar('b.php')
  await until(async () => (await codeOn(ui))[0]?.path === 'b.php')
  // The block with the keys stays, though this file has no second hunk.
  expect(await ui.find({ key: 'code:1:0' })).toBeDefined()
  await clock.advance(100)
  await until(async () => reads('d') > 0)
  // Read ahead, so it shows without waiting.
  await clock.advance(200)
  await ui.key({ in: 'code:1:0', key: 'right' })
  await ui.key({ in: 'code:1:0', key: 'right' })
  await bar('d.php')
  await until(async () => (await codeOn(ui))[0]?.path === 'd.php')
  await ui.key({ in: 'code:1:0', key: 'left' })
  await bar('c.php')
  expect(await ui.find({ key: 'code:1:0' })).toBeDefined()
  await ui.key({ in: 'code:1:0', key: 'left' })
  await bar('b.php')
  await until(async () => (await codeOn(ui))[0]?.path === 'b.php')

  // Another block of code counts for itself, and other keys are left alone.
  await ui.key({ in: 'code:0:0', key: 'left' })
  await bar('a.php')
  await until(async () => (await codeOn(ui))[0]?.path === 'a.php')
  await ui.key({ in: 'code:0:0', key: 'right', meta: true })
  await ui.key({ in: 'code:0:0', key: 'x' })
  await ui.key({ in: 'code:0:0', key: 'down' })
  await until(() => ui.find({ key: 'mark:3' }))
  await bar('a.php')
  const pressed = ui.press({ key: 'edit:1' })
  const file = await $.ui.mount({ ...PANE, requestId: 'worktree-file', surface: 'desktop' })
  await until(() => file.find({ key: 'editor' }))
  await until(async () => {
    await clock.advance(50)

    return (await file.find({ key: 'editor' })).props.props.jump.line === 90
  })
  await clock.advance(100)
  await pressed
  await file.unmount()
  await ui.unmount()
})
