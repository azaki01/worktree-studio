export type Pull = { number: number; head: string; base: string; url: string; isDraft: boolean }

/** A branch's pull request as GitHub has it; merged and closed ones too. */
export type PullInfo = {
  number: number
  state: 'OPEN' | 'MERGED' | 'CLOSED'
  isDraft: boolean
  url: string
  /** Empty when it has no checks. */
  checks: '' | 'passed' | 'failed' | 'running'
  failed: number
  review: '' | 'approved' | 'changes'
  isConflicting: boolean
}

export type Worktree = {
  path: string
  name: string
  /** Empty when the worktree is on a detached HEAD. */
  branch: string
  isCurrent: boolean
  /** Where the session is working, which can be another worktree than the one it was started in. */
  isActive: boolean
  /** The repository's own checkout, which git never removes. */
  isMain: boolean
  /** Git refuses to remove a locked worktree. `lockReason` is empty when none was given. */
  isLocked: boolean
  lockReason: string
  pull: Pull | null
  /** The branch it is compared with, as the person knows it (`master`). */
  base: string
  /** The commit the comparison starts from; empty when `error` is set. */
  from: string
  files: number
  added: number
  removed: number
  uncommitted: number
  /** When its last commit was made; 0 when that could not be read. */
  committedAt: number
  /** Commits of the base this branch does not have. */
  behind: number
  /** The files it changes, at most NAMES_KEPT, for telling where two worktrees meet. */
  names: string[]
  /** True once its pull request was merged or closed. */
  isDone: boolean
  error: string
}

export type Overview = {
  trees: Worktree[]
  pulls: Pull[]
  /** The pull request of each worktree's branch. */
  infos: Record<string, PullInfo>
  /** When open PRs and base branches were last read from the remote; 0 before that. */
  syncedAt: number
  pullsError: string
  /** Why the checks and reviews of pull requests are missing, or ''. */
  infosError: string
  fetchError: string
  error: string
  isLoading: boolean
  isSyncing: boolean
}

export type Scope = 'all' | 'uncommitted' | 'commit' | 'message' | 'explore'

/** The files of a worktree at one moment, as a git tree, and the commit it was on. */
export type Snapshot = { tree: string; head: string }

/** What one message of the person changed in one worktree. */
export type Message = {
  id: string
  branch: string
  session: string
  text: string
  at: number
  from: Snapshot
  to: Snapshot
}

/** One commit or message to look at by itself, from one state of the files to another. */
/** `note` is what the label has no room for. */
export type Step = { id: string; label: string; note: string; from: string; to: string; heads: { from: string; to: string } | null }

/** Newest first. */
export type Steps = { key: string; list: Step[]; error: string }

/** Added, modified, deleted, renamed, or new and not yet tracked. */
export type ChangeKind = 'A' | 'M' | 'D' | 'R' | 'U'

export type FileChange = {
  path: string
  kind: ChangeKind
  /** The name before a rename; empty otherwise. */
  from: string
  added: number
  removed: number
  isBinary: boolean
  isUntracked: boolean
}

/** Lines of the file as it is now, both ends included, from 1. */
export type LineRange = { from: number; to: number }

/** The file the arrow keys are at, while the one before it is still on screen. */
export type Aim = { key: string; path: string }
export type View = {
  tree: string
  scope: Scope
  /** The commit or message picked; empty for no commit (the uncommitted changes), or the newest message. */
  step: string
  file: string
  filter: string
  /** Which page of the file list, and of the open file's diff, from 0. */
  listPage: number
  diffPage: number
  /** Whether the open file is shown in full, not only near its changes. */
  isWhole: boolean
  /** Unchanged lines of the open file shown beyond the usual three around a change. */
  revealed: LineRange[]
}

/** One hunk, with the hidden lines just before it, and after it when it is the file's last. */
export type Hunk = { text: string; above: LineRange | null; below: LineRange | null }

/** `key` says which tree, scope and file an answer is for, so a late one is dropped. */
export type Files = { key: string; list: FileChange[]; error: string; isLoading: boolean }
export type FileDiff = { key: string; hunks: Hunk[]; page: number; pages: number; note: string; hidesLines: boolean; isLoading: boolean }

/** One line of the explorer. `folder` is where a found file is; `changed` counts the changed files in a folder. */
export type Row = {
  path: string
  name: string
  folder: string
  depth: number
  isFolder: boolean
  isOpen: boolean
  kind: ChangeKind | ''
  changed: number
}

/** What the person has unfolded and searched for in the explorer of one worktree. */
export type Browse = { tree: string; open: string[]; query: string; isCased: boolean; isWhole: boolean; isPattern: boolean }

/** The lines holding what was searched for. `from` and `to` mark it within `text`; `column` is its place in the file's line. */
export type FoundLine = { line: number; text: string; from: number; to: number; column: number }
export type Found = {
  /** What it answers; other results than the wanted ones are stale. */
  key: string
  files: { path: string; lines: FoundLine[] }[]
  total: number
  /** True when there was more than is kept. */
  isCut: boolean
  isLoading: boolean
  error: string
}

/** One place in the code; lines from 1, columns from 0. */
export type Place = { path: string; line: number; column: number; text: string }
/** The places that may define a name, when there is more than one. `key` is the file it was asked from. */
export type Definitions = { key: string; word: string; places: Place[]; total: number }
/** What is being done to a file or folder of the explorer; `path` is '' for the worktree itself. */
export type Chore = { tree: string; path: string; isFolder: boolean; kind: '' | 'menu' | 'new' | 'rename'; error: string; isWorking: boolean }

export type TokenKind =
  | 'comment' | 'string' | 'number' | 'keyword' | 'storage' | 'function' | 'type' | 'variable' | 'self' | 'property' | 'constant' | 'literal'
  | 'operator' | 'tag' | 'attribute' | 'key' | 'style' | 'heading'
export type TokenStyle = { color: string; isItalic: boolean }
/** Whose colors the code is drawn in: VS Code's theme, or light or dark, picked here or by the Mac. */
export type Look = 'vscode' | 'system' | 'light' | 'dark'
/** What the editor draws with, from the theme VS Code uses. An empty color is not drawn. */
export type Theme = {
  name: string
  tokens: Partial<Record<TokenKind, TokenStyle>>
  background: string
  foreground: string
  line: string
  selection: string
  match: string
  cursor: string
  number: string
  activeNumber: string
  bar: string
  tab: string
  tabText: string
  idleText: string
  border: string
}

/** One file open in the editor. */
export type EditorTab = { tree: string; branch: string; path: string; kind: ChangeKind | ''; isDirty: boolean }
/** Changes not saved yet, by the file's whole path; `saved` is the file as it was when they began. */
export type Drafts = Record<string, { saved: string; draft: string }>
export type Explorer = { tree: string; query: string; rows: Row[]; hidden: number; total: number; error: string }

/** The file shown in the tab of its own. */
export type Reading = {
  tree: string
  branch: string
  path: string
  kind: ChangeKind | ''
  text: string
  startLine: number
  lines: number
  page: number
  pages: number
  note: string
  isLoading: boolean
  /** True when the editor can take it; `note` says why not. */
  isEditable: boolean
  /** True when the file changed on disk under changes not saved. */
  isConflict: boolean
  /** Counts the texts the editor was handed, so it knows when to start over. */
  rev: number
  /** The line to show, or 0. */
  line: number
}

export type RemovalStep = 'none' | 'checking' | 'asking' | 'deleting'

/** What deleting a worktree would lose, as last checked. */
export type Cost = {
  path: string
  uncommitted: number
  /** The local branch deleted with it; empty when there is none, or it is the default branch. */
  branch: string
  /** Commits that no other branch, remote branch or tag holds. */
  commits: number
  /** Programs running inside the folder. */
  usedBy: string[]
}

/** Deleting one worktree from its row, and how far it has got. */
export type Removal = Cost & {
  step: RemovalStep
  error: string
  /** What the last delete did, shown over the list. */
  done: string
}

/** Deleting several worktrees at once. */
export type Bulk = {
  isOn: boolean
  /** The paths ticked in the list. */
  picked: string[]
  step: RemovalStep
  /** One for each worktree the question is about. */
  costs: Cost[]
  /** How many have been dealt with while deleting. */
  progress: number
  done: string
  /** Why each worktree that was not deleted is still there. */
  problems: string[]
}

/** What a finished job can be taken back with: two states of the files, or two commits. */
export type Back = { kind: 'files' | 'head'; from: string; to: string; files: string[] }

/** One change to a worktree that is asked about before it is made. */
export type Job = {
  tree: string
  kind: '' | 'undo' | 'discard' | 'rebase' | 'update' | 'push' | 'commit' | 'back' | 'trash' | 'replace'
  step: 'none' | 'checking' | 'asking' | 'working'
  title: string
  notes: string[]
  warnings: string[]
  confirm: string
  error: string
  done: string
  /** What was agreed to: two states or commits, and the files. */
  from: string
  to: string
  files: string[]
  replaced: number
  /** For an update: where the branch is on GitHub. */
  remote: string
  back: Back | null
}

/** The commit being written. `left` are the files not to go in. */
export type Draft = { tree: string; left: string[] }

/** The form for a new worktree. */
export type Creation = {
  isOn: boolean
  isNew: boolean
  base: string
  hasEnv: boolean
  /** What it is doing, or '' while the form can be filled in. */
  doing: string
  error: string
  done: string
}

export type Comment = {
  id: number
  tree: string
  branch: string
  path: string
  from: number
  to: number
  /** True when the lines were removed, so the numbers are the old ones. */
  isOld: boolean
  code: string
  text: string
}

/** The hunk whose lines are being picked for a comment, as it was when the picking began; -1 for no line yet. */
export type Picking = { key: string; path: string; source: string; first: number; last: number; page: number }

/** Where the open worktree would conflict with others, by their paths. */
export type Clashes = { tree: string; isLoading: boolean; found: Record<string, { files: string[]; error: string }> }

declare module 'claude-code' {
  interface PluginState {
    'worktree-studio': {
      overview: Shaped<Overview>
      view: Shaped<View>
      steps: Shaped<Steps>
      files: Shaped<Files>
      diff: Shaped<FileDiff>
      browse: Shaped<Browse>
      explorer: Shaped<Explorer>
      reading: Shaped<Reading>
      tabs: Shaped<EditorTab[]>
      drafts: Shaped<Drafts>
      theme: Shaped<Theme>
      look: Shaped<Look>
      found: Shaped<Found>
      caret: Shaped<number>
      find: Shaped<string>
      menuTurn: Shaped<number>
      closing: Shaped<string>
      job: Shaped<Job>
      draft: Shaped<Draft>
      creation: Shaped<Creation>
      comments: Shaped<Comment[]>
      picking: Shaped<Picking>
      clashes: Shaped<Clashes>
      aim: Shaped<Aim>
      isSplit: Shaped<boolean>
      isMeetingFolded: Shaped<boolean>
      isMarked: Shaped<boolean>
      chore: Shaped<Chore>
      definitions: Shaped<Definitions>
      trail: Shaped<{ tree: string; path: string; line: number }[]>
      recent: Shaped<{ tree: string; path: string }[]>
      removal: Shaped<Removal>
      bulk: Shaped<Bulk>
    }
  }
}
