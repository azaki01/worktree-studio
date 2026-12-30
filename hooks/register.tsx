import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register, Timer } from 'claude-code'

import type { Aim, Browse, Bulk, ChangeKind, Chore, Clashes, Comment, Cost, Creation, Definitions, Draft, Drafts, EditorTab, Explorer, FileChange, Found, FileDiff, Files, Job, LineRange, Look, Message, Overview, Picking, Place, Pull, PullInfo, Reading, Removal, Row, Scope, Snapshot, Step, Steps, View, Worktree, Theme } from '../types'
import {
  GIT_ENV, activePath, checkRemoval, deleteBranch, fetchBranches, findGaps, focus, insideMessage, listCommits, listFiles, measure, message, paginate, parseWorktrees, pool, readDefaultBranch, readDiff,
  readPulls, removeWorktree, setLock, treeNames, worktreesInside,
} from './git'
import type { Run, Span } from './git'
import { changeFiles, commitFiles, conflicts, discard, fitting, planPush, planRebase, planUpdate, push, rebase, resetTo, sharedFiles, updateBranch } from './changes'
import { addWorktree, copyEnv, folderFor, resolveBranch, runSetup, setupFor } from './create'
import { readPullInfo } from './github'
import { type CodeProps, paintOf, partsOf } from './code'
import { commentOn, linesOf, placeOf, writeUp } from './lines'
import { SCROLL_ROWS, markFor, marksAround } from './scroll'
import type { BrowserPost, BrowserProps } from './browser'
import type { EditorPost, EditorProps } from './editor'
import { languageName } from './highlight'
import { countOf } from './buffer'
import { cleanPath, createFile, movePath, recorded, trashPath } from './files'
import { definitionPattern, definitionsIn, familyOf, filesHolding, LEAST_LETTERS, NOT_FOUND, replaceText, type Search, searchKey, searchText } from './search'
import { asDict, isDarkColor, parseLoose, readTheme, themeFileIn, themesFor, usualTheme } from './theme'
import { buildRows, findFiles, foldersOver, FOUND_SHOWN, listPaths, pageText, READ_BYTES, ROWS_SHOWN } from './explorer'
import { age, firstSnapshot, isFromPerson, isWriter, keep, KEPT_MS, keyOf, shortText, snapshot } from './messages'

const PANE = 'worktrees'
const TITLE = 'Worktree Studio'
/** The editor's tab, holding every open file. */
const FILE_PANE = 'worktree-file'
const SEARCH_AFTER_MS = 250
/** Names listed above what the search found in the text. */
const NAMES_SHOWN = 10
const COMMAND = 'worktrees'
const FILES_SHOWN = 200
/** Hidden lines one arrow of a diff shows. */
const LINES_REVEALED = 20
const LIVE_MS = 5_000
const SYNC_MS = 5 * 60_000
/** The pane sits in every session's sidebar, so one where nothing happens looks less often. */
const QUIET_AFTER_MS = 2 * 60_000
const QUIET_MS = 30_000
/** Kept across sessions: whether new sessions open the pane by themselves. */
const IS_WANTED = 'is-wanted'
/** Measuring every worktree at once is seconds of work, so each tick takes a few in turn. */
const TREES_PER_TICK = 4
const REOPEN_MS = 100
/** How far back to look for where the session works. */
const MESSAGES_READ = 200
/** Panes at least this wide have room for the filter beside the count, and for the change bars. */
const WIDE_CELLS = 80
const MESSAGE_CHARS = 70
const LIT = 'userMessageBackgroundHover'
const CLEAR = '#00000000'

const overview = atom(
  { plugin: 'worktree-studio', key: 'overview' } as const,
  {
    trees: [], pulls: [], infos: {}, syncedAt: 0, pullsError: '', infosError: '', fetchError: '', error: '', isLoading: false, isSyncing: false,
  } as Overview,
  { shape: 'overview-7' },
)
const view = atom(
  { plugin: 'worktree-studio', key: 'view' } as const,
  { tree: '', scope: 'all', step: '', file: '', filter: '', listPage: 0, diffPage: 0, isWhole: false, revealed: [] } as View,
  { shape: 'view-4' },
)
const steps = atom({ plugin: 'worktree-studio', key: 'steps' } as const, { key: '', list: [], error: '' } as Steps, { shape: 'steps-2' })
const files = atom(
  { plugin: 'worktree-studio', key: 'files' } as const,
  { key: '', list: [], error: '', isLoading: false } as Files,
  { shape: 'files-2' },
)
const diff = atom(
  { plugin: 'worktree-studio', key: 'diff' } as const,
  { key: '', hunks: [], page: 0, pages: 0, note: '', hidesLines: false, isLoading: false } as FileDiff,
  { shape: 'diff-4' },
)

const NO_BROWSE: Browse = { tree: '', open: [], query: '', isCased: false, isWhole: false, isPattern: false }
const browse = atom({ plugin: 'worktree-studio', key: 'browse' } as const, NO_BROWSE, { shape: 'browse-2' })
const explorer = atom(
  { plugin: 'worktree-studio', key: 'explorer' } as const,
  { tree: '', query: '', rows: [], hidden: 0, total: 0, error: '' } as Explorer,
  { shape: 'explorer-1' },
)
const NO_READING: Reading = {
  tree: '', branch: '', path: '', kind: '', text: '', startLine: 1, lines: 0, page: 0, pages: 0, note: '', isLoading: false,
  isEditable: false, isConflict: false, rev: 0, line: 0,
}
const reading = atom({ plugin: 'worktree-studio', key: 'reading' } as const, NO_READING, { shape: 'reading-2' })
const tabs = atom({ plugin: 'worktree-studio', key: 'tabs' } as const, [] as EditorTab[], { shape: 'tabs-1' })
const drafts = atom({ plugin: 'worktree-studio', key: 'drafts' } as const, {} as Drafts, { shape: 'drafts-1' })
const theme = atom({ plugin: 'worktree-studio', key: 'theme' } as const, readTheme('Dark Modern', []) as Theme, { shape: 'theme-1' })
const lookPicked = atom({ plugin: 'worktree-studio', key: 'look' } as const, 'vscode' as Look, { shape: 'look-1' })
const found = atom({ plugin: 'worktree-studio', key: 'found' } as const, NOT_FOUND as Found, { shape: 'found-1' })
/** The row the editor's caret is on when the pane must scroll to it. */
const caret = atom({ plugin: 'worktree-studio', key: 'caret' } as const, 0 as number, { shape: 'caret-1' })
/** The file asked about before it closes with changes not saved, or ''. */
const closing = atom({ plugin: 'worktree-studio', key: 'closing' } as const, '' as string, { shape: 'closing-1' })
/** Counts the picks from Actions, so the dropdown shows its own name after each. */
const menuTurn = atom({ plugin: 'worktree-studio', key: 'menuTurn' } as const, 0 as number, { shape: 'menuTurn-1' })
const find = atom({ plugin: 'worktree-studio', key: 'find' } as const, '' as string, { shape: 'find-1' })

const NO_REMOVAL: Removal = {
  path: '', step: 'none', uncommitted: 0, branch: '', commits: 0, usedBy: [], error: '', done: '',
}
const removal = atom({ plugin: 'worktree-studio', key: 'removal' } as const, NO_REMOVAL, { shape: 'removal-2' })

const NO_BULK: Bulk = { isOn: false, picked: [], step: 'none', costs: [], progress: 0, done: '', problems: [] }
const bulk = atom({ plugin: 'worktree-studio', key: 'bulk' } as const, NO_BULK, { shape: 'bulk-2' })

const NO_JOB: Job = {
  tree: '', kind: '', step: 'none', title: '', notes: [], warnings: [], confirm: '', error: '', done: '', from: '', to: '', files: [],
  replaced: 0, remote: '', back: null,
}
const job = atom({ plugin: 'worktree-studio', key: 'job' } as const, NO_JOB, { shape: 'job-2' })
const draft = atom({ plugin: 'worktree-studio', key: 'draft' } as const, { tree: '', left: [] } as Draft, { shape: 'draft-1' })
const NO_CREATION: Creation = { isOn: false, isNew: true, base: '', hasEnv: true, doing: '', error: '', done: '' }
const creation = atom({ plugin: 'worktree-studio', key: 'creation' } as const, NO_CREATION, { shape: 'creation-1' })
const comments = atom({ plugin: 'worktree-studio', key: 'comments' } as const, [] as Comment[], { shape: 'comments-1' })
const NO_PICKING: Picking = { key: '', path: '', source: '', first: -1, last: -1, page: 0 }
const picking = atom({ plugin: 'worktree-studio', key: 'picking' } as const, NO_PICKING, { shape: 'picking-1' })
const NO_AIM: Aim = { key: '', path: '' }
const aim = atom({ plugin: 'worktree-studio', key: 'aim' } as const, NO_AIM, { shape: 'aim-1' })
const NO_CLASHES: Clashes = { tree: '', isLoading: false, found: {} }
const clashes = atom({ plugin: 'worktree-studio', key: 'clashes' } as const, NO_CLASHES, { shape: 'clashes-1' })
/** Whether diffs are drawn side by side where there is room. */
const isSplit = atom({ plugin: 'worktree-studio', key: 'isSplit' } as const, false as boolean, { shape: 'isSplit-1' })
/** The files opened last, newest first, of every worktree. */
const recent = atom({ plugin: 'worktree-studio', key: 'recent' } as const, [] as { tree: string; path: string }[], { shape: 'recent-1' })

/** Whether the marks Up and Down scroll by are drawn: not before the keys are used, as Tab stops at them. */
const isMarked = atom({ plugin: 'worktree-studio', key: 'isMarked' } as const, false as boolean, { shape: 'isMarked-1' })

/** Whether the list of worktrees changing the same files is folded. */
const isMeetingFolded = atom({ plugin: 'worktree-studio', key: 'isMeetingFolded' } as const, true as boolean, { shape: 'isMeetingFolded-2' })
const MEETINGS_SHOWN = 5

const NO_CHORE: Chore = { tree: '', path: '', isFolder: false, kind: '', error: '', isWorking: false }
const chore = atom({ plugin: 'worktree-studio', key: 'chore' } as const, NO_CHORE, { shape: 'chore-1' })
const NO_DEFINITIONS: Definitions = { key: '', word: '', places: [], total: 0 }
const definitions = atom({ plugin: 'worktree-studio', key: 'definitions' } as const, NO_DEFINITIONS, { shape: 'definitions-1' })
/** Where the person was before each jump to a definition, a use or a line, the latest last. */
const trail = atom({ plugin: 'worktree-studio', key: 'trail' } as const, [] as { tree: string; path: string; line: number }[], { shape: 'trail-1' })
const TRAIL_KEPT = 50
const DEFINITIONS_SHOWN = 8
/** Files one replacement may touch. */
const REPLACE_FILES = 500

/** Kept across sessions. */
const SPLIT_KEY = 'is-split'
const LOOK_KEY = 'look'
/** How soon the app follows the Mac, or a look picked in another session, while no pane is open. */
const APP_LOOK_MS = 15_000
const LOOKS: { value: Look; label: string }[] = [
  { value: 'vscode', label: 'Colors: VS Code theme' },
  { value: 'system', label: 'Colors: System' },
  { value: 'light', label: 'Colors: Light' },
  { value: 'dark', label: 'Colors: Dark' },
]
const RECENT_KEY = 'recent'
const RECENT_KEPT = 40
const RECENT_SHOWN = 8
/** Side by side needs room for two columns of code. */
const SPLIT_CELLS = 80
/** Lines of a hunk offered at once when picking some for a comment. */
const LINES_PICKED = 150
/** What is typed in the forms. Not state: a redraw at each letter could put back an older text. */
const typed = new Map<string, string>()

// Nothing here is drawn: after a reload they start over with the timer.
let timer: Timer | undefined
let appTimer: Timer | undefined
/** The mode this mod put the app in; undefined while the app keeps its own. */
let appScheme: 'light' | 'dark' | undefined
let isTicking = false
let nextTree = 0
let lastActivity = 0
let lastLook = 0
let isFirstLoadAsked = false
/** The files last listed for the explorer, so typing in its search does not ask git each time. */
let known: { tree: string; paths: string[] } | undefined

/** A file open in the editor. The typed text lives here, as a state's change would draw the pane again at each letter. */
type Doc = {
  rev: number
  /** The file as last read or written, byte for byte. */
  saved: string
  draft: string
  isCrlf: boolean
  line: number
  jump: EditorProps['jump']
  swap: EditorProps['swap']
  /** The name at the caret. */
  word: string
  /** Which drawing of the editor posts, and what of its counters was acted on. */
  heard: Pick<EditorPost, 'born' | 'saves' | 'pastes' | 'copies' | 'finds' | 'looks' | 'uses'>
  props?: EditorProps
}
const docs = new Map<string, Doc>()
/** What the editor takes: with its props written out it must stay within 100,000 characters. */
const EDITOR_CHARS = 85_000
/** Rows of the editor's pane above its first line. */
const EDITOR_TOP = 7
let draftsAsked = 0
let searchesAsked = 0
let seenRows = { offset: 0, bodyRows: 40 }
let themeAt = ''
let revs = 0

/** The person's message being worked on, and how every worktree was when it came. */
type Current = {
  id: string
  text: string
  at: number
  before: Map<string, Snapshot>
  /** The worktrees its tool calls worked in. */
  touched: Set<string>
}
let current: Current | undefined
/** Messages typed while a turn ran, until they reach the model. */
let waiting: string[] = []
/** Snapshots run one after another, so a message starts where the one before it ended. */
let recording: Promise<unknown> = Promise.resolve()
let hasNewWork = false
let isPruned = false

const isSame = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b)

const runner = ($: EngineInterface): Run => async (argv, cwd, timeoutMs = 120_000) => {
  const ran = await $.process.run(argv, { cwd, env: GIT_ENV, timeoutMs })
  if (!ran.isStdoutTruncated) return ran

  // `run` keeps the first 4 MiB; a stream has no limit.
  const child = $.process.spawn({ argv, cwd, env: GIT_ENV })
  let stdout = ''
  for await (const piece of child) if (piece.stream === 'stdout') stdout += piece.text

  return { ...ran, stdout }
}

async function listTrees(run: Run) {
  const [listed, top] = await Promise.all([
    run(['git', 'worktree', 'list', '--porcelain']),
    run(['git', 'rev-parse', '--show-toplevel']),
  ])
  if (listed.exitCode !== 0) throw new Error(listed.stderr.trim() || 'Not a git repository')
  const here = top.stdout.trim()

  return parseWorktrees(listed.stdout)
    .map(tree => ({ ...tree, isCurrent: tree.path === here }))
    .sort((a, b) => a.name.localeCompare(b.name))
}

/** Puts the worktree the session is working in first. */
async function putActiveFirst($: EngineInterface, trees: Awaited<ReturnType<typeof listTrees>>) {
  // Older versions refuse `last` and only read the whole conversation.
  const messages = await $.session
    .messages({ last: MESSAGES_READ })
    .catch(() => $.session.messages())
    .catch(() => [])
  const inputs = 'deny' in messages ? [] : messages.slice(-MESSAGES_READ).flatMap(one => one.toolUses.map(use => use.input))
  // A compacted conversation may no longer name it, so the last answer stands.
  const known = (await read($, overview)).trees.find(tree => tree.isActive)?.path
  const active = activePath(trees, inputs, known)

  return trees
    .map(tree => ({ ...tree, isActive: tree.path === active }))
    .sort((a, b) => Number(b.isActive) - Number(a.isActive))
}

async function loadOverview($: EngineInterface) {
  const run = runner($)
  await update($, overview, o => ({ ...o, isLoading: true }))
  try {
    const { pulls, infos } = await read($, overview)
    const [found, defaultBranch] = await Promise.all([listTrees(run), readDefaultBranch(run)])
    const listed = await putActiveFirst($, found)
    const trees = await pool(listed, 6, tree => measure(run, tree, pulls, defaultBranch, infos))
    await update($, overview, o => ({ ...o, trees, error: '', isLoading: false }))
  } catch (error) {
    await update($, overview, o => ({ ...o, error: message(error), isLoading: false }))
  }
}

type Synced = { at: number; pulls: Pull[]; infos?: Record<string, PullInfo>; pullsError: string; infosError?: string; fetchError: string }

/**
 * Reads open PRs, then fetches the branches the worktrees are compared with.
 * Sessions on one repository share the answer, so ten open sidebars do not ask
 * GitHub ten times or fetch over one another.
 */
async function sync($: EngineInterface, isForced: boolean) {
  const run = runner($)
  const syncedAt = await $.clock.now()
  const common = await run(['git', 'rev-parse', '--path-format=absolute', '--git-common-dir'])
  const shared = `synced:${common.stdout.trim()}`
  const kept = (await $.store.get(shared)) as Synced | undefined
  // One kept by an earlier version has no checks.
  if (!isForced && kept?.infos && syncedAt - kept.at < SYNC_MS) {
    const { at, ...answer } = kept as Synced & { infos: Record<string, PullInfo> }
    await update($, overview, o => ({ ...o, ...answer, syncedAt: at }))

    return
  }
  await update($, overview, o => ({ ...o, syncedAt, isSyncing: true }))

  const answer = await readPulls(run).then(
    pulls => ({ pulls, pullsError: '' }),
    error => ({ pullsError: message(error) }),
  )
  await update($, overview, o => ({ ...o, ...answer }))

  let fetchError = ''
  try {
    const { pulls } = await read($, overview)
    const [trees, defaultBranch] = await Promise.all([listTrees(run), readDefaultBranch(run)])
    const bases = trees.flatMap(tree => pulls.find(pull => pull.head === tree.branch)?.base ?? [])
    const branches = trees.map(tree => tree.branch).filter(branch => branch !== '' && branch !== defaultBranch)
    const [infos] = await Promise.all([
      readPullInfo(run, [...new Set(branches)]).then(
        read => ({ infos: read, infosError: '' }),
        error => ({ infosError: message(error) }),
      ),
      fetchBranches(run, [...new Set([defaultBranch, ...bases])]).catch(error => void (fetchError = message(error))),
    ])
    await update($, overview, o => ({ ...o, ...infos }))
  } catch (error) {
    fetchError = message(error)
  }
  await update($, overview, o => ({ ...o, fetchError, isSyncing: false }))
  const { pulls, pullsError, infos, infosError } = await read($, overview)
  await $.store.set(shared, { at: syncedAt, pulls, pullsError, infos, infosError, fetchError } satisfies Synced)
}

/** Runs `work` once the snapshots before it are done; a failure leaves out that record alone. */
function record(work: () => Promise<unknown>) {
  recording = recording.then(work).catch(ignoreUnload)

  return recording
}

/** Forgets the messages of sessions that ended weeks ago. */
async function prune($: EngineInterface, now: number) {
  if (isPruned) return
  isPruned = true
  for (const key of await $.store.keys()) {
    if (!key.startsWith('messages:')) continue
    const last = ((await $.store.get(key)) as Message[] | undefined)?.at(-1)
    if (!last || now - last.at > KEPT_MS) await $.store.delete(key)
  }
}

/** From here on, what changes is this message's doing. */
function beginMessage($: EngineInterface, text: string) {
  return record(async () => {
    await saveMessage($)
    current = undefined
    if ((await $.session.repo()) === null) return
    const run = runner($)
    const at = await $.clock.now()
    const before = new Map<string, Snapshot>()
    await pool(await listTrees(run), 4, async tree => {
      const taken = await snapshot(run, tree.path)
      if (taken) before.set(tree.path, taken)
    })
    current = { id: `${await $.session.id()}:${at}`, text: shortText(text), at, before, touched: new Set() }
    await prune($, at)
  })
}

/** Starts the messages typed during a turn whose text has now reached the model. */
function arrive($: EngineInterface, text: string) {
  const found = waiting.filter(one => one.trim() !== '' && text.includes(one.trim()))
  if (found.length === 0) return
  waiting = waiting.filter(one => !found.includes(one))
  void beginMessage($, found.join(' / '))
}

/** Notes which worktrees a tool call works in; one that names none works where the session does. */
async function noteWork($: EngineInterface, input: Record<string, unknown>) {
  const message = current
  if (!message) return
  hasNewWork = true
  const trees = await listTrees(runner($))
  const named = treeNames(trees)(input)
  const paths = named.length > 0 ? named : (await putActiveFirst($, trees)).filter(tree => tree.isActive).map(tree => tree.path)
  for (const path of paths) message.touched.add(path)
}

/** Records what the current message has changed so far. */
async function saveMessage($: EngineInterface) {
  const message = current
  if (!message || message.touched.size === 0) return
  hasNewWork = false
  const run = runner($)
  const session = await $.session.id()
  const now = await $.clock.now()
  for (const tree of await listTrees(run)) {
    if (!message.touched.has(tree.path)) continue
    const from = message.before.get(tree.path) ?? (await firstSnapshot(run, tree.path))
    const to = await snapshot(run, tree.path)
    if (!from || !to) continue
    message.before.set(tree.path, from)
    const key = keyOf(tree.path, session)
    const list = ((await $.store.get(key)) as Message[] | undefined) ?? []
    const { id, text, at } = message
    const kept = keep(list, { id, text, at, session, branch: tree.branch, from, to }, now)
    if (!isSame(kept, list)) await $.store.set(key, kept)
  }
}

async function listMessages($: EngineInterface, tree: Worktree): Promise<Step[]> {
  const now = await $.clock.now()
  const session = await $.session.id()
  const keys = (await $.store.keys()).filter(key => key.startsWith(keyOf(tree.path, '')))
  const lists = await Promise.all(keys.map(async key => ((await $.store.get(key)) as Message[] | undefined) ?? []))

  return lists
    .flat()
    .filter(one => one.branch === tree.branch && now - one.at < KEPT_MS)
    .sort((a, b) => b.at - a.at)
    .map(one => ({
      id: one.id,
      label: `${one.text.length > MESSAGE_CHARS ? `${one.text.slice(0, MESSAGE_CHARS)}…` : one.text} · ${age(now - one.at)}${one.session === session ? '' : ' · other session'}`,
      note: one.text.length > MESSAGE_CHARS ? one.text : '',
      from: one.from.tree,
      to: one.to.tree,
      heads: { from: one.from.head, to: one.to.head },
    }))
}

const isStepped = (scope: Scope) => scope === 'commit' || scope === 'message'
const stepsKey = (v: View) => `${v.tree}\n${v.scope}`
/** When none is picked, or the picked one is gone as after a rebase: the newest message, but no commit. */
const pickedStep = (list: Step[], v: View) =>
  list.find(step => step.id === v.step) ?? (v.scope === 'message' ? list[0] : undefined)
const UNCOMMITTED: Span = { from: 'HEAD', to: '', heads: null }
/** The option of the commit list that picks none. */
const NO_COMMIT = 'none'

async function loadSteps($: EngineInterface, tree: Worktree, v: View) {
  const key = stepsKey(v)
  const readList = async (): Promise<Step[]> => {
    if (v.scope === 'message') return listMessages($, tree)
    const now = await $.clock.now()

    return (await listCommits(runner($), tree)).map(one => ({
      id: one.sha, label: `${one.sha.slice(0, 7)} ${one.subject} · ${age(now - one.at)}`, 
      note: one.isMerge ? 'A merge: these are the changes it brought into the branch.' : '',
      from: one.parent, to: one.sha, heads: null,
    }))
  }
  const loaded = await readList().then(
    list => ({ key, list, error: '' }),
    error => ({ key, list: [] as Step[], error: message(error) }),
  )
  if (!isSame(await read($, steps), loaded) && stepsKey(await read($, view)) === key) await update($, steps, () => loaded)

  return loaded
}

/** What the view compares; nothing when there is no commit or message to show. */
async function spanOf($: EngineInterface, tree: Worktree, v: View): Promise<Span | undefined> {
  if (v.scope === 'all' || v.scope === 'explore') return { from: tree.from, to: '', heads: null }
  if (v.scope === 'uncommitted') return UNCOMMITTED
  const { key, list } = await read($, steps)
  if (key !== stepsKey(v)) return undefined

  return pickedStep(list, v) ?? (v.scope === 'commit' ? UNCOMMITTED : undefined)
}

const filesKey = (v: View) => `${stepsKey(v)}\n${v.step}`
const diffKey = (v: View) => `${filesKey(v)}\n${v.file}\n${v.diffPage}`

async function currentTree($: EngineInterface, v: View): Promise<Worktree | undefined> {
  return (await read($, overview)).trees.find(tree => tree.path === v.tree)
}

async function loadFiles($: EngineInterface) {
  const v = await read($, view)
  const tree = await currentTree($, v)
  if (!tree || tree.error) return
  const key = filesKey(v)
  if ((await read($, files)).key !== key) {
    await update($, files, () => ({ key, list: [], error: '', isLoading: true }))
  }
  const listed = isStepped(v.scope) ? await loadSteps($, tree, v) : undefined
  const span = await spanOf($, tree, v)
  const answer = await (span ? listFiles(runner($), tree, span) : Promise.resolve([])).then(
    list => ({ list, error: '' }),
    error => ({ list: [], error: message(error) }),
  )
  const loaded = { key, ...answer, ...(listed?.error ? { error: listed.error } : {}), isLoading: false }
  const now = await read($, files)
  if (now.key === key && !isSame(now, loaded)) await update($, files, f => (f.key === key ? loaded : f))
  if (v.scope === 'explore') await loadExplorer($, true)
}

async function loadExplorer($: EngineInterface, isFresh: boolean) {
  const v = await read($, view)
  if (v.scope !== 'explore') return
  let error = ''
  const opened = ((await $.store.get(RECENT_KEY)) as { tree: string; path: string }[] | undefined) ?? []
  if (!isSame(opened, await read($, recent))) await update($, recent, () => opened)
  if (isFresh || known?.tree !== v.tree) {
    await listPaths(runner($), v.tree).then(
      paths => void (known = { tree: v.tree, paths }),
      failed => void (error = message(failed)),
    )
  }
  const paths = known?.tree === v.tree ? known.paths : []
  const f = await read($, files)
  const changes = f.key === filesKey(v) ? f.list : []
  // Read last: a folder may have been pressed, or a letter typed, meanwhile.
  const b = await read($, browse)
  const [open, query] = b.tree === v.tree ? [b.open, b.query.trim()] : [[], '']
  const rows = query === '' ? buildRows(paths, changes, open) : findFiles(paths, changes, query)
  const most = query === '' ? ROWS_SHOWN : FOUND_SHOWN
  const loaded = { tree: v.tree, query, rows: rows.slice(0, most), hidden: Math.max(0, rows.length - most), total: paths.length, error }
  if (!isSame(await read($, explorer), loaded)) await update($, explorer, () => loaded)
}

async function lookAround($: EngineInterface, tree: string, change: (b: Browse) => Partial<Browse>) {
  lastActivity = await $.clock.now()
  await update($, browse, b => {
    const own = b.tree === tree ? b : { ...NO_BROWSE, tree }

    return { ...own, ...change(own) }
  })
  await loadExplorer($, false)
}

const isSearching = (b: Browse) => b.query.trim().length >= LEAST_LETTERS

/** Looks for the text in the files once the typing pauses. */
async function lookForText($: EngineInterface, tree: string, change: (b: Browse) => Partial<Browse>) {
  const asked = ++searchesAsked
  const typed = lookAround($, tree, change)
  await $.clock.sleep(SEARCH_AFTER_MS)
  await typed
  const b = await read($, browse)
  if (asked !== searchesAsked || !isSearching(b)) return
  const search: Search = { ...b, query: b.query.trim() }
  const key = searchKey(search)
  if ((await read($, found)).key === key) return
  await update($, found, f => ({ ...f, key, isLoading: true }))
  const answer = await searchText(runner($), search).catch(error => ({ ...NOT_FOUND, key, error: message(error) }))
  if (asked === searchesAsked) await update($, found, () => answer)
}

const toggleFolder = ($: EngineInterface, tree: string, path: string) =>
  lookAround($, tree, b => ({ open: b.open.includes(path) ? b.open.filter(one => one !== path) : [...b.open, path] }))

const fileKey = (one: { tree: string; path: string }) => `${one.tree}/${one.path}`
const plainEnds = (text: string) => text.replace(/\r\n/g, '\n')
const isEdited = (doc: Doc) => doc.draft !== plainEnds(doc.saved)
const HAND: Doc['heard'] = { born: 0, saves: 0, pastes: 0, copies: 0, finds: 0, looks: 0, uses: 0 }

/** Bytes the text takes in a file. */
function byteLength(text: string) {
  let bytes = 0
  for (const letter of text) {
    const code = letter.codePointAt(0)!
    bytes += code < 0x80 ? 1 : code < 0x800 ? 2 : code < 0x10000 ? 3 : 4
  }

  return bytes
}

/** Why text read from this file would not go back as it was, or ''. */
function whyUnsafe(text: string, stat: { size: number; isLink: boolean }) {
  if (stat.isLink) return 'A link to another file, so it is read-only here.'
  // Read as UTF-8, some bytes would come back as others when saved.
  if (byteLength(text) !== stat.size || text.includes('\uFFFD')) return 'Not plain UTF-8 text, so it is read-only here.'

  return ''
}

/** Why the editor must not write this file back, or ''. */
function whyLocked(text: string, stat: { size: number; isLink: boolean }) {
  if (JSON.stringify(text).length > EDITOR_CHARS) return 'Too large to edit here, so it is read-only. Open it in VS Code to change it.'
  const unsafe = whyUnsafe(text, stat)
  if (unsafe !== '') return unsafe
  const breaks = text.split('\n').length - 1
  const crlf = text.split('\r\n').length - 1
  if (text.split('\r').length - 1 !== crlf || (crlf > 0 && crlf !== breaks)) return 'Its line endings are mixed, so it is read-only here.'

  return ''
}

async function loadReading($: EngineInterface) {
  const { tree, path, page: wanted, line } = await read($, reading)
  if (path === '') return
  const key = fileKey({ tree, path })
  const empty = { text: '', startLine: 1, lines: 0, page: 0, pages: 0, isEditable: false, isConflict: false, rev: 0 }
  let shown: Partial<Reading>
  try {
    const stat = await $.fs.stat(key)
    const text = await $.fs.read(key, { length: READ_BYTES })
    if (text.includes('\0')) shown = { ...empty, note: 'A binary file, so there is no text to show.' }
    else {
      const locked = whyLocked(text, stat)
      const { pages, lines } = pageText(text)
      const at = wanted < 0 ? pages.findLastIndex(one => one.startLine <= Math.max(1, line)) : wanted
      const page = Math.max(0, Math.min(at, pages.length - 1))
      shown = {
        text: pages[page]?.text ?? '', startLine: pages[page]?.startLine ?? 1, lines, page, pages: pages.length,
        isEditable: locked === '', isConflict: false, rev: 0,
        note: text.length >= READ_BYTES ? 'A large file: only its first 4 MB are shown.' : locked,
      }
      if (locked === '') {
        const doc = await takeText($, key, text)
        shown = { ...shown, rev: doc.rev, isConflict: doc.saved !== text }
      }
    }
  } catch (error) {
    const doc = docs.get(key)
    // Deleted under changes not saved: they stay, and saving asks first.
    shown = doc && isEdited(doc)
      ? { isEditable: true, isConflict: true, rev: doc.rev }
      : { ...empty, note: `Could not read it: ${message(error)}` }
  }
  const now = await read($, reading)
  if (now.tree !== tree || now.path !== path || now.page !== wanted) return
  const loaded = { ...now, ...shown, isLoading: false }
  if (!isSame(now, loaded)) await update($, reading, r => (r.tree === tree && r.path === path && r.page === wanted ? loaded : r))
}

/** Hands the editor what is on disk, unless changes not saved are in the way. */
async function takeText($: EngineInterface, key: string, text: string) {
  let doc = docs.get(key)
  if (!doc) {
    // After a restart of the mod the changes come back from the session's state.
    const kept = (await read($, drafts))[key]
    doc = docs.get(key) ?? {
      rev: ++revs, saved: kept?.saved ?? text, draft: kept?.draft ?? plainEnds(text), isCrlf: text.includes('\r\n'), line: 0,
      jump: { n: 0, line: 0, column: 0, length: 0 }, swap: { n: 0, query: '', text: '', isAll: false }, word: '', heard: HAND,
    }
    docs.set(key, doc)
  } else if (doc.saved !== text && (!isEdited(doc) || doc.draft === plainEnds(text))) {
    if (doc.draft !== plainEnds(text)) doc.rev = ++revs
    Object.assign(doc, { saved: text, draft: plainEnds(text), isCrlf: text.includes('\r\n') })
  }
  await markEdited($, key)

  return doc
}

async function markEdited($: EngineInterface, key: string) {
  const doc = docs.get(key)
  const isDirty = doc !== undefined && isEdited(doc)
  const now = await read($, tabs)
  if (now.some(one => fileKey(one) === key && one.isDirty !== isDirty)) {
    await update($, tabs, all => all.map(one => (fileKey(one) === key ? { ...one, isDirty } : one)))
  }
}

/** Keeps what is not saved in the session, so it outlives a restart of the mod. */
async function keepDrafts($: EngineInterface) {
  const kept = Object.fromEntries([...docs].filter(([, doc]) => isEdited(doc)).map(([key, { saved, draft }]) => [key, { saved, draft }]))
  // Files of an earlier run that were not opened again keep theirs.
  await update($, drafts, old => ({ ...Object.fromEntries(Object.entries(old).filter(([key]) => !docs.has(key))), ...kept }))
}

async function keepDraftsSoon($: EngineInterface) {
  const asked = ++draftsAsked
  await $.clock.sleep(400)
  if (asked === draftsAsked) await keepDrafts($)
}

/** Writes the file, unless it is no longer as the editor read it: then the person chooses. */
async function saveFile($: EngineInterface, key: string, isForced: boolean) {
  const doc = docs.get(key)
  if (!doc) return
  const text = doc.isCrlf ? doc.draft.replace(/\n/g, '\r\n') : doc.draft
  if (text === doc.saved && !isForced) return
  try {
    const stat = await $.fs.stat(key).catch(() => undefined)
    const onDisk = stat ? await $.fs.read(key, { length: READ_BYTES }) : undefined
    if (!isForced && onDisk !== doc.saved) {
      await update($, reading, r => (fileKey(r) === key ? { ...r, isConflict: true } : r))
      $.ui.toast('Not saved: the file changed on disk.')

      return
    }
    if (stat?.isLink) throw new Error('it is now a link to another file')
    const { isSet } = await $.fs.write(key, text, { ifVersion: stat?.version ?? 0 })
    if (!isSet) throw new Error('it changed on disk just now; try again')
    doc.saved = text
  } catch (error) {
    $.ui.toast(`Not saved: ${message(error)}`)

    return
  }
  await update($, reading, r => (fileKey(r) === key ? { ...r, isConflict: false } : r))
  await markEdited($, key)
  await keepDrafts($)
  lastActivity = await $.clock.now()
}

/** Drops the changes and shows the file as it is on disk. */
async function reloadFile($: EngineInterface, key: string) {
  const doc = docs.get(key)
  if (doc) Object.assign(doc, { draft: plainEnds(doc.saved), rev: ++revs })
  await loadReading($)
  await keepDrafts($)
}

async function readTab($: EngineInterface, tab: EditorTab, line = 0) {
  await update($, reading, () => ({ ...NO_READING, tree: tab.tree, branch: tab.branch, path: tab.path, kind: tab.kind, line, page: line > 0 ? -1 : 0, isLoading: true }))
  await loadReading($)
}

/** Closes a file. The pane has asked by now if it had changes not saved. */
async function closeTab($: EngineInterface, key: string) {
  const all = await read($, tabs)
  const at = all.findIndex(one => fileKey(one) === key)
  if (at < 0) return
  const rest = all.filter((_, i) => i !== at)
  docs.delete(key)
  await update($, tabs, () => rest)
  await update($, drafts, old => Object.fromEntries(Object.entries(old).filter(([one]) => one !== key)))
  const next = rest[Math.min(at, rest.length - 1)]
  if (fileKey(await read($, reading)) !== key) return
  if (next) await readTab($, next)
  else {
    await update($, reading, () => NO_READING)
    await $.ui.close({ id: FILE_PANE })
  }
}

async function saveAndClose($: EngineInterface, key: string) {
  await update($, closing, () => '')
  await saveFile($, key, false)
  const doc = docs.get(key)
  // Not saved: the file stays open, with the reason in a message.
  if (doc && isEdited(doc)) return
  await closeTab($, key)
}

async function dropAndClose($: EngineInterface, key: string) {
  await update($, closing, () => '')
  await closeTab($, key)
}

/** Gives up the changes for what is on disk now. */
async function takeDisk($: EngineInterface, key: string) {
  docs.delete(key)
  await update($, drafts, old => Object.fromEntries(Object.entries(old).filter(([one]) => one !== key)))
  await loadReading($)
}

/** Opens a file in the editor's tab, at a line when one is given. */
async function openFile($: EngineInterface, tree: Worktree, path: string, kind: Reading['kind'], at?: { line: number; column: number; length: number }) {
  lastActivity = await $.clock.now()
  const tab: EditorTab = { tree: tree.path, branch: treeLabel(tree), path, kind, isDirty: false }
  const key = fileKey(tab)
  await update($, tabs, all => (all.some(one => fileKey(one) === key) ? all.map(one => (fileKey(one) === key ? { ...one, kind } : one)) : [...all, tab]))
  const opened = ((await $.store.get(RECENT_KEY)) as { tree: string; path: string }[] | undefined) ?? []
  const latest = [{ tree: tree.path, path }, ...opened.filter(one => fileKey(one) !== key)].slice(0, RECENT_KEPT)
  await $.store.set(RECENT_KEY, latest)
  await update($, recent, () => latest)
  const reads = readTab($, tab, at?.line ?? 0)
  const pane = (await $.ui.panes()).find(one => one.id === FILE_PANE)
  // As in bringUp: a tab behind another comes to the front only by arriving again.
  if (pane && !pane.isShown) {
    await $.ui.close({ id: FILE_PANE })
    await $.clock.sleep(REOPEN_MS)
  }
  if (!pane?.isShown) await $.ui.open({ id: FILE_PANE, title: 'Editor' })
  goLive($)
  await reads
  await loadTheme($).catch(() => undefined)
  if (at) await jumpTo($, key, at.line - 1, at.column, at.length)
  else if (docs.has(key)) await showLine($, docs.get(key)!.line)
}

async function jumpTo($: EngineInterface, key: string, line: number, column: number, length: number) {
  const doc = docs.get(key)
  if (!doc) return
  doc.jump = { n: doc.jump.n + 1, line, column, length }
  doc.line = line
  await update($, caret, () => -1)
  await showLine($, line)
}

/** Scrolls the pane to a line when it does not show. */
async function showLine($: EngineInterface, line: number) {
  const row = EDITOR_TOP + line
  const { offset, bodyRows } = seenRows
  if (row > offset + 1 && row < offset + bodyRows - 3) return void (await update($, caret, () => line))
  await update($, caret, () => line)
  // The mark the pane scrolls to must be drawn at its new line first.
  await $.clock.sleep(60)
  const isNear = row > offset - 5 && row < offset + bodyRows + 5
  await $.ui.scroll({ in: FILE_PANE, to: { key: 'caret' }, block: isNear ? 'nearest' : 'center' }).catch(() => undefined)
}

/** Goes to the next place holding what the find field says, from the caret on and around. */
async function findNext($: EngineInterface, key: string) {
  const doc = docs.get(key)
  const query = (await read($, find)).toLowerCase()
  if (!doc || query === '') return
  const lines = doc.draft.toLowerCase().split('\n')
  const isAgain = doc.jump.line === doc.line && doc.jump.length === query.length
  for (let i = 0; i <= lines.length; i++) {
    const line = (doc.line + i) % lines.length
    const column = lines[line]!.indexOf(query, i === 0 && isAgain ? doc.jump.column + 1 : 0)
    if (column >= 0) return await jumpTo($, key, line, column, query.length)
  }
  $.ui.toast('Not found in this file.')
}

/** Has the editor replace what the find field says, the match at the caret or all of them. */
async function swapFound($: EngineInterface, key: string, isAll: boolean) {
  const doc = docs.get(key)
  const query = await read($, find)
  if (!doc || query === '') return
  const count = countOf(doc.draft, query)
  if (count === 0) return void $.ui.toast('Not found in this file.')
  doc.swap = { n: doc.swap.n + 1, query, text: typed.get('replace') ?? '', isAll }
  // Its change draws the pane again, which hands the editor the replacement.
  await update($, caret, () => -1)
  await update($, caret, () => doc.line)
  if (isAll) $.ui.toast(`Replaced ${plural(count, 'place')}. Not saved yet.`)
}

async function goToLine($: EngineInterface, key: string, text: string) {
  const [, line, column] = /^\s*:?(\d+)(?::(\d+))?\s*$/.exec(text) ?? []
  const doc = docs.get(key)
  if (!doc || line === undefined) return void $.ui.toast('Type the number of a line, such as 120.')
  await leaveTrail($)
  await jumpTo($, key, Math.max(0, Math.min(Number(line), doc.draft.split('\n').length) - 1), Math.max(0, Number(column ?? 1) - 1), 0)
}

/** Remembers the place on screen, for Back. */
async function leaveTrail($: EngineInterface) {
  const r = await read($, reading)
  const line = (docs.get(fileKey(r))?.line ?? 0) + 1
  if (r.path !== '') await update($, trail, all => [...all, { tree: r.tree, path: r.path, line }].slice(-TRAIL_KEPT))
}

async function goBack($: EngineInterface) {
  const last = (await read($, trail)).at(-1)
  if (!last) return
  await update($, trail, all => all.slice(0, -1))
  const tree = (await read($, overview)).trees.find(one => one.path === last.tree)
  if (tree) await openFile($, tree, last.path, await kindOf($, last.tree, last.path), { line: last.line, column: 0, length: 0 })
}

async function kindOf($: EngineInterface, tree: string, path: string): Promise<ChangeKind | ''> {
  const open = (await read($, tabs)).find(one => one.tree === tree && one.path === path)
  if (open) return open.kind
  const v = await read($, view)

  return v.tree === tree ? (await read($, files)).list.find(one => one.path === path)?.kind ?? '' : ''
}

async function goToPlace($: EngineInterface, tree: Worktree, place: Place, length: number) {
  await update($, definitions, () => NO_DEFINITIONS)
  await leaveTrail($)
  await openFile($, tree, place.path, await kindOf($, tree.path, place.path), { line: place.line, column: place.column, length })
}

/** The open file, its worktree and the name at its caret, or undefined once the person was told what is missing. */
async function wordAsked($: EngineInterface, key: string) {
  const doc = docs.get(key)
  const tab = (await read($, tabs)).find(one => fileKey(one) === key)
  const tree = (await read($, overview)).trees.find(one => one.path === tab?.tree)
  if (!doc || !tab || !tree) return undefined
  if (doc.word !== '') return { doc, tab, tree, word: doc.word }
  $.ui.toast('Click a name in the code first.')

  return undefined
}

/** Opens the place that introduces the name at the caret, or lists the places when several may. */
async function goToDefinition($: EngineInterface, key: string) {
  const asked = await wordAsked($, key)
  if (!asked) return
  const { doc, tab, tree, word } = asked
  const answer = await searchText(runner($), {
    tree: tree.path, query: definitionPattern(word), isCased: true, isWhole: false, isPattern: true, only: familyOf(tab.path),
  })
  if (answer.error !== '') return void $.ui.toast(`Could not search: ${answer.error}`)
  const all = definitionsIn(answer.files, word, tab.path)
  const places = all.filter(one => one.path !== tab.path || one.line !== doc.line + 1)
  if (all.length === 0) return void $.ui.toast(`No definition of ${word} in this worktree. Packages that git ignores, such as vendor, are not searched.`)
  if (places.length === 0) return void $.ui.toast(`This is the definition of ${word}.`)
  const named = places.filter(one => one.path.slice(one.path.lastIndexOf('/') + 1).split('.')[0] === word)
  const single = named.length === 1 ? named[0] : places.length === 1 ? places[0] : undefined
  if (single) await goToPlace($, tree, single, word.length)
  else await update($, definitions, () => ({ key, word, places: places.slice(0, DEFINITIONS_SHOWN), total: places.length }))
}

/** Lists every place holding the name at the caret, in the Explorer's search. */
async function findUses($: EngineInterface, key: string) {
  const asked = await wordAsked($, key)
  if (!asked) return
  await leaveTrail($)
  await show($, { tree: asked.tree.path, scope: 'explore', filter: '' })
  await Promise.all([lookForText($, asked.tree.path, () => ({ query: asked.word, isCased: true, isWhole: true, isPattern: false })), bringUp($)])
}

/** Hears the editor: what was typed, and the keys that need more than its text. */
async function hearEditor($: EngineInterface, told: EditorPost, surface: 'desktop' | 'terminal' | 'vscode' | 'mobile') {
  const doc = docs.get(told.id)
  if (!doc || told.rev !== doc.rev) return {}
  const heard = doc.heard.born === told.born ? doc.heard : { ...HAND, born: told.born }
  doc.heard = { born: told.born, saves: told.saves, pastes: told.pastes, copies: told.copies, finds: told.finds, looks: told.looks, uses: told.uses }
  const isTyped = doc.draft !== told.text
  const hasMoved = doc.line !== told.line
  doc.draft = told.text
  doc.line = told.line
  doc.word = told.word
  if (isTyped) {
    await markEdited($, told.id)
    void keepDraftsSoon($).catch(() => undefined)
  }
  if (isTyped || hasMoved) void showLine($, told.line).catch(() => undefined)
  if (told.copies > heard.copies) await $.ui.copy({ text: told.copied, surface })
  if (told.saves > heard.saves) await saveFile($, told.id, false)
  if (told.finds > heard.finds) await findNext($, told.id)
  if (told.looks > heard.looks) void goToDefinition($, told.id).catch(error => $.ui.toast(message(error)))
  if (told.uses > heard.uses) void findUses($, told.id).catch(error => $.ui.toast(message(error)))
  if (told.pastes > heard.pastes && doc.props) {
    const { stdout } = await $.process.run(['pbpaste'], { env: { LC_ALL: 'en_US.UTF-8' } })
    if (stdout !== '') return { props: { ...doc.props, paste: { born: told.born, n: told.pastes, text: stdout } } }
  }

  return {}
}

const lookOf = (kept: unknown): Look => LOOKS.find(one => one.value === kept)?.value ?? 'vscode'

/** The Mac holds no such value in light mode, so the command fails there. */
const readMacDark = ($: EngineInterface) =>
  runner($)(['defaults', 'read', '-g', 'AppleInterfaceStyle']).then(({ stdout }) => stdout.includes('Dark'), () => false)

/** Puts the whole app in the look picked. With VS Code's theme picked the app keeps its own, and a theme this mod never set is left alone. */
async function dressApp($: EngineInterface) {
  const kept = await $.store.get(LOOK_KEY)
  const wanted = lookOf(kept)
  const scheme = wanted === 'vscode' ? undefined : wanted === 'system' ? ((await readMacDark($)) ? 'dark' : 'light') : wanted
  // Another look may have been picked meanwhile.
  if (scheme === appScheme || (await $.store.get(LOOK_KEY)) !== kept) return
  const before = appScheme
  appScheme = scheme
  try {
    await (scheme ? $.theme.set({ overrideColorScheme: scheme }) : $.theme.clear())
  } catch (error) {
    appScheme = before
    throw error
  }
}

/** Dresses the app now, and again as the Mac or the look changes. */
async function keepAppDressed($: EngineInterface) {
  appTimer ??= $.clock.every(APP_LOOK_MS, () => void dressApp($).catch(() => undefined))
  await dressApp($).catch(() => undefined)
}

/** Takes the look picked, reading VS Code's settings and themes again only when they, the look or the Mac's own mode changed. */
async function loadTheme($: EngineInterface) {
  const run = runner($)
  const kept = await $.store.get(LOOK_KEY)
  const wanted = lookOf(kept)
  if (wanted !== (await read($, lookPicked))) await update($, lookPicked, () => wanted)
  const home = (await run(['sh', '-c', 'printf %s "$HOME"'])).stdout
  const settingsPath = `${home}/Library/Application Support/Code/User/settings.json`
  const mtime = await $.fs.stat(settingsPath).then(stat => stat.mtimeMs, () => 0)
  const settings: unknown = mtime === 0 ? undefined : await $.fs.read(settingsPath).then(parseLoose)
  const isAuto = wanted === 'system' || (wanted === 'vscode' && asDict(settings)['window.autoDetectColorScheme'] === true)
  const isDark = isAuto ? await readMacDark($) : wanted !== 'light'
  const at = `${wanted} ${mtime} ${isDark}`
  if (at === themeAt) return
  const loaded = (await readThemeFile($, home, themesFor(settings, wanted, isDark), wanted === 'vscode' ? undefined : isDark)) ?? usualTheme(isDark)
  // Another look may have been picked meanwhile.
  if ((await $.store.get(LOOK_KEY)) !== kept) return
  if (!isSame(await read($, theme), loaded)) await update($, theme, () => loaded)
  themeAt = at
}

/** The first of the themes whose file can be read, and that is as dark as asked. */
async function readThemeFile($: EngineInterface, home: string, names: string[], isDark: boolean | undefined) {
  if (names.length === 0) return undefined
  const roots = [`${home}/.vscode/extensions`, '/Applications/Visual Studio Code.app/Contents/Resources/app/extensions']
  const { stdout } = await runner($)(['sh', '-c', 'for r in "$@"; do grep -l \'"themes"\' "$r"/*/package.json 2>/dev/null; done; true', 'sh', ...roots])
  const paths = stdout.split('\n').filter(one => one !== '')
  const manifests = await Promise.all(paths.map(path => $.fs.read(path).then(parseLoose).catch(() => undefined)))
  for (const name of names) {
    const index = manifests.findIndex(one => themeFileIn(one, name) !== '')
    if (index < 0) continue
    const parts: unknown[] = []
    const folder = paths[index]!.slice(0, paths[index]!.lastIndexOf('/'))
    let next = `${folder}/${themeFileIn(manifests[index], name).replace(/^\.\//, '')}`
    while (next !== '' && parts.length < 5) {
      const part = await $.fs.read(next).then(parseLoose).catch(() => undefined)
      if (part === undefined) break
      const { include } = asDict(part)
      parts.push(part)
      next = typeof include === 'string' ? `${next.slice(0, next.lastIndexOf('/'))}/${include.replace(/^\.\//, '')}` : ''
    }
    if (parts.length === 0) continue
    const loaded = readTheme(name, parts)
    if (isDark === undefined || isDarkColor(loaded.background) === isDark) return loaded
  }

  return undefined
}

async function pickLook($: EngineInterface, picked: string) {
  const next = LOOKS.find(one => one.value === picked)?.value
  if (!next) return
  await $.store.set(LOOK_KEY, next)
  await dressApp($).catch(error => $.ui.toast(`The app's colors could not be changed: ${message(error)}`))
  await loadTheme($)
}

async function turnReading($: EngineInterface, page: number) {
  await update($, reading, r => ({ ...r, page }))
  await loadReading($)
}

/** Opens the file in VS Code or Cursor, else in the computer's text editor. */
async function openInEditor($: EngineInterface, path: string) {
  const run = runner($)
  for (const app of ['Visual Studio Code', 'Cursor']) {
    if ((await run(['open', '-a', app, path])).exitCode === 0) return
  }
  // -t: as text, so a script is never run by opening it.
  if ((await run(['open', '-t', path])).exitCode !== 0) $.ui.toast('No editor could open the file.')
}

/** Opens the worktree's folder as a window of VS Code; one already open comes to the front. */
async function openInCode($: EngineInterface, tree: Worktree) {
  const { exitCode, stderr } = await runner($)(['open', '-a', 'Visual Studio Code', tree.path])
  if (exitCode !== 0) $.ui.toast(`Could not open ${tree.name} in VS Code: ${stderr.trim() || 'is it installed?'}`)
}

async function copyBranch($: EngineInterface, branch: string, surface: Parameters<typeof hearEditor>[2]) {
  const { isCopied } = await $.ui.copy({ text: branch, surface })
  $.ui.toast(isCopied ? `Copied ${branch}` : 'The branch name could not be copied.')
}

/** Does what was picked in a worktree's Actions. */
async function act($: EngineInterface, tree: Worktree, picked: string, surface: Parameters<typeof hearEditor>[2]) {
  await update($, menuTurn, turn => turn + 1)
  if (picked === 'code') await openInCode($, tree)
  else if (picked === 'branch') await copyBranch($, tree.branch, surface)
  else if (picked === 'lock') await toggleLock($, tree)
  else if (picked === 'remove') await askRemoval($, tree)
  else if (picked === 'rebase') await askRebase($, tree)
  else if (picked === 'update') await askUpdate($, tree)
  else if (picked === 'push') await askPush($, tree)
  else if (picked === 'pull') await openPull($, tree)
}

async function openPull($: EngineInterface, tree: Worktree) {
  const url = tree.pull?.url ?? (await read($, overview)).infos[tree.branch]?.url ?? ''
  if (!url.startsWith('https://') || (await runner($)(['open', url])).exitCode !== 0) $.ui.toast('The pull request could not be opened.')
}

const isAtWork = (j: Job) => j.step === 'checking' || j.step === 'working'

/** Works out what a change would do, then asks about it. */
async function ask($: EngineInterface, tree: Worktree, kind: Job['kind'], plan: () => Promise<Partial<Job>>) {
  if (isAtWork(await read($, job))) return
  lastActivity = await $.clock.now()
  await update($, removal, r => (r.step === 'deleting' ? r : NO_REMOVAL))
  await update($, job, () => ({ ...NO_JOB, tree: tree.path, kind, step: 'checking' as const }))
  const found: Partial<Job> = await plan().then(
    planned => ({ step: 'asking' as const, ...planned }),
    error => ({ step: 'none' as const, error: message(error) }),
  )
  await update($, job, j => (j.tree === tree.path && j.kind === kind && j.step === 'checking' ? { ...j, ...found } : j))
}

async function askUndo($: EngineInterface, tree: Worktree, step: Step) {
  await ask($, tree, 'undo', async () => {
    const run = runner($)
    const list = await listFiles(run, tree, step)
    const all = list.flatMap(one => (one.from ? [one.from, one.path] : [one.path]))
    const { others } = await fitting(run, tree.path, step.to, step.from, all)
    // Both names of a renamed file go together or stay together.
    const kept = list.filter(one => !others.includes(one.path) && !others.includes(one.from))
    const left = list.filter(one => !kept.includes(one)).map(one => one.path)
    if (kept.length === 0) throw new Error('Nothing can be undone: every file it changed was edited at the same place since, or is undone already.')

    return {
      title: 'Undo what this message changed?',
      notes: [
        `${plural(kept.length, 'file')} ${kept.length === 1 ? 'goes back to how it was' : 'go back to how they were'}: ${someOf(kept.map(one => one.path))}. Later edits elsewhere in ${kept.length === 1 ? 'it' : 'them'} stay.`,
        'Commits are not touched: what was committed shows as a new uncommitted change.',
      ],
      warnings: left.length > 0 ? [`Left as is, because the same lines changed since: ${someOf(left)}.`] : [],
      confirm: `Undo in ${plural(kept.length, 'file')}`,
      from: step.to, to: step.from, files: kept.flatMap(one => (one.from ? [one.from, one.path] : [one.path])),
    }
  })
}

async function askDiscard($: EngineInterface, tree: Worktree, file: FileChange) {
  await ask($, tree, 'discard', async () => ({
    title: `Discard the changes in ${file.path}?`,
    notes: [file.isUntracked ? 'It is a new file, so it is deleted.' : 'It goes back to how the last commit has it.', 'You can put it back right after.'],
    confirm: 'Discard changes',
    files: [file.path],
  }))
}

const isUnder = (path: string, folder: string) => path === folder || path.startsWith(`${folder}/`)

const setChore = ($: EngineInterface, change: Partial<Chore>) => update($, chore, now => ({ ...now, ...change }))

/** Opens the menu or the form of a row, or closes them all. The form starts with `text`. */
async function startChore($: EngineInterface, change: Partial<Chore>, text = '') {
  typed.set('chore', text)
  await update($, chore, () => ({ ...NO_CHORE, ...change }))
}

/** Makes the file or gives the new name, as the open form says. */
async function doChore($: EngineInterface, tree: Worktree, text: string) {
  typed.set('chore', text)
  const now = await read($, chore)
  if (now.tree !== tree.path || now.isWorking || (now.kind !== 'new' && now.kind !== 'rename')) return
  await setChore($, { isWorking: true, error: '' })
  const run = runner($)
  try {
    const named = cleanPath(text)
    const to = now.kind === 'new' && now.path !== '' ? `${now.path}/${named}` : named
    if (now.kind === 'new') await createFile(run, tree.path, to)
    else if (to !== now.path) {
      if (to.startsWith(`${now.path}/`)) throw new Error('A folder cannot go into itself.')
      await movePath(run, tree.path, now.path, to)
      await followMove($, tree.path, now.path, to)
    }
    await startChore($, {})
    await lookAround($, tree.path, b => ({ open: [...new Set([...b.open, ...foldersOver(to)])] }))
    await settle($, tree.path)
    if (now.kind === 'new') await openFile($, tree, to, 'U')
  } catch (error) {
    await setChore($, { isWorking: false, error: message(error) })
  }
}

/** Open files keep their tabs, and what is not saved in them, under the new name. */
async function followMove($: EngineInterface, tree: string, from: string, to: string) {
  const renamed = (path: string) => (isUnder(path, from) ? to + path.slice(from.length) : path)
  const follow = <T extends { tree: string; path: string }>(one: T): T => (one.tree === tree ? { ...one, path: renamed(one.path) } : one)
  const keys = new Map((await read($, tabs)).map(one => [fileKey(one), fileKey(follow(one))]))
  for (const [old, next] of keys) {
    const doc = docs.get(old)
    if (!doc || old === next) continue
    docs.delete(old)
    docs.set(next, doc)
  }
  await update($, drafts, all => Object.fromEntries(Object.entries(all).map(([key, kept]) => [keys.get(key) ?? key, kept])))
  await update($, tabs, all => all.map(follow))
  await update($, reading, follow)
  await update($, trail, all => all.map(follow))
  await update($, browse, b => (b.tree === tree ? { ...b, open: b.open.map(renamed) } : b))
  const latest = (await read($, recent)).map(follow)
  await $.store.set(RECENT_KEY, latest)
  await update($, recent, () => latest)
}

async function askTrash($: EngineInterface, tree: Worktree, path: string, isFolder: boolean) {
  await startChore($, {})
  await ask($, tree, 'trash', async () => {
    const all = (await listPaths(runner($), tree.path)).filter(one => isUnder(one, path))
    const unsaved = (await read($, tabs)).filter(one => one.tree === tree.path && one.isDirty && isUnder(one.path, path)).map(one => one.path)

    return {
      title: `Move ${path} to the Trash?`,
      notes: [isFolder ? `The folder goes with its ${plural(all.length, 'file')} and anything in it that git ignores.` : 'It stays in this Mac’s Trash until you empty it.'],
      warnings: unsaved.length > 0 ? [`Changes that are not saved are lost: ${someOf(unsaved)}.`] : [],
      confirm: 'Move to Trash',
      from: path, files: all,
    }
  })
  // The question is at the top, and the row may be far below.
  await $.ui.scroll({ in: PANE, to: 'start' }).catch(() => undefined)
}

/** Forgets the tabs of files that are gone. */
async function dropTabs($: EngineInterface, tree: string, path: string) {
  for (const one of (await read($, tabs)).filter(each => each.tree === tree && isUnder(each.path, path))) await closeTab($, fileKey(one))
}

type ReplacePlan = { why: string } | { why?: undefined; text: string; count: number; version: number }
/** What replacing in one file comes to, or why it is left alone. */
async function planReplace($: EngineInterface, key: string, search: Search, by: string): Promise<ReplacePlan> {
  const stat = await $.fs.stat(key)
  if (stat.size > READ_BYTES) return { why: 'too large' }
  const text = await $.fs.read(key, { length: READ_BYTES })
  if (whyUnsafe(text, stat) !== '') return { why: 'a link, or not plain text' }

  return { ...replaceText(text, search, by), version: stat.version ?? 0 }
}

async function askReplace($: EngineInterface, tree: Worktree, by: string) {
  const b = await read($, browse)
  if (b.tree !== tree.path || !isSearching(b)) return
  const search: Search = { tree: b.tree, query: b.query.trim(), isCased: b.isCased, isWhole: b.isWhole, isPattern: b.isPattern }
  await ask($, tree, 'replace', async () => {
    const all = await filesHolding(runner($), search)
    if (all.length > REPLACE_FILES) throw new Error(`${all.length} files hold this text; at most ${REPLACE_FILES} are changed at once. Search for more of it.`)
    const edited = (await read($, tabs)).filter(one => one.tree === tree.path && one.isDirty).map(one => one.path)
    const left = all.filter(path => edited.includes(path))
    const files: string[] = []
    let count = 0
    await pool(all.filter(path => !left.includes(path)), 8, async path => {
      const plan = await planReplace($, `${tree.path}/${path}`, search, by)
      if (plan.why !== undefined) left.push(path)
      else if (plan.count > 0) {
        files.push(path)
        count += plan.count
      }
    })
    if (files.length === 0) throw new Error(left.length > 0 ? `Nothing to replace. Left alone: ${someOf(left)}.` : 'Nothing to replace.')

    return {
      title: by === '' ? `Delete “${search.query}” everywhere?` : `Replace “${search.query}” with “${by}”?`,
      notes: [`${plural(count, 'place')} in ${plural(files.length, 'file')}: ${someOf(files.sort())}.`, 'The files are saved at once. You can put it back right after.'],
      warnings: left.length > 0 ? [`Left alone, as they have changes not saved or are not plain text: ${someOf(left)}.`] : [],
      confirm: `Replace in ${plural(files.length, 'file')}`,
      from: JSON.stringify(search), to: by, files,
    }
  })
  await $.ui.scroll({ in: PANE, to: 'start' }).catch(() => undefined)
}

/** Replaces in the files agreed to, each only if it is still as it was read. */
async function replaceAgreed($: EngineInterface, tree: Worktree, agreed: Job): Promise<Partial<Job>> {
  const search = JSON.parse(agreed.from) as Search
  const failed: string[] = []
  let count = 0
  const states = await recorded(runner($), tree.path, agreed.files, async () => {
    await pool(agreed.files, 4, async path => {
      try {
        const plan = await planReplace($, `${tree.path}/${path}`, search, agreed.to)
        if (plan.why !== undefined) throw new Error(plan.why)
        if (plan.count === 0) return
        const { isSet } = await $.fs.write(`${tree.path}/${path}`, plan.text, { ifVersion: plan.version })
        if (!isSet) throw new Error('changed meanwhile')
        count += plan.count
      } catch {
        failed.push(path)
      }
    })
  })
  // Its answer is old now, so the search runs again.
  await update($, found, () => NOT_FOUND)
  void lookForText($, tree.path, () => ({})).catch(() => undefined)

  return {
    done: `Replaced ${plural(count, 'place')} in ${plural(agreed.files.length - failed.length, 'file')}.${states ? '' : ' It cannot be put back from here.'}`,
    error: failed.length > 0 ? `Not changed: ${someOf(failed)}.` : '',
    back: states ? { kind: 'files', files: agreed.files.filter(path => !failed.includes(path)), ...states } : null,
  }
}

async function askRebase($: EngineInterface, tree: Worktree) {
  await ask($, tree, 'rebase', async () => {
    const plan = await planRebase(runner($), tree)

    return {
      title: `Rebase ${tree.branch} onto ${tree.base}?`,
      notes: [
        `${plural(plan.commits, 'commit')} ${plan.commits === 1 ? 'moves' : 'move'} on top of ${plural(plan.behind, 'new commit')} of ${tree.base}. If anything conflicts, the branch stays as it is.`,
        'Nothing is pushed. A branch already on GitHub needs a push that replaces it afterwards.',
      ],
      warnings: plan.merges > 0 ? [`${plural(plan.merges, 'merge commit')} will be gone, and conflicts settled in ${plan.merges === 1 ? 'it' : 'them'} may come up again.`] : [],
      confirm: 'Rebase',
      from: plan.head, to: plan.onto,
    }
  })
}

async function askUpdate($: EngineInterface, tree: Worktree) {
  await ask($, tree, 'update', async () => {
    const plan = await planUpdate(runner($), tree)

    return {
      title: `Update ${tree.branch} with ${tree.base}?`,
      notes: [
        `The latest ${tree.base} was just read from GitHub. Its ${plural(plan.behind, 'new commit')} ${plan.behind === 1 ? 'is' : 'are'} merged in without conflicts, then the branch is pushed, so the pull request is updated too.`,
        ...(plan.unpulled > 0 ? [`${plural(plan.unpulled, 'commit')} on GitHub that you do not have ${plan.unpulled === 1 ? 'comes' : 'come'} along.`] : []),
      ],
      warnings: plan.unpushed > 0 ? [`${plural(plan.unpushed, 'commit')} of yours not on GitHub yet ${plan.unpushed === 1 ? 'is' : 'are'} pushed as well.`] : [],
      confirm: 'Update and push',
      from: plan.head, to: plan.onto, remote: plan.remote,
    }
  })
}

async function pushQuestion($: EngineInterface, tree: Worktree): Promise<Partial<Job>> {
  const plan = await planPush(runner($), tree)

  return {
    title: plan.replaced > 0 ? `Replace ${tree.branch} on GitHub?` : `Push ${tree.branch} to GitHub?`,
    notes: [
      plan.remote === '' ? `The branch is new there, with ${plural(plan.commits, 'commit')}.` : `${plural(plan.commits, 'commit')} ${plan.commits === 1 ? 'goes' : 'go'} up.`,
      ...(plan.replaced > 0 ? [`${plural(plan.replaced, 'commit')} there ${plan.replaced === 1 ? 'is' : 'are'} replaced, as after a rebase.`] : []),
    ],
    warnings: plan.lost > 0 ? [`${plural(plan.lost, 'commit')} on GitHub ${plan.lost === 1 ? 'has' : 'have'} changes this branch does not have. They would be lost there, perhaps someone else's work.`] : [],
    confirm: plan.replaced > 0 ? 'Replace on GitHub' : 'Push',
    from: plan.head, to: plan.remote, replaced: plan.replaced,
  }
}

const askPush = ($: EngineInterface, tree: Worktree) => ask($, tree, 'push', () => pushQuestion($, tree))

/** Reads the worktree again after its files or branch changed. */
async function settle($: EngineInterface, path: string) {
  await remeasure($, one => one === path)
  await loadFiles($)
  await loadDiff($)
}

/** Runs `work` as the job of this worktree and says how it ended. */
async function carryOut($: EngineInterface, tree: Worktree, work: () => Promise<Partial<Job>>) {
  await update($, job, j => ({ ...j, tree: tree.path, step: 'working' as const, error: '', done: '' }))
  const ended: Partial<Job> = await work().catch(error => ({ error: message(error) }))
  await update($, job, () => ({ ...NO_JOB, tree: tree.path, ...ended }))
  lastActivity = await $.clock.now()
  await settle($, tree.path)
}

async function confirmJob($: EngineInterface, tree: Worktree) {
  const agreed = await read($, job)
  if (agreed.tree !== tree.path || agreed.step !== 'asking') return
  const run = runner($)
  await carryOut($, tree, async () => {
    if (agreed.kind === 'undo') {
      const states = await changeFiles(run, tree.path, agreed.from, agreed.to, agreed.files)

      return { done: 'Undone.', back: { kind: 'files', files: agreed.files, ...states } }
    }
    if (agreed.kind === 'discard') {
      const now = (await listFiles(run, tree, UNCOMMITTED)).filter(one => agreed.files.includes(one.path))
      if (now.length === 0) throw new Error('It has no changes any more')
      const states = await discard(run, tree.path, now)

      return { done: `Discarded the changes in ${agreed.files[0]}.`, back: { kind: 'files', files: now.flatMap(one => (one.from ? [one.from, one.path] : [one.path])), ...states } }
    }
    if (agreed.kind === 'trash') {
      const states = await trashPath(run, tree.path, agreed.from, agreed.files)
      await dropTabs($, tree.path, agreed.from)

      return { done: `Moved ${agreed.from} to the Trash.`, back: states ? { kind: 'files', files: agreed.files, ...states } : null }
    }
    if (agreed.kind === 'replace') return await replaceAgreed($, tree, agreed)
    if (agreed.kind === 'rebase') {
      const now = await rebase(run, tree.path, agreed.from, agreed.to)

      return { done: `Rebased onto ${tree.base}. The branch was at ${agreed.from.slice(0, 9)}.`, back: { kind: 'head', from: now, to: agreed.from, files: [] } }
    }
    if (agreed.kind === 'update') {
      const now = await updateBranch(run, tree, agreed.from, agreed.to, agreed.remote)
      try {
        await push(run, tree, { head: now, remote: agreed.remote, replaced: 0 })
      } catch (error) {
        return {
          done: `Merged ${tree.base} into ${tree.branch} here.`, error: `Not pushed: ${message(error)}`,
          back: { kind: 'head', from: now, to: agreed.from, files: [] },
        }
      }

      return { done: `Updated ${tree.branch} with ${tree.base} and pushed it.` }
    }
    await push(run, tree, { head: agreed.from, remote: agreed.to, replaced: agreed.replaced })

    return { done: `Pushed ${tree.branch}.` }
  })
}

async function takeBack($: EngineInterface, tree: Worktree) {
  const { back, tree: path, step } = await read($, job)
  if (!back || path !== tree.path || step !== 'none') return
  const run = runner($)
  await carryOut($, tree, async () => {
    try {
      if (back.kind === 'head') await resetTo(run, tree.path, back.from, back.to)
      else await changeFiles(run, tree.path, back.from, back.to, back.files)
    } catch (error) {
      // Still there to try again once what is in the way is gone.
      return { error: `Could not put it back: ${message(error)}`, back }
    }

    return { done: 'Put back as it was.' }
  })
}

const toggleLeft = ($: EngineInterface, tree: string, paths: string[], isLeft: boolean) =>
  update($, draft, now => {
    const left = now.tree === tree ? now.left : []

    return { tree, left: isLeft ? [...new Set([...left, ...paths])] : left.filter(path => !paths.includes(path)) }
  })

/** Commits the ticked files of those on the screen, so one that appeared just now is not taken along unseen. */
async function commitTicked($: EngineInterface, tree: Worktree, isPushed: boolean) {
  if (isAtWork(await read($, job))) return
  const text = (typed.get(`commit:${tree.path}`) ?? '').trim()
  if (text === '') return void $.ui.toast('Write a commit message first.')
  const now = await read($, draft)
  const left = now.tree === tree.path ? now.left : []
  const f = await read($, files)
  if (f.key !== filesKey(await read($, view))) return
  const picked = f.list.filter(one => !left.includes(one.path))
  if (picked.length === 0) return void $.ui.toast('Tick a file first.')
  const run = runner($)
  await carryOut($, tree, async () => {
    const at = await commitFiles(run, tree.path, picked, text)
    typed.delete(`commit:${tree.path}`)
    const done = `Committed ${plural(picked.length, 'file')} as ${at}.`
    if (!isPushed) return { done }
    try {
      const asked = await pushQuestion($, tree)
      // Replacing what is on GitHub is more than was asked for.
      if ((asked.replaced ?? 0) > 0) return { ...asked, kind: 'push', step: 'asking', done }
      await push(run, tree, { head: asked.from!, remote: asked.to!, replaced: 0 })
    } catch (error) {
      return { done, error: `Not pushed: ${message(error)}` }
    }

    return { done: `${done.slice(0, -1)} and pushed.` }
  })
}

async function checkClashes($: EngineInterface, tree: Worktree, others: string[]) {
  if ((await read($, clashes)).isLoading) return
  await update($, clashes, () => ({ tree: tree.path, isLoading: true, found: {} }))
  const run = runner($)
  const answers = await pool(others, 4, other =>
    conflicts(run, tree.path, other).then(
      list => [other, { files: list, error: '' }] as const,
      error => [other, { files: [] as string[], error: message(error) }] as const,
    ))
  await update($, clashes, c => (c.tree === tree.path ? { ...c, isLoading: false, found: Object.fromEntries(answers) } : c))
}

/** Up to five names, and how many more. */
const someOf = (names: string[]) => names.slice(0, 5).join(', ') + (names.length > 5 ? ` and ${names.length - 5} more` : '')

async function pickLine($: EngineInterface, at: number) {
  // The first press begins the lines, the next ends them, and one after that begins anew.
  await update($, picking, p => (p.first < 0 || p.first !== p.last || at === p.first ? { ...p, first: at, last: at } : { ...p, last: at }))
}

async function addComment($: EngineInterface, tree: Worktree) {
  const p = await read($, picking)
  const text = (typed.get('comment') ?? '').trim()
  if (p.first < 0) return void $.ui.toast('Press the line it is about first.')
  if (text === '') return void $.ui.toast('Write the comment first.')
  typed.delete('comment')
  const about = commentOn(linesOf(p.source), p.first, p.last)
  await update($, comments, all => [
    ...all,
    { id: Math.max(0, ...all.map(one => one.id)) + 1, tree: tree.path, branch: treeLabel(tree), path: p.path, text, ...about },
  ])
  await update($, picking, () => NO_PICKING)
}

/** Puts the worktree's comments in the message box; the person sends them. */
async function sendComments($: EngineInterface, tree: string) {
  const own = (await read($, comments)).filter(one => one.tree === tree)
  if (own.length === 0) return
  const { isFilled } = await $.prompt.fill({ text: writeUp(own), mode: 'append' })
  if (!isFilled) return void $.ui.toast('The message box could not take the comments.')
  await update($, comments, all => all.filter(one => !own.some(each => each.id === one.id)))
  $.ui.toast('The comments are in your message box.')
}

let cutBefore = new Map<string, string[]>()
/** The parts of a hunk, kept while it is on screen: a pane is drawn anew with every scroll. */
function cutHunk(source: string, path: string, isSplit: boolean) {
  const key = `${isSplit}\n${path}\n${source}`
  const parts = cutBefore.get(key) ?? partsOf(source, path, isSplit)
  cutBefore.delete(key)
  cutBefore.set(key, parts)
  if (cutBefore.size > 60) cutBefore = new Map([...cutBefore].slice(-40))

  return parts
}

/** The line, as the file is now, where a hunk's change begins. */
function firstChange(source: string) {
  const lines = linesOf(source)

  return Math.max(1, (lines.find(line => line.sign !== ' ') ?? lines[0])?.new ?? 1)
}

/** A hunk's lines as they are now, or as they were when all of them are gone. */
function codeIn(source: string) {
  const lines = linesOf(source)
  const now = lines.filter(line => line.sign !== '-')

  return (now.length > 0 ? now : lines).map(line => line.text).join('\n')
}

/** What each part of a stretch of code is drawn from in the desktop app. */
function codeParts(source: string, path: string, shown: Theme, isSplit: boolean, isPlain = false): CodeProps[] {
  const parts = cutHunk(source, path, isSplit)
  const last = linesOf(parts.at(-1) ?? '').at(-1)
  const digits = Math.max(3, String(Math.max(last?.old ?? 0, last?.new ?? 0)).length)

  return parts.map((part, i) => ({
    path, source: part, isSplit, isPlain, isFirst: i === 0, hasKeys: !isPlain, digits, ...paintOf(shown),
  }))
}

async function turnSplit($: EngineInterface) {
  const next = !(await read($, isSplit))
  await update($, isSplit, () => next)
  await $.store.set(SPLIT_KEY, next)
}

const setupKey = (main: string) => `setup:${main}`

async function startCreation($: EngineInterface) {
  const { trees } = await read($, overview)
  const main = trees.find(one => one.isMain)
  if (!main) return
  const run = runner($)
  const [base, kept] = await Promise.all([readDefaultBranch(run), $.store.get(setupKey(main.path))])
  typed.delete('new-branch')
  typed.set('new-setup', typeof kept === 'string' ? kept : await setupFor(run, main.path).catch(() => ''))
  await update($, creation, c => (c.doing === '' ? { ...NO_CREATION, isOn: true, base } : c))
}

async function create($: EngineInterface) {
  const form = await read($, creation)
  const { trees } = await read($, overview)
  const main = trees.find(one => one.isMain)
  if (!form.isOn || form.doing !== '' || !main) return
  const run = runner($)
  const setup = (typed.get('new-setup') ?? '').trim()
  const say = (doing: string) => update($, creation, c => ({ ...c, doing, error: '' }))
  await say('Making the worktree…')
  let made = ''
  try {
    const branch = await resolveBranch(run, main.path, typed.get('new-branch') ?? '', form.isNew)
    const path = await folderFor(run, main.path, trees.map(one => one.path), branch)
    if (path === '') throw new Error('The branch name has no letters a folder could be named by')
    await addWorktree(run, main.path, path, branch, form.base, form.isNew)
    made = `Made ${branch} in ${path}.`
    if (form.hasEnv) {
      const copied = await copyEnv(run, main.path, path)
      if (copied.length > 0) made += ` Copied ${copied.join(', ')}.`
    }
    await remeasure($, one => one === path)
    await $.store.set(setupKey(main.path), setup)
    if (setup !== '') {
      await say(`Running ${setup}…`)
      await runSetup(run, path, setup)
      made += ` Ran ${setup}.`
    }
    await update($, creation, () => ({ ...NO_CREATION, done: made }))
  } catch (error) {
    // Once it is made, only the setup is left to look at.
    await update($, creation, c => (made === '' ? { ...c, doing: '', error: message(error) } : { ...NO_CREATION, done: made, error: message(error) }))
  }
}

/** Picks the worktrees whose pull request is over and asks about deleting them. */
async function cleanUp($: EngineInterface, paths: string[]) {
  if ((await read($, removal)).step === 'deleting' || isBusy(await read($, bulk))) return
  await update($, removal, () => NO_REMOVAL)
  await update($, bulk, () => ({ ...NO_BULK, isOn: true, picked: paths }))
  await askBulk($)
}

/** Opens the file named, or the Explorer with the search when several fit. */
async function quickOpen($: EngineInterface, query: string) {
  if ((await read($, overview)).trees.length === 0) await loadOverview($)
  const { trees } = await read($, overview)
  const v = await read($, view)
  const tree = trees.find(one => one.path === v.tree) ?? trees.find(one => one.isActive) ?? trees[0]
  if (!tree) return 'There is no worktree to look in.'
  const rows = findFiles(await listPaths(runner($), tree.path), [], query)
  const wanted = query.toLowerCase()
  const named = rows.filter(row => row.path.toLowerCase() === wanted || row.name.toLowerCase() === wanted || row.name.toLowerCase().replace(/\.[^.]+$/, '') === wanted)
  const only = named.length === 1 ? named[0] : rows.length === 1 ? rows[0] : undefined
  if (only) {
    await openFile($, tree, only.path, '')

    return `Opened ${only.path}.`
  }
  if (rows.length === 0) return `No file in ${treeLabel(tree)} is named like “${query}”.`
  await show($, { tree: tree.path, scope: 'explore', filter: '' })
  await lookForText($, tree.path, () => ({ query }))
  await bringUp($)

  return `${plural(rows.length, 'file')} fit “${query}”; pick one in the Explorer.`
}

async function mention($: EngineInterface, path: string) {
  const { isFilled } = await $.prompt.fill({ text: `@${path} `, mode: 'append' })
  if (!isFilled) $.ui.toast('The message box could not take the file.')
}

async function showChanges($: EngineInterface, tree: string, file: string) {
  await show($, { tree, scope: 'all', filter: '' })
  await toggleFile($, file)
  await bringUp($)
}

async function showInTree($: EngineInterface, tree: string, path: string) {
  await lookAround($, tree, b => ({ query: '', open: [...new Set([...b.open, ...foldersOver(path)])] }))
  await show($, { tree, scope: 'explore', filter: '' })
  await bringUp($)
}

/** `line` picks the page that shows it, for when the pages are cut anew. */
async function loadDiff($: EngineInterface, line?: number) {
  const v = await read($, view)
  const tree = await currentTree($, v)
  const file = (await read($, files)).list.find(one => one.path === v.file)
  const span = tree && (await spanOf($, tree, v))
  if (!tree || !file || !span) return
  const key = diffKey(v)
  if ((await read($, diff)).key !== key) {
    await update($, diff, () => ({ key, hunks: [], page: 0, pages: 0, note: '', hidesLines: false, isLoading: true }))
  }
  const answer = await readDiff(runner($), tree, span, file).catch(message)
  // An arrow may have been pressed while git was reading.
  const loaded = cutDiff(answer, key, await read($, view), line)
  if (line !== undefined && loaded.page !== v.diffPage) {
    await update($, view, now => (diffKey(now) === key ? { ...now, diffPage: loaded.page } : now))
    loaded.key = diffKey({ ...v, diffPage: loaded.page })
  }
  const now = await read($, diff)
  if (now.key === key && !isSame(now, loaded)) await update($, diff, d => (d.key === key ? loaded : d))
  // The code is drawn in VS Code's theme.
  await loadTheme($).catch(() => undefined)
}

/** What of a file's diff the view shows. */
function cutDiff(answer: Awaited<ReturnType<typeof readDiff>> | string, key: string, { revealed, isWhole, diffPage }: View, line?: number): FileDiff {
  const shown = isWhole ? [{ from: 0, to: Infinity }] : revealed
  const focused = typeof answer === 'string' ? undefined : focus(answer.whole, answer.usual, shown)
  const { pages: texts, note } = focused ? paginate(focused.diff) : { pages: [], note: String(answer) }
  const pages = findGaps(texts, focused?.lastLine ?? 0)
  // The file may have shrunk since the page was picked.
  const wanted = line === undefined ? diffPage : pages.findLastIndex(hunks => (linesOf(hunks[0]!.text)[0]?.new ?? 0) <= line)
  const page = Math.max(0, Math.min(wanted, pages.length - 1))

  return { key, hunks: pages[page] ?? [], page, pages: pages.length, note, hidesLines: pages.some(hunks => hunks.some(one => one.above || one.below)), isLoading: false }
}

async function show($: EngineInterface, change: Partial<View>) {
  lastActivity = await $.clock.now()
  await update($, removal, r => (r.step === 'deleting' ? r : NO_REMOVAL))
  await update($, bulk, b => (isBusy(b) ? b : NO_BULK))
  const { tree: before } = await read($, view)
  if (change.tree !== undefined && change.tree !== before) {
    await update($, job, j => (isAtWork(j) ? j : NO_JOB))
    await update($, clashes, () => NO_CLASHES)
    await update($, creation, c => (c.doing === '' ? NO_CREATION : c))
  }
  await stopStepping($)
  await update($, picking, () => NO_PICKING)
  await update($, view, v => ({ ...v, step: '', file: '', listPage: 0, diffPage: 0, isWhole: false, revealed: [], ...change }))
  await loadFiles($)
  const opened = change.tree ? await currentTree($, await read($, view)) : undefined
  if (!opened || opened.path !== change.tree || opened.path === before) return
  const others = sharedFiles((await read($, overview)).trees, opened).map(one => one.tree.path)
  if (others.length > 0) void checkClashes($, opened, others).catch(ignoreUnload)
}

async function toggleFile($: EngineInterface, path: string) {
  lastActivity = await $.clock.now()
  await stopStepping($)
  await update($, picking, () => NO_PICKING)
  await update($, view, v => ({ ...v, file: v.file === path ? '' : path, diffPage: 0, isWhole: false, revealed: [] }))
  await loadDiff($)
}

const filesFitting = (list: FileChange[], filter: string) => {
  const wanted = filter.trim().toLowerCase()

  return list.filter(one => one.path.toLowerCase().includes(wanted))
}

let lastStep = 0
let steppedAt = -Infinity
/** A press this soon after another is a key held down, which passes files without reading them. */
const HELD_MS = 90
/** Diffs read already, by `diffKey`, the latest last: those next to the open file open without waiting for git. */
const ready = new Map<string, FileDiff>()
const READY_KEPT = 24

/** The view with the file open anew, as a step or a press on its row opens it. */
const viewOf = (v: View, path: string): View => ({ ...v, file: path, diffPage: 0, isWhole: false, revealed: [] })

async function stopStepping($: EngineInterface) {
  lastStep++
  if ((await read($, aim)).path !== '') await update($, aim, () => NO_AIM)
}

/** Reads a file's diff without showing it. */
async function readAhead($: EngineInterface, v: View): Promise<FileDiff | undefined> {
  const tree = await currentTree($, v)
  const file = (await read($, files)).list.find(one => one.path === v.file)
  const span = tree && (await spanOf($, tree, v))
  if (!tree || !file || !span) return undefined
  const key = diffKey(v)
  const answered = cutDiff(await readDiff(runner($), tree, span, file).catch(message), key, v)
  ready.delete(key)
  ready.set(key, answered)
  for (const old of [...ready.keys()].slice(0, Math.max(0, ready.size - READY_KEPT))) ready.delete(old)

  return answered
}

/**
 * Opens the file so many places on in the list, stopping at its ends. The bar goes ahead at
 * once; the file on screen stays until the next one is read, so nothing blinks between them
 * and the code clicked on keeps the keys.
 */
async function stepFile($: EngineInterface, by: number, isKey = false) {
  if (by === 0) return
  const at = await $.clock.now()
  const isHeld = isKey && at - steppedAt < HELD_MS
  steppedAt = at
  lastActivity = at
  const { list, key } = await read($, files)
  const v = await read($, view)
  const fitting = filesFitting(list, v.filter)
  if (key !== filesKey(v) || fitting.length === 0) return
  let to = ''
  await update($, aim, now => {
    const from = fitting.findIndex(one => one.path === (now.key === key ? now.path : v.file))
    const start = from >= 0 ? from : by > 0 ? -1 : fitting.length
    to = fitting[Math.max(0, Math.min(fitting.length - 1, start + by))]!.path

    return { key, path: to }
  })
  const mine = ++lastStep
  const wanted = viewOf(v, to)
  const wantedKey = diffKey(wanted)
  if (to !== v.file) {
    const known = ready.get(wantedKey)
    if (!known) {
      // Only the file a held key stops at is read.
      if (isHeld) await $.clock.sleep(HELD_MS)
      if (mine !== lastStep) return
      await readAhead($, wanted)
      if (mine !== lastStep) return
    }
    const index = fitting.findIndex(one => one.path === to)
    await update($, picking, () => NO_PICKING)
    await update($, view, now => ({ ...viewOf(now, to), listPage: Math.floor(index / FILES_SHOWN) }))
    const next = ready.get(wantedKey)
    if (next) await update($, diff, () => next)
    await $.ui.scroll({ in: PANE, to: { key: 'file-list' }, block: 'nearest' }).catch(() => undefined)
    if (mine !== lastStep) return
    await update($, aim, () => NO_AIM)
    // What was read ahead may have changed since; this also reads the theme the first time.
    await loadDiff($)
  } else await update($, aim, () => NO_AIM)
  void readNear($, fitting, v, to, Math.sign(by), mine).catch(ignoreUnload)
}

/** Reads the next two files that way and the one before, once the person has stopped at this one. */
async function readNear($: EngineInterface, fitting: FileChange[], v: View, path: string, way: number, mine: number) {
  await $.clock.sleep(HELD_MS)
  const index = fitting.findIndex(one => one.path === path)
  for (const near of [index + way, index + 2 * way, index - way]) {
    const file = fitting[near]
    if (mine !== lastStep) return
    if (file && !ready.has(diffKey(viewOf(v, file.path)))) await readAhead($, viewOf(v, file.path))
  }
}

let owedRows = 0
let isScrolling = false
/** The first row the pane shows, as last drawn. */
let paneOffset = 0
/**
 * Moves the pane by rows. The engine scrolls only to a Button drawn, so the pane draws
 * unseen ones around where it stands (`marksAround`) and this asks for one of them.
 * One move at a time: what is pressed meanwhile is added up.
 */
async function scrollRows($: EngineInterface, rows: number) {
  owedRows += rows
  if (isScrolling) return
  isScrolling = true
  try {
    if (!(await read($, isMarked))) {
      await update($, isMarked, () => true)
      await $.clock.sleep(60)
    }
    while (owedRows !== 0) {
      const from = paneOffset
      const to = markFor(from, owedRows)
      owedRows = 0
      if (to === from) continue
      const { deny } = await $.ui.scroll({ in: PANE, to: { key: `mark:${to}` }, block: 'start' })
      if (deny !== undefined) break
      // The next move counts from where this one landed, which the next drawing tells; at the end nothing moves.
      for (let i = 0; i < 6 && paneOffset === from; i++) await $.clock.sleep(15)
    }
  } finally {
    owedRows = 0
    isScrolling = false
  }
}

/** What the bar and each block of code have told so far, by their keys. */
const heardSteps = new Map<string, BrowserPost>()
/** The block of code the arrow keys were last pressed in: drawn for every file, or the keys would go with it. */
let keeper = ''
function hearBrowser($: EngineInterface, element: string, told: BrowserPost) {
  const last = heardSteps.get(element)
  const before = last?.born === told.born ? last : { moved: 0, scrolled: 0 }
  heardSteps.set(element, told)
  keeper = element === 'browser' ? '' : element
  const rows = (told.scrolled - before.scrolled) * SCROLL_ROWS

  return Promise.all([stepFile($, told.moved - before.moved, true), ...(rows === 0 ? [] : [scrollRows($, rows)])])
}

async function turnDiff($: EngineInterface, diffPage: number) {
  await update($, view, v => ({ ...v, diffPage }))
  await loadDiff($)
}

async function reveal($: EngineInterface, range: LineRange) {
  lastActivity = await $.clock.now()
  await update($, view, v => ({ ...v, revealed: [...v.revealed, range] }))
  await loadDiff($)
}

/** Shows the open file in full, or only near its changes again, keeping to the part that was on screen. */
async function turnWhole($: EngineInterface) {
  lastActivity = await $.clock.now()
  const lines = (await read($, diff)).hunks.flatMap(hunk => linesOf(hunk.text))
  await update($, view, v => ({ ...v, isWhole: !v.isWhole, revealed: [] }))
  await loadDiff($, (lines.find(one => one.sign !== ' ') ?? lines[0])?.new ?? 0)
}

async function refresh($: EngineInterface, isForced: boolean) {
  const reload = async () => {
    await loadOverview($)
    await loadFiles($)
    await loadDiff($)
  }
  const isWide = (await $.store.get(SPLIT_KEY)) === true
  if (isWide !== (await read($, isSplit))) await update($, isSplit, () => isWide)
  // What is on disk first, then again once the remote has answered.
  await Promise.all([reload(), sync($, isForced)])
  await reload()
}

/** Each step reports its own failure, so what is left is the mod unloading half way. */
const ignoreUnload = () => {}

function startRefresh($: EngineInterface, isForced: boolean) {
  void refresh($, isForced).catch(ignoreUnload)
}

/** Measures the wanted worktrees again and follows ones added or removed. */
async function remeasure($: EngineInterface, isWanted: (path: string, index: number, count: number) => boolean) {
  const run = runner($)
  const { trees: before, pulls, infos } = await read($, overview)
  const [found, defaultBranch] = await Promise.all([listTrees(run), readDefaultBranch(run)])
  const listed = await putActiveFirst($, found)
  const trees = await pool(listed, 4, async (tree, i) => {
    const known = before.find(one => one.path === tree.path)
    const isKnown = known !== undefined && known.branch === tree.branch

    return isKnown && !isWanted(tree.path, i, listed.length) ? { ...known, ...tree } : measure(run, tree, pulls, defaultBranch, infos)
  })
  const now = await read($, overview)
  if (isSame(now.trees, trees)) return
  lastActivity = await $.clock.now()
  await update($, overview, o => ({ ...o, trees }))
}

async function tick($: EngineInterface) {
  if (isTicking) return
  isTicking = true
  try {
    const panes = await $.ui.panes()
    const pane = panes.find(one => one.id === PANE)
    const filePane = panes.find(one => one.id === FILE_PANE)
    if (filePane?.isShown) {
      await loadReading($)
    }
    if (filePane?.isShown || pane?.isShown) {
      await dressApp($).catch(() => undefined)
      await loadTheme($).catch(() => undefined)
    }
    if (!pane && !filePane) {
      timer?.cancel()
      timer = undefined

      return
    }
    if (!pane) return
    if (pane.isShown && hasNewWork) await record(() => saveMessage($))
    const o = await read($, overview)
    if (!pane.isShown || o.isLoading || o.isSyncing || o.syncedAt === 0) return
    if ((await read($, removal)).step === 'deleting' || (await read($, bulk)).step === 'deleting') return
    if ((await read($, job)).step === 'working') return
    const now = await $.clock.now()
    if (now - lastActivity > QUIET_AFTER_MS && now - lastLook < QUIET_MS) return
    lastLook = now
    if (now - o.syncedAt > SYNC_MS) return await refresh($, false)

    const v = await read($, view)
    if (v.tree !== '') {
      await remeasure($, path => path === v.tree)
      await loadFiles($)
      await loadDiff($)
    } else {
      const from = nextTree
      nextTree += TREES_PER_TICK
      await remeasure($, (_, i, count) => i === 0 || (i - (from % count) + count) % count < TREES_PER_TICK)
    }
  } catch (error) {
    await update($, overview, o => ({ ...o, error: message(error) }))
  } finally {
    isTicking = false
  }
}

function goLive($: EngineInterface) {
  timer ??= $.clock.every(LIVE_MS, () => void tick($).catch(ignoreUnload))
}

const canDelete = (tree: Worktree) => !tree.isMain && !tree.isCurrent && !tree.isLocked

/**
 * Deletes the worktree and its branch unless that would lose something other
 * than what was agreed: another session may have worked there since the question
 * was drawn. `changed` is the new cost then, with nothing deleted.
 */
async function removeAsAgreed($: EngineInterface, tree: Worktree, agreed: Omit<Cost, 'path'>) {
  const run = runner($)
  const cost = await checkRemoval(run, tree)
  const isAgreed =
    cost.uncommitted === agreed.uncommitted && cost.commits === agreed.commits && cost.branch === agreed.branch
  if (!isAgreed) return { changed: cost, branchAt: '', branchError: '' }
  const main = (await read($, overview)).trees.find(one => one.isMain)
  if (!main) throw new Error('The main checkout was not found')
  await removeWorktree(run, main.path, tree.path, cost.uncommitted > 0)
  await update($, overview, o => ({ ...o, trees: o.trees.filter(one => one.path !== tree.path) }))
  if (cost.branch === '') return { changed: undefined, branchAt: '', branchError: '' }

  return deleteBranch(run, main.path, cost.branch).then(
    branchAt => ({ changed: undefined, branchAt, branchError: '' }),
    error => ({ changed: undefined, branchAt: '', branchError: message(error) }),
  )
}

async function toggleLock($: EngineInterface, tree: Worktree) {
  const isLocked = !tree.isLocked
  const error = await setLock(runner($), tree.path, isLocked).then(() => '', message)
  // Also withdraws a delete question that was open for it.
  await update($, removal, r =>
    r.step === 'deleting' ? r : error === '' ? NO_REMOVAL : { ...NO_REMOVAL, path: tree.path, error },
  )
  if (error !== '') return
  await update($, overview, o => ({
    ...o, trees: o.trees.map(one => (one.path === tree.path ? { ...one, isLocked, lockReason: '' } : one)),
  }))
}

async function askRemoval($: EngineInterface, tree: Worktree) {
  if (!canDelete(tree) || (await read($, removal)).step === 'deleting') return
  const inside = worktreesInside((await read($, overview)).trees, tree.path)
  if (inside.length > 0) {
    await update($, removal, () => ({ ...NO_REMOVAL, path: tree.path, error: insideMessage(inside) }))

    return
  }
  await update($, removal, () => ({ ...NO_REMOVAL, path: tree.path, step: 'checking' as const }))
  const found = await checkRemoval(runner($), tree).then(
    cost => ({ ...cost, step: 'asking' as const }),
    error => ({ step: 'none' as const, error: message(error) }),
  )
  await update($, removal, r => (r.path === tree.path && r.step === 'checking' ? { ...r, ...found } : r))
}

async function confirmRemoval($: EngineInterface, tree: Worktree) {
  const asked = await read($, removal)
  if (asked.path !== tree.path || asked.step !== 'asking' || !canDelete(tree)) return
  await update($, removal, r => ({ ...r, step: 'deleting' as const, error: '' }))
  let done = `Deleted the worktree ${tree.name}.`
  let branchError = ''
  try {
    const result = await removeAsAgreed($, tree, asked)
    if (result.changed) {
      const cost = result.changed
      const error = 'This worktree changed while you were deciding. Check it again.'
      await update($, removal, r => ({ ...r, ...cost, step: 'asking' as const, error }))

      return
    }
    if (result.branchAt !== '') {
      done = `Deleted the worktree ${tree.name} and its branch ${asked.branch}, which was at ${result.branchAt}.`
    }
    if (result.branchError !== '') branchError = `The branch ${asked.branch} is still there: ${result.branchError}`
  } catch (error) {
    await update($, removal, r => ({ ...r, step: 'none' as const, error: message(error) }))

    return
  }
  await update($, view, v => (v.tree === tree.path ? { ...v, tree: '', file: '', filter: '', listPage: 0, diffPage: 0, isWhole: false, revealed: [] } : v))
  await update($, removal, () => ({ ...NO_REMOVAL, done, error: branchError }))
}

const treeLabel = (tree: Worktree) => tree.branch || `${tree.name} (detached)`
const isCostly = (cost: Cost) => cost.uncommitted > 0 || cost.commits > 0 || cost.usedBy.length > 0
const isBusy = (b: Bulk) => b.step === 'checking' || b.step === 'deleting'

/** ` and lose 2 files and 1 commit`, for a button; empty when nothing is lost. */
function loseLabel(uncommitted: number, commits: number) {
  const lost = [
    ...(uncommitted > 0 ? [plural(uncommitted, 'file')] : []),
    ...(commits > 0 ? [plural(commits, 'commit')] : []),
  ]

  return lost.length > 0 ? ` and lose ${lost.join(' and ')}` : ''
}

async function selectMany($: EngineInterface, isOn: boolean) {
  await update($, removal, r => (r.step === 'deleting' ? r : NO_REMOVAL))
  await update($, bulk, b => (isBusy(b) ? b : { ...NO_BULK, isOn }))
}

/** A question already asked was about other worktrees, so it is withdrawn. */
async function pick($: EngineInterface, change: (picked: string[]) => string[]) {
  await update($, bulk, b => (isBusy(b) ? b : { ...NO_BULK, isOn: true, picked: change(b.picked) }))
}

async function askBulk($: EngineInterface) {
  const { picked, step } = await read($, bulk)
  if (step !== 'none') return
  const all = (await read($, overview)).trees
  const trees = all.filter(tree => canDelete(tree) && picked.includes(tree.path))
  if (trees.length === 0) return
  await update($, bulk, b => ({ ...b, step: 'checking' as const, problems: [], done: '' }))
  const problems: string[] = []
  const found = await pool(trees, 4, async tree => {
    try {
      const left = worktreesInside(all, tree.path).filter(one => !trees.includes(one))
      if (left.length > 0) throw new Error(insideMessage(left))

      return { ...(await checkRemoval(runner($), tree)), path: tree.path }
    } catch (error) {
      problems.push(`${treeLabel(tree)}: ${message(error)}`)

      return undefined
    }
  })
  const costs = found.filter(cost => cost !== undefined)
  await update($, bulk, b => ({
    ...b, costs, problems, picked: costs.map(cost => cost.path), step: costs.length > 0 ? ('asking' as const) : ('none' as const),
  }))
}

/** Deletes one after another; one that fails or has changed is kept and said so. */
async function confirmBulk($: EngineInterface) {
  const { costs, step } = await read($, bulk)
  if (step !== 'asking') return
  await update($, bulk, b => ({ ...b, step: 'deleting' as const, progress: 0, problems: [] }))
  const problems: string[] = []
  const kept: string[] = []
  let removed = 0
  let branches = 0
  // Where a branch was is the way back to commits nothing else holds.
  const lostAt: string[] = []
  // Longest path first, so a worktree inside another goes before the outer one.
  for (const cost of [...costs].sort((a, b) => b.path.length - a.path.length)) {
    const tree = (await read($, overview)).trees.find(one => one.path === cost.path)
    if (tree && canDelete(tree)) {
      let problem = ''
      try {
        const { changed, branchAt, branchError } = await removeAsAgreed($, tree, cost)
        if (changed) problem = 'changed while you were deciding, so it was kept'
        if (branchAt !== '') branches += 1
        if (branchAt !== '' && cost.commits > 0) lostAt.push(`${cost.branch} was at ${branchAt}.`)
        if (branchError !== '') problems.push(`The branch ${cost.branch} is still there: ${branchError}`)
      } catch (error) {
        problem = message(error)
      }
      if (problem === '') removed += 1
      else {
        kept.push(tree.path)
        problems.push(`${treeLabel(tree)}: ${problem}`)
      }
    }
    await update($, bulk, b => ({ ...b, progress: b.progress + 1 }))
  }
  const what = [plural(removed, 'worktree'), ...(branches > 0 ? [branches === 1 ? '1 branch' : `${branches} branches`] : [])]
  const done = removed > 0 ? [`Deleted ${what.join(' and ')}.`, ...lostAt].join(' ') : ''
  await update($, bulk, () => ({ ...NO_BULK, isOn: kept.length > 0, picked: kept, done, problems }))
}

/** Puts the pane in the app's sidebar, beside Browser and Terminal, unless the person closed it. */
async function openInSidebar($: EngineInterface) {
  if ((await $.store.get(IS_WANTED)) === false) return
  if ((await $.ui.panes()).some(pane => pane.id === PANE)) return
  if ((await $.session.repo()) === null) return
  await $.ui.open({ id: PANE, title: TITLE })
  goLive($)
}

/**
 * Opens the pane because the person asked. The app only brings a pane to the
 * front when it arrives, so one already open, perhaps behind Terminal, is closed
 * first; the wait lets the app see it gone.
 */
async function bringUp($: EngineInterface) {
  if ((await $.ui.panes()).some(pane => pane.id === PANE)) {
    await $.ui.close({ id: PANE })
    await $.clock.sleep(REOPEN_MS)
  }
  const { isPlaced } = await $.ui.open({ id: PANE, title: TITLE })
  if (!isPlaced) return false
  await $.store.set(IS_WANTED, true)
  goLive($)
  startRefresh($, false)

  return true
}

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`

const KINDS: Record<ChangeKind, { name: string; color: string }> = {
  A: { name: 'added', color: 'success' },
  U: { name: 'untracked', color: 'success' },
  M: { name: 'modified', color: 'warning' },
  D: { name: 'deleted', color: 'error' },
  R: { name: 'renamed', color: 'suggestion' },
}

/** `app/Foo.php` → `['app', 'Foo.php']`. */
const splitPath = (path: string) => {
  const at = path.lastIndexOf('/')

  return at < 0 ? ['', path] : [path.slice(0, at), path.slice(at + 1)]
}

/** Cells for `+123`; 0 when the count is not drawn. */
const countCells = (n: number) => (n > 0 ? String(n).length + 1 : 0)

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    const command = {
      name: COMMAND,
      description: 'Show the changes in every git worktree, or open a file: /studio <file name>',
      // It only opens a pane, so it need not wait for a running turn.
      immediate: true as const,
    }
    // A short name another command holds refuses the whole registration.
    await $.command.register({ ...command, aliases: ['studio', 'wt'] })
      .catch(() => $.command.register({ ...command, aliases: ['wt'] }))
      .catch(() => $.command.register(command))
    // A reload leaves the pane up and stops its timer, and may stop a load half way.
    if ((await $.ui.panes()).some(pane => pane.id === PANE)) {
      await update($, overview, o => ({ ...o, isLoading: false, isSyncing: false }))
      await update($, removal, r => (r.step === 'checking' || r.step === 'deleting' ? NO_REMOVAL : r))
      await update($, bulk, b => (isBusy(b) ? NO_BULK : b))
      const cut = 'The mod was reloaded half way, so look at how far this got.'
      await update($, job, j => (isAtWork(j) ? { ...NO_JOB, tree: j.tree, error: j.step === 'working' ? cut : '' } : j))
      await update($, creation, c => (c.doing === '' ? c : { ...c, doing: '', error: cut }))
      goLive($)
    }
    if (e.surface === 'desktop') {
      await keepAppDressed($)
      await openInSidebar($)
    }

    return next(e)
  })

  // The app joins a session after it has started, when the session is first shown.
  on('session.attach', { surface: 'desktop' }, async ($, e, next) => {
    const attached = await next(e)
    await keepAppDressed($)
    await openInSidebar($)

    return attached
  })

  on('ui.close', { id: PANE }, async ($, e, next) => {
    const closed = await next(e)
    if (e.origin.kind === 'person') await $.store.set(IS_WANTED, false)

    return closed
  })

  // A message starts here, unless it was typed while a turn runs: that one starts
  // when it reaches the model, in the running turn or as the next one.
  on('prompt.submit', async ($, e, next) => {
    const entered = await next(e)
    if ('drop' in entered && entered.drop !== undefined) return entered
    if (!isFromPerson(e)) {
      // A background task belongs to the message that started it; the rest is nobody's here.
      const isOwnTask = e.origin.kind === 'task-notification' || /^\s*<task-notification\b/.test(e.text)
      if (!isOwnTask && e.turnId === undefined && !e.isMeta) {
        void record(async () => {
          await saveMessage($)
          current = undefined
        })
      }
    } else if (e.turnId === undefined) {
      waiting = waiting.filter(text => text !== e.text)
      void beginMessage($, e.text)
    } else waiting.push(e.text)

    return entered
  })

  on('session.append', async ($, e, next) => {
    if (e.agentId === undefined && waiting.length > 0 && e.message.name === 'queued_command') {
      arrive($, e.message.content.map(block => (block.type === 'text' ? block.text : '')).join('\n'))
    }

    return next(e)
  })

  on('turn.start', async ($, e, next) => {
    if (e.agentId === undefined) arrive($, e.text)

    return next(e)
  })

  on('turn.complete', async ($, e, next) => {
    const ended = await next(e)
    if (e.agentId === undefined) void record(() => saveMessage($))

    return ended
  })

  on('tool.call', async ($, e, next) => {
    if (isWriter(e.tool)) {
      // The files must not change before the snapshot of how they were is taken.
      await recording
      await noteWork($, e as unknown as Record<string, unknown>).catch(ignoreUnload)
    }
    const ran = await next(e)
    if (timer) lastActivity = await $.clock.now()

    return ran
  })

  on('command.run', { command: COMMAND }, async ($, e) => {
    const query = e.args.trim()
    if (query !== '') return { text: await quickOpen($, query).catch(message) }
    const isUp = await bringUp($)

    return { text: isUp ? 'Pane opened.' : 'No window is showing this session, so the pane could not open.' }
  })

  on('ui.render', { component: 'ContextMenu' }, async ($, e, next) => {
    if ((await $.session.repo()) === null) return next(e)
    const { Button } = $.ui.resolve(e)

    return <Button key="open-worktrees" label={TITLE} onPress={() => bringUp($)} />
  })

  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    paneOffset = e.props.scroll.offset
    const isScrolledByKey = e.surface === 'desktop' && (await read($, isMarked))
    const { Box, Button, Code, Input, Link, Select, Text } = $.ui.resolve(e)
    const o = await read($, overview)
    const v = await read($, view)
    const r = await read($, removal)
    const b = await read($, bulk)
    const tree = o.trees.find(one => one.path === v.tree)

    // A pane that opened by itself reads nothing until it is first looked at.
    if (o.syncedAt === 0 && !o.isLoading && !isFirstLoadAsked) {
      isFirstLoadAsked = true
      $.clock.after(0, () => startRefresh($, false))
    }

    const isDesktop = e.surface === 'desktop'
    const isWide = e.props.bodyColumns >= WIDE_CELLS
    const isRefreshing = o.isLoading || o.isSyncing
    // Says it is busy in its own place, so nothing below moves.
    const refreshButton = (
      <Button
        key="refresh"
        label={isRefreshing ? 'Refreshing…' : 'Refresh'}
        onPress={() => (isRefreshing ? undefined : startRefresh($, true))}
      />
    )
    // Only the desktop app draws code in a theme.
    const shownLook = await read($, lookPicked)
    const lookMenu = isDesktop && <Select key="look" value={shownLook} options={LOOKS} onSelect={picked => void pickLook($, picked).catch(ignoreUnload)} />
    // A row lights under the pointer. The clear border only rounds its corners;
    // the terminal would draw it, so it gets none of this.
    const rowFrame = (key: string) =>
      isDesktop
        ? {
            key,
            hover: { backgroundColor: LIT },
            borderStyle: 'round',
            borderColor: CLEAR,
            paddingX: 'md' as const,
            paddingY: 'sm' as const,
          }
        : {}
    /** `+12 -3` in two right-aligned columns, as wide as the widest count in `all`. */
    const countColumns = (all: Pick<FileChange, 'added' | 'removed'>[], size: 'footnote' | 'body') => {
      const addedCells = Math.max(0, ...all.map(one => countCells(one.added)))
      const removedCells = Math.max(0, ...all.map(one => countCells(one.removed)))
      const columns = Math.max(addedCells + removedCells + 1, 6)
      const draw = (added: number, removed: number) => (
        <Box flexShrink={0} gap={1} width={columns} justifyContent="flex-end">
          <Box width={addedCells} justifyContent="flex-end">
            <Text tabular size={size} color="success">
              {added > 0 ? `+${added}` : ''}
            </Text>
          </Box>
          <Box width={removedCells} justifyContent="flex-end">
            <Text tabular size={size} color="error">
              {removed > 0 ? `-${removed}` : ''}
            </Text>
          </Box>
        </Box>
      )

      return { columns, draw }
    }
    const pager = (key: string, label: string, page: number, pages: number, turn: (page: number) => unknown) => (
      <Box gap={1} alignItems="center">
        {page > 0 && <Button key={`${key}-back`} label="Previous" onPress={() => void turn(page - 1)} />}
        <Text dimColor>{label}</Text>
        {page < pages - 1 && <Button key={`${key}-next`} label="Next" onPress={() => void turn(page + 1)} />}
      </Box>
    )
    /** The hidden lines at one place: ↓ goes on from the hunk above, ↑ leads up to the one below. */
    const gapRow = (gap: LineRange, hasAbove: boolean, hasBelow: boolean) => {
      const count = gap.to - gap.from + 1
      const arrow = (sign: string, name: string, range: LineRange) => (
        <Button key={`reveal-${name}:${gap.from}`} label={`Show ${plural(range.to - range.from + 1, 'line')} ${name}`} onPress={() => reveal($, range)}>
          {sign}
        </Button>
      )

      return (
        <Box gap={1} alignItems="center">
          {count <= LINES_REVEALED ? (
            arrow('↕', 'hidden here', gap)
          ) : (
            <Box gap={1}>
              {hasAbove && arrow('↓', 'further down', { from: gap.from, to: gap.from + LINES_REVEALED - 1 })}
              {hasBelow && arrow('↑', 'further up', { from: gap.to - LINES_REVEALED + 1, to: gap.to })}
            </Box>
          )}
          <Text dimColor size="footnote">
            {plural(count, 'hidden line')}
          </Text>
        </Box>
      )
    }
    const isFirstRead = o.isLoading && o.trees.length === 0
    const hasNotice = o.error !== '' || o.pullsError !== '' || o.fetchError !== '' || o.infosError !== '' || isFirstRead
    const notices = hasNotice && (
      <Box flexDirection="column">
        {o.error !== '' && <Text color="error">{o.error}</Text>}
        {o.pullsError !== '' && (
          <Text color="warning">Could not read open PRs, so a PR's base may be missing: {o.pullsError}</Text>
        )}
        {o.fetchError !== '' && (
          <Text color="warning">Could not fetch, so a base may be out of date: {o.fetchError}</Text>
        )}
        {o.infosError !== '' && o.pullsError === '' && <Text color="warning">Could not read the checks of pull requests: {o.infosError}</Text>}
        {isFirstRead && <Text dimColor>Reading worktrees…</Text>}
      </Box>
    )

    const canRemove = (one: Worktree) => canDelete(one) && r.step !== 'deleting' && !b.isOn && !isBusy(b)
    const turn = await read($, menuTurn)
    /** One dropdown with all that can be done to a worktree. It names itself again after each pick. */
    const actionsMenu = (one: Worktree) => {
      if (b.isOn || isBusy(b) || r.step === 'deleting') return false
      const isAsked = r.path === one.path && r.step !== 'none'
      const rest = `actions-${turn}`

      return (
        <Select
          key={`actions:${one.path}`}
          value={rest}
          options={[
            { value: rest, label: 'Actions' },
            { value: 'code', label: 'Open in VS Code' },
            ...(one.pull || o.infos[one.branch] ? [{ value: 'pull', label: 'Open pull request' }] : []),
            // A worktree on no branch has no name to copy.
            ...(one.branch !== '' ? [{ value: 'branch', label: 'Copy branch name' }] : []),
            ...(one.branch !== '' && one.branch !== one.base ? [{ value: 'push', label: 'Push…' }] : []),
            // Always there for an open PR: the base is read anew, so the count here may be old.
            ...(one.pull ? [{ value: 'update', label: `Update from ${one.base}…` }] : []),
            ...(one.branch !== '' && one.branch !== one.base && !one.isDone && one.behind > 0 ? [{ value: 'rebase', label: `Rebase onto ${one.base}…` }] : []),
            ...(one.isMain ? [] : [{ value: 'lock', label: one.isLocked ? 'Unlock' : 'Lock' }]),
            ...(canRemove(one) && !isAsked ? [{ value: 'remove', label: 'Delete…' }] : []),
          ]}
          onSelect={(picked, press) => void act($, one, picked, press.surface)}
        />
      )
    }
    const lockNote = (one: Worktree) => (one.lockReason === '' ? 'locked' : `locked: ${one.lockReason}`)
    const removalOf = (one: Worktree) =>
      r.path === one.path && (
        <Box flexDirection="column" gap={1}>
          {r.error !== '' && <Text color="error">{r.error}</Text>}
          {r.step === 'checking' && <Text dimColor>Checking what would be lost…</Text>}
          {r.step === 'deleting' && <Text dimColor>Deleting {one.name}…</Text>}
          {r.step === 'asking' && (
            <Box flexDirection="column" gap={1}>
              <Text bold>Delete the worktree {one.name}?</Text>
              <Text>
                This permanently deletes its folder, with ignored files such as vendor and .env.
                {r.branch !== '' && ` Its local branch ${r.branch} is deleted too; a copy on GitHub stays.`}
                {r.branch === '' && one.branch !== '' && ` The branch ${one.branch} is kept.`}
              </Text>
              {r.uncommitted > 0 && (
                <Text color="error">{plural(r.uncommitted, 'uncommitted file')} will be lost for good.</Text>
              )}
              {r.commits > 0 && (
                <Text color="error">
                  {plural(r.commits, 'commit')} not pushed and on no other branch. Getting them back will be hard.
                </Text>
              )}
              {r.usedBy.length > 0 && <Text color="warning">In use right now by: {r.usedBy.join(', ')}.</Text>}
              <Box gap={1}>
                <Button key="remove-cancel" label="Cancel" onPress={() => update($, removal, () => NO_REMOVAL)} />
                <Button
                  key="remove-confirm"
                  label={loseLabel(r.uncommitted, r.commits) ? `Delete${loseLabel(r.uncommitted, r.commits)}` : 'Delete worktree'}
                  onPress={() => void confirmRemoval($, one).catch(ignoreUnload)}
                />
              </Box>
            </Box>
          )}
        </Box>
      )

    const j = await read($, job)
    /** The question about a change to this worktree, how far it is, and how it ended. */
    const jobOf = (one: Worktree) =>
      j.tree === one.path &&
      (j.step !== 'none' || j.done !== '' || j.error !== '') && (
        <Box flexDirection="column" gap={1}>
          {j.done !== '' && <Text color="success">{j.done}</Text>}
          {j.error !== '' && <Text color="error">{j.error}</Text>}
          {j.step === 'checking' && <Text dimColor>Checking…</Text>}
          {j.step === 'working' && <Text dimColor>Working…</Text>}
          {j.step === 'asking' && (
            <Box flexDirection="column" gap={1}>
              <Text bold>{j.title}</Text>
              {j.notes.map(note => <Text>{note}</Text>)}
              {j.warnings.map(warning => <Text color="warning">{warning}</Text>)}
              <Box gap={1}>
                <Button key="job-cancel" label="Cancel" onPress={() => update($, job, () => NO_JOB)} />
                <Button key="job-confirm" label={j.confirm} onPress={() => void confirmJob($, one).catch(ignoreUnload)} />
              </Box>
            </Box>
          )}
          {j.step === 'none' && (
            <Box gap={1}>
              {j.back && <Button key="job-back" label="Put it back" onPress={() => void takeBack($, one).catch(ignoreUnload)} />}
              <Button key="job-close" label="Dismiss" onPress={() => update($, job, () => NO_JOB)} />
            </Box>
          )}
        </Box>
      )
    /** What a pull request or another worktree asks attention for; nothing when all is quiet. */
    const alertsOf = (one: Worktree, isOpen = false) => {
      const info = one.isDone ? undefined : o.infos[one.branch]
      const [shared, ...more] = sharedFiles(o.trees, one)
      const parts: { text: string; color?: string }[] = [
        ...(info?.checks === 'failed' ? [{ text: info.failed > 0 ? `${plural(info.failed, 'check')} failed` : 'Checks failed', color: 'error' }] : []),
        ...(info?.checks === 'running' ? [{ text: 'Checks running' }] : []),
        ...(info?.checks === 'passed' ? [{ text: 'Checks passed', color: 'success' }] : []),
        ...(info?.isConflicting ? [{ text: `Conflicts with ${one.base}`, color: 'error' }] : []),
        ...(info?.review === 'changes' ? [{ text: 'Changes requested', color: 'warning' }] : []),
        ...(info?.review === 'approved' ? [{ text: 'Approved', color: 'success' }] : []),
        // An open worktree lists them itself.
        ...(shared && !isOpen ? [{ text: `Shares ${plural(shared.files.length, 'file')} with ${treeLabel(shared.tree)}${more.length > 0 ? ` and ${more.length} more` : ''}`, color: 'warning' }] : []),
      ]

      return parts.length > 0 && (
        <Text size="footnote" wrap={isDesktop ? 'truncate-end' : 'wrap'}>
          {parts.map((part, i) => (
            <Text {...(part.color ? { color: part.color as 'error' } : { dimColor: true })}>{`${i > 0 ? ' · ' : ''}${part.text}`}</Text>
          ))}
        </Text>
      )
    }

    if (!tree) {
      const now = await $.clock.now()
      const c = await read($, creation)
      const { draw: treeCounts } = countColumns(o.trees, 'body')
      // One without a PR is compared with the default branch; only another base is worth naming.
      const usualBase = o.trees.find(one => !one.pull)?.base
      const newestFirst = [...o.trees].sort((a, c) => c.committedAt - a.committedAt)
      const isIdle = (one: Worktree) => one.error === '' && one.files === 0 && !one.pull && !one.isDone
      const others = newestFirst.filter(one => !one.isActive)
      const sections = [
        { title: 'This session', trees: o.trees.filter(one => one.isActive) },
        { title: 'Open pull requests', trees: others.filter(one => one.pull) },
        { title: 'No pull request', trees: others.filter(one => !one.pull && !one.isDone && !isIdle(one)) },
        { title: 'Merged or closed', trees: others.filter(one => one.isDone) },
        { title: 'No changes', trees: others.filter(isIdle) },
      ].filter(section => section.trees.length > 0)
      const deletable = o.trees.filter(canDelete)
      const finished = deletable.filter(one => one.isDone && !one.isActive)
      const isAllMerged = finished.every(one => o.infos[one.branch]?.state === 'MERGED')
      const mainTree = o.trees.find(one => one.isMain)
      // Without a `submitLabel` the app draws no button of its own beside a field; Enter still submits.
      const field = (key: string, placeholder: string, rows: number) => (
        <Input
          key={key} placeholder={placeholder} value={typed.get(key) ?? ''} rows={rows}
          onInput={text => void typed.set(key, text)}
          onSubmit={text => {
            typed.set(key, text)
            void create($).catch(ignoreUnload)
          }}
        />
      )
      const bases = [...new Set([c.base, ...o.trees.map(one => one.base), ...o.trees.map(one => one.branch)])].filter(one => one !== '')
      /** A label and what it names, the labels in a column of their own. */
      const formRow = (label: string, control: ReturnType<typeof field>, isTall = false) => (
        <Box gap={1} alignItems={isTall ? 'flex-start' : 'center'}>
          <Box width={9} flexShrink={0} {...(isTall && isDesktop ? { paddingTop: 'xs' as const } : {})}>
            <Text dimColor>{label}</Text>
          </Box>
          <Box flexGrow={1} flexShrink={1} minWidth={0} flexDirection="column" alignItems={isTall ? 'stretch' : 'flex-start'}>
            {control}
          </Box>
        </Box>
      )
      const kindTab = (isNew: boolean, key: string, label: string) => {
        const isOn = c.isNew === isNew
        const text = <Text weight={isOn ? 'semibold' : 'regular'} dimColor={!isOn} underline={isOn && !isDesktop}>{label}</Text>

        return (
          <Button key={key} plain label={label} onPress={() => update($, creation, now => ({ ...now, isNew, error: '' }))}>
            {isDesktop ? (
              <Box paddingX="sm" paddingY="xs" borderStyle="round" borderColor={CLEAR} {...(isOn ? { backgroundColor: LIT } : {})}>{text}</Box>
            ) : text}
          </Button>
        )
      }
      const creationForm = c.isOn && (
        <Box
          flexDirection="column" gap={1}
          {...(isDesktop ? { borderStyle: 'round', borderColor: 'promptBorder' as const, padding: 'md' as const } : {})}
        >
          <Box justifyContent="space-between" alignItems="center" flexWrap="wrap" gap={1}>
            <Text weight="semibold">New worktree</Text>
            {c.doing === '' && (
              <Box gap={isDesktop ? 'xs' : 2}>
                {kindTab(true, 'new-kind:new', 'New branch')}
                {kindTab(false, 'new-kind:existing', 'Existing branch or PR')}
              </Box>
            )}
          </Box>
          {c.doing !== '' ? (
            <Text dimColor>{c.doing}</Text>
          ) : (
            <Box flexDirection="column" gap={1}>
              {formRow('Branch', field('new-branch', c.isNew ? 'feat/my-change' : 'Name, #123 or PR link', 1))}
              {c.isNew &&
                formRow('Based on', (
                  <Select
                    key="new-base" value={c.base} options={bases.map(one => ({ value: one, label: one }))}
                    onSelect={base => void update($, creation, now => ({ ...now, base }))}
                  />
                ))}
              {formRow('Setup', (
                <Box flexDirection="column" gap={isDesktop ? 'xs' : 0}>
                  {field('new-setup', 'No command', 2)}
                  <Text dimColor size="footnote">Runs in the new folder once it is made.</Text>
                </Box>
              ), true)}
              {formRow('', (
                <Button
                  key="new-env" plain label={`${c.hasEnv ? 'Do not copy' : 'Copy'} .env files`}
                  onPress={() => update($, creation, now => ({ ...now, hasEnv: !now.hasEnv }))}
                >
                  <Text color={c.hasEnv ? 'claude' : 'inactive'}>{c.hasEnv ? '☑ ' : '☐ '}</Text>
                  <Text>Copy .env files from the main checkout</Text>
                </Button>
              ))}
              {c.error !== '' && <Text color="error">{c.error}</Text>}
              <Box justifyContent="flex-end" gap={1}>
                <Button key="new-cancel" label="Cancel" onPress={() => update($, creation, () => NO_CREATION)} />
                <Button key="new-create" variant="primary" label="Create worktree" onPress={() => void create($).catch(ignoreUnload)} />
              </Box>
            </Box>
          )}
        </Box>
      )
      const picked = deletable.filter(one => b.picked.includes(one.path))
      const clean = b.costs.filter(cost => !isCostly(cost)).map(cost => cost.path)
      const lost = loseLabel(
        b.costs.reduce((sum, cost) => sum + cost.uncommitted, 0),
        b.costs.reduce((sum, cost) => sum + cost.commits, 0),
      )
      const bulkBar = b.isOn && !isBusy(b) && b.step !== 'asking' && (
        <Box gap={1} alignItems="center">
          <Button
            key="bulk-all"
            label={picked.length === deletable.length ? 'Select none' : 'Select all'}
            onPress={() => pick($, () => (picked.length === deletable.length ? [] : deletable.map(one => one.path)))}
          />
          {picked.length > 0 && (
            <Button key="bulk-delete" label={`Delete ${picked.length}…`} onPress={() => askBulk($)} />
          )}
        </Box>
      )
      const bulkQuestion = b.step === 'asking' && (
        <Box flexDirection="column" gap={1}>
          <Text bold>Delete {plural(b.costs.length, 'worktree')}?</Text>
          <Text>
            This permanently deletes these folders, with ignored files such as vendor and .env. Their local branches
            are deleted too; copies on GitHub stay.
          </Text>
          <Box flexDirection="column">
            {b.costs.map(cost => {
              const one = o.trees.find(each => each.path === cost.path)
              const losses = [
                ...(cost.uncommitted > 0 ? [`loses ${plural(cost.uncommitted, 'uncommitted file')}`] : []),
                ...(cost.commits > 0 ? [`loses ${plural(cost.commits, 'commit')} not pushed and on no other branch`] : []),
              ]

              return (
                <Text>
                  {one ? treeLabel(one) : cost.path}
                  {one?.isDone && <Text dimColor>{` · PR ${o.infos[one.branch]?.state.toLowerCase() ?? 'closed'}`}</Text>}
                  {losses.length > 0 && <Text color="error"> · {losses.join(' · ')}</Text>}
                  {cost.usedBy.length > 0 && <Text color="warning"> · in use by {cost.usedBy.join(', ')}</Text>}
                </Text>
              )
            })}
          </Box>
          <Box gap={1} flexWrap="wrap">
            <Button key="bulk-cancel" label="Cancel" onPress={() => pick($, now => now)} />
            {clean.length > 0 && clean.length < b.costs.length && (
              <Button
                key="bulk-clean"
                label={`Keep the ${b.costs.length - clean.length} with warnings`}
                onPress={() =>
                  update($, bulk, now => ({
                    ...now, picked: clean, costs: now.costs.filter(cost => clean.includes(cost.path)),
                  }))
                }
              />
            )}
            <Button
              key="bulk-confirm"
              label={`Delete ${plural(b.costs.length, 'worktree')}${lost}`}
              onPress={() => void confirmBulk($).catch(ignoreUnload)}
            />
          </Box>
        </Box>
      )

      return (
        <Box flexDirection="column" gap={1}>
          <Box justifyContent="space-between" alignItems="center" paddingLeft={isDesktop ? 'md' : 0}>
            <Text weight="semibold">
              {b.isOn ? `${picked.length} of ${deletable.length} selected` : plural(o.trees.length, 'worktree')}
              {usualBase !== undefined && !b.isOn && <Text weight="regular" dimColor>{`  compared with ${usualBase}`}</Text>}
            </Text>
            <Box gap={1} flexWrap="wrap" justifyContent="flex-end">
              {mainTree && !b.isOn && !c.isOn && <Button key="new" label="New" onPress={() => startCreation($)} />}
              {finished.length > 0 && !b.isOn && r.step !== 'deleting' && (
                <Button
                  key="clean-up" label={`Clean up ${finished.length} ${isAllMerged ? 'merged' : 'merged or closed'}`}
                  onPress={() => cleanUp($, finished.map(one => one.path))}
                />
              )}
              {deletable.length > 0 && !isBusy(b) && r.step !== 'deleting' && (
                <Button key="bulk" label={b.isOn ? 'Done' : 'Select'} onPress={() => selectMany($, !b.isOn)} />
              )}
              {lookMenu}
              {refreshButton}
            </Box>
          </Box>
          {notices}
          {creationForm}
          {c.done !== '' && <Text color="success">{c.done}</Text>}
          {c.error !== '' && !c.isOn && <Text color="error">{c.error}</Text>}
          {r.done !== '' && <Text color="success">{r.done}</Text>}
          {r.done !== '' && r.error !== '' && <Text color="error">{r.error}</Text>}
          {b.done !== '' && <Text color="success">{b.done}</Text>}
          {b.problems.map(problem => (
            <Text color="error">{problem}</Text>
          ))}
          {bulkBar}
          {b.step === 'checking' && <Text dimColor>Checking what would be lost…</Text>}
          {b.step === 'deleting' && (
            <Text dimColor>
              Deleting {Math.min(b.progress + 1, b.costs.length)} of {b.costs.length}…
            </Text>
          )}
          {bulkQuestion}
          {sections.map(section => (
          <Box flexDirection="column" gap={isDesktop ? 'xs' : 1}>
            <Box paddingLeft={isDesktop ? 'md' : 0}>
              <Text size="footnote" weight="medium" dimColor>
                {section.title}
                {section.trees.length > 1 && ` · ${section.trees.length}`}
              </Text>
            </Box>
            {section.trees.map(one => {
              const isTicked = b.picked.includes(one.path)
              const name = `${treeLabel(one)}${one.isActive ? ' (this session)' : ''}`
              const isPickable = b.isOn && canDelete(one)
              const press = isPickable
                ? () => pick($, now => (now.includes(one.path) ? now.filter(path => path !== one.path) : [...now, one.path]))
                : () => show($, { tree: one.path, filter: '' })
              const title = [
                ...(isPickable ? [<Text color={isTicked ? 'claude' : 'inactive'}>{isTicked ? '☑ ' : '☐ '}</Text>] : []),
                <Text weight="semibold" dimColor={b.isOn && !isPickable}>
                  {treeLabel(one)}
                </Text>,
                ...(b.isOn && !isPickable
                  ? [<Text dimColor>{one.isMain ? '  main checkout' : one.isLocked ? '  locked' : ''}</Text>]
                  : []),
              ]
              const details =
                one.error === '' ? (
                  <Text dimColor size="footnote" wrap={isDesktop ? 'truncate-end' : 'wrap'}>
                    {[
                      ...(one.pull ? [`PR #${one.pull.number}${one.pull.isDraft ? ' draft' : ''}`] : []),
                      ...(one.isDone ? [`PR #${o.infos[one.branch]?.number ?? ''} ${o.infos[one.branch]?.state.toLowerCase() ?? 'closed'}`] : []),
                      ...(one.base === usualBase ? [] : [`vs ${one.base}`]),
                      ...(one.files > 0 ? [plural(one.files, 'file')] : []),
                      ...(one.behind > 0 && !one.isDone ? [`${one.behind} behind`] : []),
                      ...(one.committedAt > 0 ? [`last commit ${age(now - one.committedAt)}`] : []),
                      ...(one.isLocked ? [lockNote(one)] : []),
                    ].join(' · ')}
                    {one.uncommitted > 0 && <Text color="warning">{` · ${one.uncommitted} uncommitted`}</Text>}
                  </Text>
                ) : (
                  <Text color="error">{one.error}</Text>
                )
              const address = `${isPickable ? 'pick' : 'tree'}:${one.path}`

              return (
                <Box flexDirection="column" {...rowFrame(`row:${one.path}`)}>
                  {isDesktop ? (
                    <Box justifyContent="space-between" alignItems="center" gap={2}>
                      <Box flexGrow={1} flexShrink={1} minWidth={0}>
                        {b.isOn && !isPickable ? (
                          <Box flexDirection="column" gap="xs">
                            <Text wrap="truncate-end">{title}</Text>
                            {details}
                            {alertsOf(one)}
                          </Box>
                        ) : (
                          <Button key={address} plain label={name} onPress={press}>
                            <Box flexDirection="column" gap="xs">
                              <Text wrap="truncate-end">{title}</Text>
                              {details}
                              {alertsOf(one)}
                            </Box>
                          </Button>
                        )}
                      </Box>
                      {one.error === '' && <Box flexShrink={0}>{treeCounts(one.added, one.removed)}</Box>}
                      {!b.isOn && <Box flexShrink={0}>{actionsMenu(one)}</Box>}
                    </Box>
                  ) : (
                    <Box flexDirection="column">
                      <Box justifyContent="space-between" alignItems="center" gap={2}>
                        <Box flexShrink={1} minWidth={0}>
                          {b.isOn && !isPickable ? (
                            <Text wrap="truncate-end">{title}</Text>
                          ) : (
                            <Button key={address} plain label={name} onPress={press}>
                              {title}
                            </Button>
                          )}
                        </Box>
                        {one.error === '' && <Box flexShrink={0}>{treeCounts(one.added, one.removed)}</Box>}
                      </Box>
                      <Box justifyContent="space-between" gap={2}>
                        <Box flexGrow={1} flexShrink={1} minWidth={0}>
                          {details}
                          {alertsOf(one)}
                        </Box>
                        <Box flexShrink={0}>{actionsMenu(one)}</Box>
                      </Box>
                    </Box>
                  )}
                  {removalOf(one)}
                  {jobOf(one)}
                </Box>
              )
            })}
          </Box>
          ))}
        </Box>
      )
    }

    const s = await read($, steps)
    const f = await read($, files)
    const known = await read($, diff)
    // One read ahead shows with the view that asks for it, not a drawing later.
    const d = known.key === diffKey(v) ? known : ready.get(diffKey(v)) ?? known
    const isCurrentList = f.key === filesKey(v)
    const matching = isCurrentList ? filesFitting(f.list, v.filter) : []
    const listPages = Math.max(1, Math.ceil(matching.length / FILES_SHOWN))
    const listPage = Math.min(v.listPage, listPages - 1)
    const first = listPage * FILES_SHOWN
    const shown = matching.slice(first, first + FILES_SHOWN)
    const listPager =
      listPages > 1 &&
      ((key: string) =>
        pager(key, `Files ${first + 1}–${first + shown.length} of ${matching.length}`, listPage, listPages, page =>
          update($, view, now => ({ ...now, listPage: page, file: '', diffPage: 0, isWhole: false, revealed: [] })),
        ))
    const stepList = isStepped(v.scope) && s.key === stepsKey(v) ? s.list : []
    const picked = pickedStep(stepList, v)
    const showStep = (step: string) =>
      update($, view, now => ({ ...now, step, file: '', listPage: 0, diffPage: 0, isWhole: false, revealed: [] })).then(() => loadFiles($))
    // The list is newest first; the pager counts from the oldest, so Next is the later one.
    const oldestFirst = [...stepList].reverse()
    const isByCommit = v.scope === 'commit'
    // The uncommitted changes come after the newest commit.
    const stepAt = picked ? oldestFirst.indexOf(picked) : stepList.length
    const stepName = isByCommit ? 'Commit' : 'Message'
    const stepCount = stepList.length + (isByCommit ? 1 : 0)
    // An arrow with nowhere to go keeps its room, so the other stays under the pointer.
    const stepArrow = (key: string, sign: string, label: string, at: number) => (
      <Box width={5} flexShrink={0} justifyContent="center">
        {at >= 0 && at < stepCount && (
          <Button key={key} label={label} onPress={() => void showStep(oldestFirst[at]?.id ?? '')}>
            {sign}
          </Button>
        )}
      </Box>
    )
    const stepPicker = (picked || (isByCommit && s.key === stepsKey(v))) && (
      <Box flexDirection="column" gap={isDesktop ? 'xs' : 0}>
        <Box alignItems="center" gap={1}>
          {stepArrow('step-back', '←', `Older ${stepName.toLowerCase()}`, stepAt - 1)}
          {stepArrow('step-next', '→', `Newer ${stepName.toLowerCase()}`, stepAt + 1)}
          <Text dimColor size="footnote" tabular>
            {picked ? `${stepName} ${stepAt + 1} of ${stepList.length}` : `Uncommitted changes · ${plural(stepList.length, 'commit')}`}
          </Text>
        </Box>
        <Select
          key="step"
          value={picked?.id ?? NO_COMMIT}
          options={[
            ...(isByCommit ? [{ value: NO_COMMIT, label: 'No commit selected (uncommitted changes)' }] : []),
            ...stepList.map(step => ({ value: step.id, label: step.label })),
          ]}
          onSelect={step => void showStep(step === NO_COMMIT ? '' : step)}
        />
        {picked && picked.note !== '' && <Text dimColor>{picked.note}</Text>}
      </Box>
    )
    const nothing =
      isByCommit && !picked
        ? 'No uncommitted changes.'
        : picked || !isStepped(v.scope)
          ? 'No changes.'
          : 'No message has changed files on this branch yet. Messages are recorded from when this version of the mod was loaded.'
    const tab = (scope: Scope, label: string) => {
      const isOn = v.scope === scope
      const text = (
        <Text weight={isOn ? 'semibold' : 'regular'} dimColor={!isOn} underline={isOn && !isDesktop}>
          {label}
        </Text>
      )

      return (
        <Button key={`scope:${scope}`} plain label={label} onPress={() => (isOn ? undefined : show($, { scope }))}>
          {isDesktop ? (
            <Box
              paddingX="sm" paddingY="xs" borderStyle="round" borderColor={CLEAR}
              {...(isOn ? { backgroundColor: LIT } : {})}
            >
              {text}
            </Box>
          ) : (
            text
          )}
        </Button>
      )
    }
    const filterField = <Input key="filter" placeholder="Filter files" value={v.filter} onInput={filter} onSubmit={filter} />
    const isExploring = v.scope === 'explore'
    const isAtJob = isAtWork(j)
    const writing = await read($, draft)
    const left = writing.tree === tree.path ? writing.left : []
    const isCommitting = v.scope === 'uncommitted' && tree.error === ''
    const going = isCommitting && isCurrentList ? f.list.filter(one => !left.includes(one.path)) : []
    const commitField = `commit:${tree.path}`
    const canPush = tree.branch !== '' && tree.branch !== tree.base
    const commitBox = isCommitting && isCurrentList && f.list.length > 0 && !isAtJob && (
      <Box flexDirection="column" gap={1}>
        {/* The field's own button commits; with it Enter starts a new line, and Command-Enter commits. */}
        <Input
          key="commit-text" placeholder="Commit message" rows={2} value={typed.get(commitField) ?? ''} submitLabel={`Commit ${plural(going.length, 'file')}`}
          onInput={text => void typed.set(commitField, text)}
          onSubmit={text => {
            typed.set(commitField, text)
            void commitTicked($, tree, false).catch(ignoreUnload)
          }}
        />
        <Box gap={1} flexWrap="wrap">
          {canPush && <Button key="commit-push" label="Commit and push" onPress={() => void commitTicked($, tree, true).catch(ignoreUnload)} />}
          <Button
            key="tick-all" label={left.length > 0 ? 'Tick all' : 'Tick none'}
            onPress={() => toggleLeft($, tree.path, f.list.map(one => one.path), left.length === 0)}
          />
        </Box>
      </Box>
    )
    const own = (await read($, comments)).filter(one => one.tree === tree.path)
    const commentList = own.length > 0 && (
      <Box flexDirection="column" gap={isDesktop ? 'xs' : 0}>
        <Box justifyContent="space-between" alignItems="center" flexWrap="wrap" gap={1}>
          <Text weight="semibold">{plural(own.length, 'comment')}</Text>
          <Button key="comments-send" variant="primary" label="Add to message" onPress={() => sendComments($, tree.path)} />
        </Box>
        {own.map(one => (
          <Box justifyContent="space-between" alignItems="center" gap={1}>
            <Box flexDirection="column" flexShrink={1} minWidth={0}>
              <Text dimColor size="footnote" wrap="truncate-end">{placeOf(one)}</Text>
              <Text>{one.text}</Text>
            </Box>
            <Button key={`comment-remove:${one.id}`} label="Remove" onPress={() => update($, comments, all => all.filter(each => each.id !== one.id))} />
          </Box>
        ))}
      </Box>
    )
    const p = await read($, picking)
    const isPicking = p.key !== '' && p.key === diffKey(v)
    const startPicking = (source: string) => {
      typed.delete('comment')
      void update($, picking, () => ({ ...NO_PICKING, key: diffKey(v), path: v.file, source }))
    }
    const pickingLines = isPicking ? linesOf(p.source) : []
    const picker = isPicking && (
      <Box flexDirection="column" gap={1}>
        <Text dimColor>{p.first < 0 ? 'Press the line your comment is about.' : 'Press another line to take in all between, or write the comment.'}</Text>
        {pickingLines.length > LINES_PICKED &&
          pager('pick', `Lines ${p.page * LINES_PICKED + 1}–${Math.min(pickingLines.length, (p.page + 1) * LINES_PICKED)} of ${pickingLines.length}`, p.page, Math.ceil(pickingLines.length / LINES_PICKED), page =>
            update($, picking, now => ({ ...now, page })))}
        <Box flexDirection="column">
          {pickingLines.slice(p.page * LINES_PICKED, (p.page + 1) * LINES_PICKED).map((line, i) => {
            const at = p.page * LINES_PICKED + i
            const isIn = p.first >= 0 && at >= Math.min(p.first, p.last) && at <= Math.max(p.first, p.last)
            const number = line.sign === '-' ? line.old : line.new
            const text = (
              <Text mono size="footnote" wrap="truncate-end" {...(isIn ? { weight: 'bold' as const } : {})} {...(line.sign === ' ' ? {} : { color: line.sign === '+' ? 'success' as const : 'error' as const })}>
                {`${isIn ? '▸' : ' '}${String(number).padStart(5)} ${line.sign} ${line.text.slice(0, 300)}`}
              </Text>
            )

            return (
              <Button key={`line:${at}`} plain label={`${line.sign === '-' ? 'Removed line' : 'Line'} ${number}: ${line.text.slice(0, 80)}`} onPress={() => pickLine($, at)}>
                {isDesktop ? <Box {...(isIn ? { backgroundColor: LIT } : {})}>{text}</Box> : text}
              </Button>
            )
          })}
        </Box>
        <Input
          key="comment" placeholder="What should change here?" rows={2} value={typed.get('comment') ?? ''} submitLabel="Add comment"
          onInput={text => void typed.set('comment', text)}
          onSubmit={text => {
            typed.set('comment', text)
            void addComment($, tree)
          }}
        />
        <Box gap={1}>
          <Button key="comment-cancel" label="Cancel" onPress={() => update($, picking, () => NO_PICKING)} />
        </Box>
      </Box>
    )
    const isWideEnough = isDesktop && e.props.bodyColumns >= SPLIT_CELLS
    const isSideBySide = isWideEnough && (await read($, isSplit))
    const paint = await read($, theme)
    /** The app's own code block is only as wide as its longest line, so there the mod draws the code itself. */
    const codeOf = (at: string, path: string, source: string) => {
      if (!isDesktop) return <Code format="diff" path={path} source={source} />
      const { Client } = $.ui.resolve(e as typeof e & { surface: 'desktop' })

      return (
        <Box flexDirection="column" width="100%" borderStyle="round" borderColor="promptBorder" overflow="hidden">
          {codeParts(source, path, paint, isSideBySide).map((props, i) => (
            <Client key={`code:${at}:${i}`} module="./codeblock.tsx" props={props} width="100%" />
          ))}
        </Box>
      )
    }
    /** Between two files, and in one without the block that has the keys, it is drawn empty: it would lose them otherwise. */
    const keeping = (isShown: boolean) => {
      const drawn = isShown && !isPicking ? d.hunks.flatMap((hunk, i) => codeParts(hunk.text, v.file, paint, isSideBySide).map((_, n) => `code:${i}:${n}`)) : []
      if (!isDesktop || keeper === '' || drawn.includes(keeper)) return false
      const { Client } = $.ui.resolve(e as typeof e & { surface: 'desktop' })

      return <Client key={keeper} module="./codeblock.tsx" props={{ path: '', source: '', isSplit: false, isPlain: true, isFirst: false, hasKeys: true, digits: 0, ...paintOf(paint) }} width="100%" />
    }
    const canTurnWhole = v.isWhole || d.hidesLines
    const wholeLabel = v.isWhole ? 'Show changes only' : 'Show full file'
    const meets = sharedFiles(o.trees, tree)
    const clash = await read($, clashes)
    const alsoIn = new Map<string, string[]>()
    for (const one of meets) for (const name of one.files) alsoIn.set(name, [...(alsoIn.get(name) ?? []), treeLabel(one.tree)])
    const isUnfolded = !(await read($, isMeetingFolded))
    const answers = clash.tree === tree.path ? clash.found : {}
    const isTrouble = (path: string) => (answers[path]?.files.length ?? 0) > 0
    // Those in conflict first; the rest stay in the order of how much they share.
    const met = [...meets].sort((one, other) => Number(isTrouble(other.tree.path)) - Number(isTrouble(one.tree.path)))
    const troubles = met.filter(one => isTrouble(one.tree.path)).length
    const isAllClear = met.every(one => answers[one.tree.path]?.files.length === 0 && answers[one.tree.path]?.error === '')
    const verdict = isAllClear && <Text size="footnote" color="success">● No conflicts</Text>
    const meetingRow = (one: (typeof met)[number]) => {
      const answered = answers[one.tree.path]
      const files = answered && answered.files.length > 0 ? answered.files : one.files
      const status = !answered ? undefined
        : answered.error !== '' ? <Text size="footnote" color="warning">● Not checked</Text>
        : answered.files.length > 0 ? <Text size="footnote" color="error">● Conflict</Text>
        : <Text size="footnote" color="success">● Clear</Text>
      const row = (
        <Box justifyContent="space-between" alignItems="center" gap={2} {...(isDesktop ? { paddingX: 'sm' as const, paddingY: 'xs' as const } : {})}>
          <Box flexDirection="column" flexShrink={1} minWidth={0}>
            <Text wrap="truncate-end">{treeLabel(one.tree)}</Text>
            <Text dimColor size="footnote" wrap="truncate-end">
              {answered?.error ? answered.error : `${plural(files.length, 'file')} · ${files.slice(0, 5).map(file => splitPath(file)[1]).join(', ')}${files.length > 5 ? ` and ${files.length - 5} more` : ''}`}
            </Text>
          </Box>
          {status && <Box flexShrink={0}>{status}</Box>}
        </Box>
      )

      return (
        <Box flexDirection="column" {...(isDesktop ? { key: `meets-row:${one.tree.path}`, hover: { backgroundColor: LIT }, borderStyle: 'round', borderColor: CLEAR } : {})}>
          <Button key={`meets:${one.tree.path}`} plain label={`Open ${treeLabel(one.tree)}`} onPress={() => show($, { tree: one.tree.path, filter: '' })}>{row}</Button>
        </Box>
      )
    }
    const meetings = meets.length > 0 && !isExploring && (
      <Box
        flexDirection="column" gap={isDesktop ? 'xs' : 0}
        {...(isDesktop ? { borderStyle: 'round', borderColor: 'promptBorder' as const, paddingX: 'sm' as const, paddingY: isUnfolded ? 'sm' as const : 'xs' as const } : {})}
      >
        <Box justifyContent="space-between" alignItems="center" flexWrap="wrap" gap={1} {...(isDesktop ? { paddingLeft: 'sm' as const } : {})}>
          <Button
            key="meets" plain label={`${isUnfolded ? 'Hide' : 'Show'} worktrees changing the same files${troubles > 0 ? `, ${troubles} in conflict` : ''}`}
            onPress={() => update($, isMeetingFolded, isFolded => !isFolded)}
          >
            <Text dimColor>{isUnfolded ? '▾ ' : '▸ '}</Text>
            <Text weight="semibold">Same files changed elsewhere</Text>
            <Text dimColor>{`  ${plural(meets.length, 'worktree')}`}</Text>
            {troubles > 0 && <Text weight="semibold" color="error">{`  ⚑ ${plural(troubles, 'conflict')}`}</Text>}
          </Button>
          <Box alignItems="center" gap={1}>
            {verdict}
            <Button
              key="clashes" label={clash.isLoading ? 'Checking…' : Object.keys(answers).length > 0 ? 'Check again' : 'Check for conflicts'}
              onPress={() => void checkClashes($, tree, meets.map(one => one.tree.path)).catch(ignoreUnload)}
            />
          </Box>
        </Box>
        {isUnfolded && <Box flexDirection="column">{met.slice(0, MEETINGS_SHOWN).map(meetingRow)}</Box>}
        {isUnfolded && (met.length > MEETINGS_SHOWN || Object.keys(answers).length > 0) && (
          <Box {...(isDesktop ? { paddingLeft: 'sm' as const } : {})}>
            <Text dimColor size="footnote">
              {[
                ...(met.length > MEETINGS_SHOWN ? [`and ${plural(met.length - MEETINGS_SHOWN, 'more worktree')}`] : []),
                ...(Object.keys(answers).length > 0 ? ['Only commits are checked, not uncommitted changes.'] : []),
              ].join(' · ')}
            </Text>
          </Box>
        )}
      </Box>
    )
    const opened = (await read($, recent)).filter(one => one.tree === tree.path).slice(0, RECENT_SHOWN)
    const look = await read($, browse)
    const x = await read($, explorer)
    const shownFile = await read($, reading)
    const isOwn = look.tree === tree.path
    const search = (query: string) => void lookForText($, tree.path, () => ({ query })).catch(() => undefined)
    const hits = await read($, found)
    const isLooking = isOwn && isSearching(look)
    const isAnswered = isLooking && hits.key === searchKey({ ...look, query: look.query.trim() })
    const toggle = (key: 'isCased' | 'isWhole' | 'isPattern', label: string, says: string) => (
      <Button key={key} label={`${look[key] && isOwn ? '✓ ' : ''}${label}`} onPress={() => void lookForText($, tree.path, b => ({ [key]: !b[key] })).catch(() => undefined)}>
        <Text weight={look[key] && isOwn ? 'semibold' : 'regular'} dimColor={!(look[key] && isOwn)}>{says}</Text>
      </Button>
    )
    const c = await read($, chore)
    /** What can be done to a file or folder, under its row; `path` is '' for the worktree's own folder. */
    const choreOf = (path: string) => {
      if (c.tree !== tree.path || c.path !== path || c.kind === '') return false
      const isNew = c.kind === 'new'
      const close = <Button key="chore-cancel" label={c.kind === 'menu' ? 'Close' : 'Cancel'} onPress={() => startChore($, {})} />

      return (
        <Box flexDirection="column" gap={isDesktop ? 'xs' : 0} {...(isDesktop ? { padding: 'sm' as const, borderStyle: 'round' as const, borderColor: 'promptBorder' as const } : {})}>
          {c.kind === 'menu' ? (
            <Box alignItems="center" flexWrap="wrap" gap={1}>
              {c.isFolder && <Button key="chore-new" label="New file here…" onPress={() => startChore($, { ...c, kind: 'new' })} />}
              <Button key="chore-rename" label="Rename or move…" onPress={() => startChore($, { ...c, kind: 'rename' }, path)} />
              <Button key="chore-trash" label="Delete…" onPress={() => void askTrash($, tree, path, c.isFolder).catch(ignoreUnload)} />
              <Button key="chore-copy" label="Copy path" onPress={press => $.ui.copy({ text: `${tree.path}/${path}`, surface: press.surface })} />
              {close}
            </Box>
          ) : (
            <Box alignItems="center" flexWrap="wrap" gap={1}>
              <Text dimColor size="footnote">{isNew ? (path === '' ? 'New file' : `New file in ${path}/`) : `New name for ${path}`}</Text>
              <Input
                key="chore-name" placeholder={isNew ? 'Name.php or folder/Name.php' : path} value={typed.get('chore') ?? ''}
                submitLabel={c.isWorking ? 'Working…' : isNew ? 'Create' : 'Rename'}
                onInput={text => void typed.set('chore', text)} onSubmit={text => void doChore($, tree, text).catch(ignoreUnload)}
              />
              {close}
            </Box>
          )}
          {c.error !== '' && <Text color="error">{c.error}</Text>}
        </Box>
      )
    }
    const explorerRow = (row: Row) => {
      const isAsked = c.tree === tree.path && c.path === row.path && c.kind !== ''
      const more = (
        <Button
          key={`more:${row.path}`} plain label={`What to do with ${row.path}`}
          onPress={() => startChore($, isAsked ? {} : { tree: tree.path, path: row.path, isFolder: row.isFolder, kind: 'menu' })}
        >
          <Text dimColor>⋯</Text>
        </Button>
      )

      const kind = row.kind === '' ? undefined : KINDS[row.kind]
      const isRead = !row.isFolder && shownFile.path === row.path && shownFile.tree === tree.path
      const press = () => (row.isFolder ? toggleFolder($, tree.path, row.path) : openFile($, tree, row.path, row.kind))
      const status = row.isFolder ? (row.changed > 0 ? '•' : '') : row.kind
      const color = kind?.color ?? (row.changed > 0 ? 'warning' : undefined)
      const label = [
        row.isFolder ? `${row.isOpen ? 'Close' : 'Open'} folder ${row.path}` : row.path,
        ...(kind ? [kind.name] : []),
        ...(row.changed > 0 ? [`${row.changed} changed`] : []),
      ].join(', ')
      const parts = [
        <Text dimColor>{row.isFolder ? (row.isOpen ? '▾ ' : '▸ ') : x.query === '' ? '   ' : ''}</Text>,
        <Text weight={isRead ? 'semibold' : 'regular'} {...(color ? { color } : {})}>
          {row.name}
        </Text>,
        ...(row.folder !== '' ? [<Text dimColor>{`  ${row.folder}`}</Text>] : []),
      ]
      const mark = status !== '' && (
        <Text mono size="footnote" {...(color ? { color } : {})}>
          {row.isFolder && row.changed > 0 ? `${row.changed} •` : status}
        </Text>
      )

      const line = isDesktop ? (
        <Button key={`row:${row.path}`} plain label={label} onPress={press}>
          <Box
            justifyContent="space-between" alignItems="center" gap={1}
            paddingLeft={1 + row.depth * 2} paddingRight="sm" borderStyle="round" borderColor={CLEAR}
            {...(isRead ? { backgroundColor: LIT } : {})}
          >
            <Box flexShrink={1} minWidth={0}>
              <Text wrap="truncate-end">{parts}</Text>
            </Box>
            {mark && <Box flexShrink={0}>{mark}</Box>}
          </Box>
        </Button>
      ) : (
        <Box justifyContent="space-between" gap={1} paddingLeft={row.depth * 2}>
          <Button key={`row:${row.path}`} plain label={label} onPress={press}>
            {parts}
          </Button>
          {mark}
        </Box>
      )

      return (
        <Box flexDirection="column">
          <Box alignItems="center" gap={1}>
            <Box flexDirection="column" flexGrow={1} flexShrink={1} minWidth={0}>{line}</Box>
            <Box flexShrink={0}>{more}</Box>
          </Box>
          {isAsked && choreOf(row.path)}
        </Box>
      )
    }
    const isListed = x.tree === tree.path
    const foundText = (
      <Box flexDirection="column" gap={1}>
        <Text weight="semibold">
          {!isAnswered || hits.isLoading ? 'Text  searching…' : `Text  ${hits.total}${hits.isCut ? '+' : ''} in ${plural(hits.files.length, 'file')}`}
        </Text>
        {isAnswered && hits.error !== '' && <Text color="error">{hits.error}</Text>}
        {isAnswered && !hits.isLoading && hits.error === '' && hits.total === 0 && <Text dimColor>No file holds this text.</Text>}
        {isAnswered &&
          !hits.isLoading &&
          hits.files.map(file => {
            const [dir, name] = splitPath(file.path)
            const kind = f.list.find(one => one.path === file.path)?.kind ?? ''

            return (
              <Box flexDirection="column">
                <Text wrap="truncate-end">
                  <Text weight="semibold" {...(kind ? { color: KINDS[kind].color } : {})}>{name}</Text>
                  <Text dimColor>{`  ${dir}  ${file.lines.length}`}</Text>
                </Text>
                {file.lines.map(one => {
                  const parts = (
                    <Text mono size="footnote" wrap="truncate-end">
                      <Text dimColor>{`${String(one.line).padStart(5)}  `}</Text>
                      {one.text.slice(0, one.from)}
                      <Text weight="bold" color="warning">{one.text.slice(one.from, one.to)}</Text>
                      {one.text.slice(one.to)}
                    </Text>
                  )

                  return (
                    <Button
                      key={`hit:${file.path}:${one.line}`} plain label={`${file.path}, line ${one.line}: ${one.text}`}
                      onPress={() => openFile($, tree, file.path, kind, { line: one.line, column: one.column, length: one.to - one.from })}
                    >
                      {isDesktop ? <Box paddingX="sm" borderStyle="round" borderColor={CLEAR}>{parts}</Box> : parts}
                    </Button>
                  )
                })}
              </Box>
            )
          })}
        {isAnswered && hits.isCut && <Text dimColor>There is more than is shown. Type more to narrow it.</Text>}
      </Box>
    )
    const explorerView = (
      <Box flexDirection="column" gap={1}>
        <Box alignItems="center" flexWrap="wrap" gap={1}>
          <Input key="search" placeholder="Search file names and text" value={isOwn ? look.query : ''} onInput={search} onSubmit={search} />
          {isOwn && look.query !== '' && <Button key="search-clear" label="Clear" onPress={() => search('')} />}
          {isOwn && look.query !== '' && (
            <Box gap={0.5}>
              {toggle('isCased', 'Match case', 'Aa')}
              {toggle('isWhole', 'Whole words', 'Word')}
              {toggle('isPattern', 'Regular expression', '.*')}
            </Box>
          )}
          {isOwn && look.query === '' && look.open.length > 0 && (
            <Button key="collapse" label="Collapse all" onPress={() => lookAround($, tree.path, () => ({ open: [] }))} />
          )}
          {(!isOwn || look.query === '') && <Button key="new-file" label="New file…" onPress={() => startChore($, { tree: tree.path, kind: 'new' })} />}
          {isListed && (
            <Text dimColor size="footnote">
              {x.query === '' ? plural(x.total, 'file') : ''}
            </Text>
          )}
        </Box>
        {choreOf('')}
        {isLooking && isAnswered && hits.total > 0 && (
          <Input
            key="replace-all" placeholder="Replace the text found with" value={typed.get('replace-all') ?? ''} submitLabel="Replace in files…"
            onInput={text => void typed.set('replace-all', text)}
            onSubmit={text => {
              typed.set('replace-all', text)
              void askReplace($, tree, text).catch(ignoreUnload)
            }}
          />
        )}
        {isListed && x.error !== '' && <Text color="error">{x.error}</Text>}
        {isListed && x.query === '' && opened.length > 0 && (
          <Box flexDirection="column">
            <Text dimColor size="footnote" weight="medium">Recently opened</Text>
            {opened.map(one => {
              const [dir, name] = splitPath(one.path)
              const kind = f.list.find(each => each.path === one.path)?.kind ?? ''
              const parts = [<Text {...(kind ? { color: KINDS[kind].color } : {})}>{name}</Text>, <Text dimColor>{`  ${dir}`}</Text>]

              return (
                <Button key={`recent:${one.path}`} plain label={`Open ${one.path}`} onPress={() => openFile($, tree, one.path, kind)}>
                  {isDesktop ? <Box paddingX="sm" borderStyle="round" borderColor={CLEAR}><Text wrap="truncate-end">{parts}</Text></Box> : parts}
                </Button>
              )
            })}
          </Box>
        )}
        {!isListed && tree.error === '' && <Text dimColor>Reading files…</Text>}
        {isListed && x.error === '' && x.rows.length === 0 && (
          <Text dimColor>{x.query === '' ? 'No files.' : `No file is named like “${x.query}”.`}</Text>
        )}
        {isListed && x.query !== '' && x.rows.length > 0 && (
          <Text weight="semibold">{`File names  ${x.rows.length + x.hidden}`}</Text>
        )}
        {isListed && x.rows.length > 0 && (
          <Box flexDirection="column">{(isLooking ? x.rows.slice(0, NAMES_SHOWN) : x.rows).map(explorerRow)}</Box>
        )}
        {isLooking && isListed && x.rows.length + x.hidden > NAMES_SHOWN && (
          <Text dimColor size="footnote">{`${plural(x.rows.length + x.hidden - NAMES_SHOWN, 'more name')}. Type more to narrow them.`}</Text>
        )}
        {isLooking && foundText}
        {isListed && !isLooking && x.hidden > 0 && (
          <Text dimColor>
            {plural(x.hidden, 'more row')} not shown. {x.query === '' ? 'Close some folders, or search.' : 'Type more of the name.'}
          </Text>
        )}
      </Box>
    )
    const openAt = matching.findIndex(one => one.path === v.file)
    const fileOpen = openAt < 0 ? undefined : matching[openAt]
    // One file at a time while one is open, so the bar and the file stay in place from one to the next.
    const drawnFiles = fileOpen ? [fileOpen] : shown
    const allFiles = fileOpen && (
      <Button key="file-list" label="All files" onPress={() => toggleFile($, fileOpen.path)} />
    )
    let fileBrowser
    // Drawn for every list, a short or empty one too: it keeps the keys while the list changes under it.
    if (!isExploring && tree.error === '') {
      const name = fileOpen ? fileOpen.path.slice(fileOpen.path.lastIndexOf('/') + 1) : ''
      const empty = !isCurrentList || f.isLoading ? 'Reading changes…'
        : f.list.length > 0 ? 'No file matches'
        : isByCommit && !picked && stepList.length > 0 ? 'Pick a commit to browse its files' : 'No files to browse'
      if (isDesktop) {
        const { Client } = $.ui.resolve(e as typeof e & { surface: 'desktop' })
        const aimed = await read($, aim)
        const ahead = aimed.key === filesKey(v) ? matching.findIndex(one => one.path === aimed.path) : -1
        const at = ahead >= 0 ? ahead : openAt
        const props: BrowserProps = { at, count: matching.length, name: at === openAt ? name : splitPath(matching[at]!.path)[1] ?? '', empty }
        fileBrowser = (
          <Box alignItems="center" gap={1}>
            {allFiles && <Box flexShrink={0}>{allFiles}</Box>}
            <Box flexGrow={1} flexShrink={1} minWidth={0} paddingY="xs" borderStyle="round" borderColor="promptBorder">
              <Client key="browser" module="./browser.tsx" props={props} width="100%" height={1} />
            </Box>
          </Box>
        )
      } else if (fileOpen) {
        fileBrowser = (
          <Box alignItems="center" flexWrap="wrap" gap={1}>
            {allFiles}
            <Text dimColor>{`${openAt + 1} of ${matching.length}`}</Text>
          </Box>
        )
      }
    }
    const hasFilter = isCurrentList && f.list.length > 15
    function filter(text: string) {
      void update($, view, now => ({ ...now, filter: text, listPage: 0 }))
    }
    // Two right-aligned columns, as wide as the widest count shown or the total.
    const total = matching.reduce((sum, one) => ({ added: sum.added + one.added, removed: sum.removed + one.removed }), {
      added: 0,
      removed: 0,
    })
    const { columns, draw: lineCounts } = countColumns([total, ...shown], 'footnote')
    /** How much of a file's change was added and how much removed. */
    const changeBar = (one: FileChange) => {
      const share = Math.round((100 * one.added) / Math.max(1, one.added + one.removed))

      return (
        <Box width={6} height={0.3}>
          {one.added > 0 && <Box width={`${share}%`} height={0.3} backgroundColor="success" />}
          {one.removed > 0 && <Box width={`${100 - share}%`} height={0.3} backgroundColor="error" />}
        </Box>
      )
    }
    return (
      <Box flexDirection="column" gap={1} {...(isDesktop ? { position: 'relative' as const } : {})}>
        {/* First, as the app looks at a pane's first 512 Buttons only. No width, so they are neither seen nor pressed. */}
        {isScrolledByKey && !isExploring && (
          <Box position="absolute" top={0} left={0} bottom={0} width={0} overflow="hidden">
            {marksAround(paneOffset).map(row => (
              <Box position="absolute" top={row} left={0} width={1} height={1}>
                <Button key={`mark:${row}`} plain label="Scroll mark" onPress={() => undefined}><Text color={CLEAR}>·</Text></Button>
              </Box>
            ))}
          </Box>
        )}
        <Box flexDirection="column" gap={isDesktop ? 'xs' : 0}>
          <Box justifyContent="space-between" alignItems="center" flexWrap="wrap" gap={1}>
            <Box alignItems="center" gap={1} flexShrink={1} minWidth={0}>
              <Button key="back" label="All worktrees" onPress={() => show($, { tree: '' })}>
                ← All
              </Button>
              <Select
                key="tree"
                value={tree.path}
                options={o.trees.map(one => ({ value: one.path, label: one.branch || one.name }))}
                onSelect={path => void show($, { tree: path, filter: '' })}
              />
            </Box>
            <Box alignItems="center" gap={1} flexShrink={0}>
              {lookMenu}
              {actionsMenu(tree)}
              {refreshButton}
            </Box>
          </Box>
          <Box alignItems="center" flexWrap="wrap" gap={1}>
            <Text dimColor size="footnote">
              {[
                ...(tree.isActive ? ['this session'] : []),
                ...(tree.isLocked ? [lockNote(tree)] : []),
                `vs ${tree.base}`,
                ...(tree.behind > 0 ? [`${tree.behind} behind`] : []),
                tree.uncommitted > 0 ? `${tree.uncommitted} uncommitted` : 'nothing uncommitted',
              ].join(' · ')}
            </Text>
            {tree.pull && <Link href={tree.pull.url} label={`PR #${tree.pull.number}${tree.pull.isDraft ? ' (draft)' : ''}`} />}
          </Box>
        </Box>
        {alertsOf(tree, true)}
        {removalOf(tree)}
        {jobOf(tree)}
        {commentList}
        <Box flexWrap="wrap" gap={isDesktop ? 'xs' : 2}>
          {tab('explore', 'Explorer')}
          {tab('all', 'All changes')}
          {tab('uncommitted', 'Uncommitted')}
          {tab('commit', 'By commit')}
          {tab('message', 'By message')}
        </Box>
        {stepPicker}
        {v.scope === 'message' && picked && !isAtJob && j.step !== 'asking' && (
          <Box>
            <Button key="undo" label="Undo this message…" onPress={() => void askUndo($, tree, picked).catch(ignoreUnload)} />
          </Box>
        )}
        {notices}
        {meetings}
        {tree.error !== '' && <Text color="error">{tree.error}</Text>}
        {f.error !== '' && isCurrentList && <Text color="error">{f.error}</Text>}
        {isExploring && explorerView}
        {(!isCurrentList || f.isLoading) && tree.error === '' && !isExploring && <Text dimColor>Reading changes…</Text>}
        {!isExploring && isCurrentList && !f.isLoading && f.error === '' && matching.length === 0 && (
          <Text dimColor>{f.list.length === 0 ? nothing : 'No file matches.'}</Text>
        )}
        {commitBox}
        {!isExploring && !fileOpen && hasFilter && (!isWide || shown.length === 0) && filterField}
        {fileBrowser}
        {!isExploring && !fileOpen && listPager && listPager('top')}
        {!isExploring && shown.length > 0 && (
          <Box flexDirection="column">
            {!fileOpen && <Box justifyContent="space-between" alignItems="center" gap={1} paddingX={isDesktop ? 'sm' : 0}>
              <Box alignItems="center" gap={2}>
                <Text weight="semibold">
                  {matching.length === f.list.length
                    ? `${plural(f.list.length, 'file')} changed`
                    : `${matching.length} of ${plural(f.list.length, 'file')}`}
                </Text>
                {hasFilter && isWide && filterField}
              </Box>
              <Box flexShrink={0} gap={1}>
                {lineCounts(total.added, total.removed)}
                {isDesktop && isWide && <Box width={6} />}
              </Box>
            </Box>}
            {drawnFiles.map(one => {
              const isOpen = v.file === one.path
              const [dir, name] = splitPath(one.path)
              const kind = KINDS[one.kind]

              const label = `${kind.name} ${one.from ? `${one.from} → ${one.path}` : one.path}`
              const press = () => toggleFile($, one.path)
              const nameParts = [
                <Text dimColor>{isOpen ? '▾ ' : '▸ '}</Text>,
                <Text mono weight="semibold" color={kind.color}>
                  {one.kind}
                </Text>,
                ' ',
                <Text weight={isOpen ? 'semibold' : 'regular'} strikethrough={one.kind === 'D'}>
                  {name}
                </Text>,
                ...(dir !== '' ? [<Text dimColor>{`  ${dir}`}</Text>] : []),
                ...(one.from !== '' ? [<Text dimColor>{`  ← ${one.from}`}</Text>] : []),
                ...(alsoIn.has(one.path) ? [<Text color="warning">{`  also in ${alsoIn.get(one.path)!.join(', ')}`}</Text>] : []),
              ]
              const isGoing = !left.includes(one.path)
              const tick = isCommitting && (
                <Button key={`tick:${one.path}`} plain label={`${isGoing ? 'Leave out' : 'Commit'} ${one.path}`} onPress={() => toggleLeft($, tree.path, [one.path], isGoing)}>
                  <Text color={isGoing ? 'claude' : 'inactive'}>{isGoing ? '☑ ' : '☐ '}</Text>
                </Button>
              )
              const countsPart = one.isBinary ? (
                <Box flexShrink={0} width={columns} justifyContent="flex-end">
                  <Text dimColor size="footnote">
                    binary
                  </Text>
                </Box>
              ) : (
                <Box flexShrink={0} alignItems="center" gap={1}>
                  {lineCounts(one.added, one.removed)}
                  {isDesktop && isWide && changeBar(one)}
                </Box>
              )

              return (
                <Box
                  flexDirection="column"
                  {...(isDesktop && isOpen ? { borderStyle: 'round', borderColor: 'promptBorder' as const } : {})}
                >
                  {isDesktop ? (
                    <Box alignItems="center">
                      {tick && <Box flexShrink={0} paddingLeft="sm">{tick}</Box>}
                      <Box flexGrow={1} flexShrink={1} minWidth={0} flexDirection="column">
                        <Button key={`file:${one.path}`} plain label={label} onPress={press}>
                          <Box justifyContent="space-between" alignItems="center" gap={1} paddingX="sm" paddingY="xs">
                            <Box flexShrink={1} minWidth={0}>
                              <Text wrap="truncate-end">{nameParts}</Text>
                            </Box>
                            {countsPart}
                          </Box>
                        </Button>
                      </Box>
                    </Box>
                  ) : (
                    <Box justifyContent="space-between" alignItems="center" gap={1}>
                      <Box flexShrink={1} minWidth={0}>
                        {tick}
                        <Button key={`file:${one.path}`} plain label={label} onPress={press}>
                          {nameParts}
                        </Button>
                      </Box>
                      {countsPart}
                    </Box>
                  )}
                  {isOpen && d.key === diffKey(v) && (
                    <Box flexDirection="column" gap={isDesktop ? 'xs' : 0} padding={isDesktop ? 'sm' : 0}>
                      {d.isLoading && <Text dimColor>Reading diff…</Text>}
                      {d.note !== '' && <Text dimColor>{d.note}</Text>}
                      {d.pages > 1 && pager('diff', `Part ${d.page + 1} of ${d.pages}`, d.page, d.pages, page => turnDiff($, page))}
                      {d.hunks.length > 0 && !isPicking && (isWideEnough || canTurnWhole) && (
                        <Box justifyContent="flex-end" flexWrap="wrap" gap={1}>
                          {canTurnWhole && <Button key="whole" label={wholeLabel} onPress={() => turnWhole($)} />}
                          {isWideEnough && <Button key="split" label={isSideBySide ? 'Unified' : 'Side by side'} onPress={() => turnSplit($)} />}
                        </Box>
                      )}
                      {picker}
                      {!isPicking && d.hunks.map((hunk, i) => (
                        <Box flexDirection="column">
                          {hunk.above && gapRow(hunk.above, i > 0, true)}
                          {codeOf(`${i}`, one.path, hunk.text)}
                          <Box justifyContent="flex-end" flexWrap="wrap" gap={1}>
                            {isDesktop && <Button key={`copy-code:${i}`} label="Copy code" onPress={press => $.ui.copy({ text: codeIn(hunk.text), surface: press.surface })} />}
                            {one.kind !== 'D' && !one.isBinary && (
                              <Button key={`edit:${i}`} label="Open in editor" onPress={() => openFile($, tree, one.path, one.kind, { line: firstChange(hunk.text), column: 0, length: 0 })} />
                            )}
                            <Button key={`comment-on:${i}`} label="Comment" onPress={() => startPicking(hunk.text)} />
                          </Box>
                          {hunk.below && gapRow(hunk.below, true, false)}
                        </Box>
                      ))}
                      {d.pages > 1 && pager('diff-end', `Part ${d.page + 1} of ${d.pages}`, d.page, d.pages, page => turnDiff($, page))}
                      {!d.isLoading && (
                        <Box justifyContent="flex-end" flexWrap="wrap" gap={1}>
                          {isCommitting && !isAtJob && (
                            <Button key="discard" label="Discard changes…" onPress={() => void askDiscard($, tree, one).catch(ignoreUnload)} />
                          )}
                          {v.isWhole && !isPicking && <Button key="whole-end" label={wholeLabel} onPress={() => turnWhole($)} />}
                          {openAt > 0 && <Button key="file-back" label="Previous file" onPress={() => stepFile($, -1)} />}
                          {openAt < matching.length - 1 && <Button key="file-next" label="Next file" onPress={() => stepFile($, 1)} />}
                        </Box>
                      )}
                    </Box>
                  )}
                  {isOpen && keeping(d.key === diffKey(v))}
                </Box>
              )
            })}
          </Box>
        )}
        {!isExploring && !fileOpen && listPager && listPager('bottom')}
      </Box>
    )
  })
  on('ui.message', { requestId: PANE }, async ($, e, next) => {
    if (e.element !== 'browser' && !e.element.startsWith('code:')) return next(e)
    const told = e.data as Partial<BrowserPost> | null
    if (typeof told?.born !== 'number' || typeof told.moved !== 'number' || typeof told.scrolled !== 'number') return next(e)
    void hearBrowser($, e.element, { born: told.born, moved: told.moved, scrolled: told.scrolled }).catch(ignoreUnload)

    return {}
  })

  on('ui.message', { requestId: FILE_PANE, element: 'editor' }, async ($, e, next) => {
    const told = e.data as Partial<EditorPost> | null
    const isSound = typeof told?.id === 'string' && typeof told.text === 'string' && typeof told.copied === 'string' && typeof told.word === 'string' &&
      [told.rev, told.born, told.line, told.saves, told.pastes, told.copies, told.finds, told.looks, told.uses].every(one => typeof one === 'number')

    return isSound ? await hearEditor($, told as EditorPost, e.surface) : next(e)
  })

  on('ui.render', { component: 'Pane', requestId: FILE_PANE }, async ($, e) => {
    const r = await read($, reading)
    const open = await read($, tabs)
    const t = await read($, theme)
    const row = await read($, caret)
    const query = await read($, find)
    const isClosing = await read($, closing)
    const defined = await read($, definitions)
    const been = await read($, trail)
    const tree = (await read($, overview)).trees.find(one => one.path === r.tree)
    const shownLook = await read($, lookPicked)
    const { Box, Button, Code, Input, Select, Text } = $.ui.resolve(e)
    if (r.path === '') return <Text dimColor>Pick a file in the Explorer of a worktree.</Text>
    const isDesktop = e.surface === 'desktop'
    const key = fileKey(r)
    const doc = docs.get(key)
    const [dir, name] = splitPath(r.path)
    const kind = r.kind === '' ? undefined : KINDS[r.kind]
    const canEdit = isDesktop && r.isEditable && doc !== undefined
    const isDirty = open.some(one => fileKey(one) === key && one.isDirty)
    seenRows = e.props.scroll
    const pager = (at: string) =>
      r.pages > 1 && (
        <Box gap={1} alignItems="center">
          {r.page > 0 && <Button key={`${at}-back`} label="Previous" onPress={() => turnReading($, r.page - 1)} />}
          <Text dimColor>{`Part ${r.page + 1} of ${r.pages}`}</Text>
          {r.page < r.pages - 1 && <Button key={`${at}-next`} label="Next" onPress={() => turnReading($, r.page + 1)} />}
        </Box>
      )
    const askClose = (one: EditorTab) => (one.isDirty ? update($, closing, () => fileKey(one)) : closeTab($, fileKey(one)))
    const tabRow = (
      <Box flexWrap="wrap" {...(isDesktop ? { backgroundColor: t.bar } : { gap: 1 })}>
        {open.map(one => {
          const id = fileKey(one)
          const isOn = id === key
          const color = isDesktop ? { color: isOn ? t.tabText : t.idleText } : {}
          const title = `${one.isDirty ? '● ' : ''}${one.path.slice(one.path.lastIndexOf('/') + 1)}`

          return (
            <Box alignItems="center" {...(isDesktop && isOn ? { backgroundColor: t.tab } : {})}>
              <Button key={`tab:${id}`} plain label={`${one.path}${one.isDirty ? ', not saved' : ''}, ${one.branch}`} onPress={() => readTab($, one)}>
                <Box paddingLeft="md" paddingY="xs">
                  <Text weight={isOn ? 'semibold' : 'regular'} {...color}>{title}</Text>
                </Box>
              </Button>
              <Button key={`close:${id}`} plain label={`Close ${one.path}`} onPress={() => askClose(one)}>
                <Box paddingX="sm" paddingY="xs">
                  <Text {...color}>×</Text>
                </Box>
              </Button>
            </Box>
          )
        })}
      </Box>
    )
    let editor
    if (canEdit) {
      const props: EditorProps = {
        id: key, path: r.path, rev: doc.rev, text: doc.draft, top: Math.max(0, e.props.scroll.offset - EDITOR_TOP), rows: e.props.scroll.bodyRows,
        theme: t, find: query, jump: doc.jump, swap: doc.swap,
      }
      doc.props = props
      const count = doc.draft.split('\n').length
      const { Client } = $.ui.resolve(e as typeof e & { surface: 'desktop' })
      editor = (
        <Box mono position="relative" width="100%" height={count} backgroundColor={t.background}>
          <Box position="absolute" top={Math.max(0, Math.min(row, count - 1))} left={0} height={1}>
            <Button key="caret" plain label="Caret line" onPress={() => undefined}>
              <Text color={CLEAR}>·</Text>
            </Button>
          </Box>
          <Box position="absolute" top={0} left={0} width="100%" height={count}>
            <Client key="editor" module="./editor.tsx" props={props} width="100%" height={count} />
          </Box>
        </Box>
      )
    }

    let plainText = <Code path={r.path} source={r.text} startLine={r.startLine} />
    if (isDesktop && !canEdit && r.text !== '') {
      const { Client } = $.ui.resolve(e as typeof e & { surface: 'desktop' })
      const source = `@@ -${r.startLine} +${r.startLine} @@\n${r.text.split('\n').map(line => ` ${line}`).join('\n')}`
      plainText = (
        <Box flexDirection="column" width="100%">
          {codeParts(source, r.path, t, false, true).map((props, i) => (
            <Client key={`code:${i}`} module="./codeblock.tsx" props={props} width="100%" />
          ))}
        </Box>
      )
    }

    return (
      <Box flexDirection="column" gap={isDesktop ? 'xs' : 1}>
        {tabRow}
        {isClosing !== '' && open.some(one => fileKey(one) === isClosing) && (
          <Box alignItems="center" flexWrap="wrap" gap={1}>
            <Text color="warning">{`${isClosing.slice(isClosing.lastIndexOf('/') + 1)} has changes that are not saved.`}</Text>
            <Button key="close-save" label="Save and close" onPress={() => saveAndClose($, isClosing)} />
            <Button key="close-drop" label="Close without saving" onPress={() => dropAndClose($, isClosing)} />
            <Button key="close-stay" label="Cancel" onPress={() => update($, closing, () => '')} />
          </Box>
        )}
        <Box justifyContent="space-between" alignItems="center" flexWrap="wrap" gap={1}>
          <Text dimColor size="footnote" wrap="truncate-end">
            {[...(dir ? dir.split('/') : []), name].join(' › ')}
            {kind && <Text color={kind.color}>{`  ${kind.name}`}</Text>}
            {`  ${[r.branch, plural(canEdit ? doc.draft.split('\n').length : r.lines, 'line'), languageName(r.path), ...(canEdit ? [t.name] : [])].join(' · ')}`}
          </Text>
          <Box flexWrap="wrap" alignItems="center" gap={1}>
            {canEdit && isDirty && <Button key="save" label="Save" onPress={() => saveFile($, key, false)} />}
            {canEdit && isDirty && !r.isConflict && <Button key="revert" label="Discard changes" onPress={() => reloadFile($, key)} />}
            {kind && <Button key="changes" label="View changes" onPress={() => showChanges($, r.tree, r.path)} />}
            <Button key="in-tree" label="Show in tree" onPress={() => showInTree($, r.tree, r.path)} />
            <Button key="mention" label="Add to message" onPress={() => mention($, key)} />
            <Button key="copy" label="Copy path" onPress={press => $.ui.copy({ text: key, surface: press.surface })} />
            <Button key="editor-app" label="Open in VS Code" onPress={() => openInEditor($, key)} />
            {isDesktop && <Select key="look" value={shownLook} options={LOOKS} onSelect={picked => void pickLook($, picked).catch(ignoreUnload)} />}
          </Box>
        </Box>
        {canEdit && (
          <Box alignItems="center" flexWrap="wrap" gap={1}>
            {been.length > 0 && <Button key="trail-back" label="← Back" onPress={() => goBack($)} />}
            <Input
              key="find" placeholder="Find in file" value={query} submitLabel="next"
              onInput={text => void update($, find, () => text)} onSubmit={() => void findNext($, key)}
            />
            {query !== '' && (
              <Input
                key="replace" placeholder="Replace with" value={typed.get('replace') ?? ''} submitLabel="Replace"
                onInput={text => void typed.set('replace', text)}
                onSubmit={text => {
                  typed.set('replace', text)
                  void swapFound($, key, false)
                }}
              />
            )}
            {query !== '' && <Button key="replace-every" label="Replace all" onPress={() => swapFound($, key, true)} />}
            <Input key="line" placeholder="Line" value="" submitLabel="Go" onSubmit={text => void goToLine($, key, text)} />
            <Button key="definition" label="Go to definition" onPress={() => void goToDefinition($, key).catch(error => $.ui.toast(message(error)))} />
            <Button key="uses" label="Find usages" onPress={() => void findUses($, key).catch(error => $.ui.toast(message(error)))} />
          </Box>
        )}
        {canEdit && tree && defined.key === key && defined.places.length > 0 && (
          <Box flexDirection="column" {...(isDesktop ? { padding: 'sm' as const, borderStyle: 'round' as const, borderColor: 'promptBorder' as const } : {})}>
            <Box justifyContent="space-between" alignItems="center" gap={1}>
              <Text weight="semibold">{`${defined.word} is defined in ${plural(defined.total, 'place')}`}</Text>
              <Button key="definitions-close" label="Close" onPress={() => update($, definitions, () => NO_DEFINITIONS)} />
            </Box>
            {defined.places.map(one => (
              <Button key={`place:${one.path}:${one.line}`} plain label={`${one.path}, line ${one.line}`} onPress={() => goToPlace($, tree, one, defined.word.length)}>
                <Text wrap="truncate-end">
                  <Text>{`${one.path}:${one.line}`}</Text>
                  <Text dimColor mono size="footnote">{`  ${one.text}`}</Text>
                </Text>
              </Button>
            ))}
            {defined.total > defined.places.length && <Text dimColor size="footnote">{`and ${defined.total - defined.places.length} more. Find usages lists every place.`}</Text>}
          </Box>
        )}
        {canEdit && r.isConflict && (
          <Box alignItems="center" flexWrap="wrap" gap={1}>
            <Text color="warning">The file changed on disk since you began to edit it.</Text>
            <Button key="take-disk" label="Load the one on disk" onPress={() => takeDisk($, key)} />
            <Button key="keep-mine" label="Save mine over it" onPress={() => saveFile($, key, true)} />
          </Box>
        )}
        {r.isLoading && <Text dimColor>Reading file…</Text>}
        {r.note !== '' && <Text dimColor>{r.note}</Text>}
        {editor}
        {!canEdit && pager('text')}
        {!canEdit && r.text !== '' && plainText}
        {!canEdit && pager('text-end')}
      </Box>
    )
  })
}
