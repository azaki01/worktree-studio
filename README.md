# Worktree Studio

A pane for Claude Code that shows the changes in every git worktree of the repository, not only the session's own.

In the Claude desktop app the pane opens by itself in the sidebar of each session in a git repository. The worktree the session is working in comes first, marked "(this session)", even when the session was started in the main checkout. Close the pane and new sessions leave it out; run `/worktrees`, `/studio` or `/wt` to bring it back, to bring it in front of the other tabs, or to open it in a terminal. In the app, **Worktree Studio** in the menu of a right-click on the conversation does the same.

The list puts this session's worktree first, then those with an open pull request, those without one and those with no changes, each group by its latest commit.

Each worktree is compared with the base branch of its open GitHub pull request, or with the repository's default branch when it has none. The comparison starts at the merge base and includes committed, uncommitted and untracked files. Pick a worktree to list its files, and a file to read its diff. Each file shows how it changed (A added, M modified, D deleted, R renamed, U untracked), its name, its folder dimmed, and its added and removed lines in aligned columns under the total. In a diff, the arrows between the hunks show 20 more of the hidden lines: ↓ goes on below the hunk above, ↑ goes up from the hunk under it, and ↕ shows all that is left. **Show full file** opens the whole file with its changes marked, and **Show changes only** goes back; **Open in editor** under a part of a diff opens the file at that change; a very long file comes in parts. The tabs switch to uncommitted changes only, to one commit at a time, or to one message at a time.

**Explorer** shows all the worktree's files as a tree, with changed files and the folders holding them marked. Its search looks in file names and in the text of every file, with Match case (`Aa`), Whole words and Regular expression (`.*`); pressing a line found opens the file there. Files git ignores, such as `vendor` and `.env`, are neither listed nor searched. **New file…** makes a file, and the folders named in its path; **⋯** on a row makes one there, renames or moves, and deletes to the Mac's Trash after asking. An open file keeps its tab, and what is not saved in it, under its new name. With a search on screen, **Replace in files…** says how many places it would change and in which files, then changes them at once; files with changes not saved are left alone. **Put it back** undoes a delete or a replacement.

Files open in the **Editor** tab, one tab per file, in the theme VS Code uses now; a change of theme there is picked up here. The usual keys work: Command-S saves, Command-Z and Shift-Command-Z undo and redo, Command-C, X and V copy, cut and paste, Command-/ comments, Command-] and [ indent (Tab moves the focus), Control-Left and Right go word by word, Command-G finds the next match. Control-Command-Up and Down move a line, Shift-Command-D doubles it and Shift-Command-K deletes it, and brackets and quotes close by themselves. Above the text you can find, replace, and go to a line (`120`, or `120:8` with a column). **Go to definition** (F12, or Option-click) opens the place that introduces the name at the caret, or lists the likely ones, and **Find usages** (Shift-F12) lists every place holding it; both search the text of the worktree's files, so they can miss or mix up names that are spelled alike. **← Back** returns. A dot marks changes that are not saved; closing asks about them, and they survive a reload of the mod. A file that changed on disk meanwhile is never written over without asking. Links, files over about 85,000 characters, and files that are not plain UTF-8 are read-only, and the editor itself is the desktop app's: elsewhere files are shown to read.

**By commit** starts with no commit selected, which shows the uncommitted changes, and lists the branch's own commits, newest first. **By message** lists the messages you sent, in any session with this mod, that changed files on the worktree's branch, and shows what each one changed, committed or not. A message starts when it reaches Claude and ends at your next one, so work a background task finishes later still counts to it. When the branch was rebased in between, files only the base changed are left out. Changes made by hand, or by another session in the same worktree, while a message is being worked on are counted to it.

To know this, the mod saves the state of the files as git objects when a message comes and when its turn ends. Your files, branches and index are not touched. New files over 5 MB are left out, and records are dropped after 13 days, before git cleans those objects up. The start of each message's text is kept in the mod's own storage on this computer.

## Install

At the prompt of a terminal session:

```
/plugin install worktree-studio --marketplace azaki01/worktree-studio
```

From a shell:

```
claude plugin install worktree-studio --marketplace azaki01/worktree-studio
```

In the desktop app: click **+** next to the prompt box, then **Plugins**, **Add marketplace** with `azaki01/worktree-studio`, then **Add plugin**. Restart the app afterwards.

## Reviewing

An open file is shown on its own under a bar with its place among them. In the desktop app, click the bar or anywhere in the code once, and the left and right arrow keys go to the previous and next file, up and down scroll it, and Page Up, Page Down and Space scroll further; Escape, or a click elsewhere, gives the keys back. The files next to the open one are read ahead, so they show at once. The arrows at the bar's ends and **Previous file** and **Next file** do the same, and **All files** returns to the list.

**Comment**, under each part of a diff, lets you press a line, or two for all between them, and write what should change. Comments gather at the top of the worktree; **Add to message** puts them in your message box with file, lines and code, for you to send.

Code takes the whole width of the pane, and long lines go on below themselves. In the desktop app it is drawn in the theme VS Code uses. **Side by side** draws the old and new code next to each other, line by line, when the pane is at least 80 characters wide; a narrower pane shows one below the other.

**Undo this message**, in By message, takes back what that message changed and keeps later edits. A file whose same lines changed since is left as it is and named. Commits are not touched: undoing something committed shows as a new uncommitted change. **Put it back** reverses it, until you open another worktree.

A row shows its PR's state: checks, review, and conflicts with its base. It also shows how many commits it is behind, and which other worktrees change the same files (the first 1,500 files of each are compared). **Check for conflicts**, in an open worktree, tries the merge without touching any files; it looks at commits only, not at uncommitted changes. The list is folded to one line; press its title to unfold it, and a worktree in it to open that one. The check also runs by itself when you open a worktree, and a red flag beside the number of worktrees says how many conflict.

## Changing a branch

In **Uncommitted**, tick files, write a message and press **Commit** (or Command-Return) or **Commit and push**. Only the ticked files go in, as they are on disk, whatever else is staged. **Discard changes**, in an open file, asks first and can be put back.

**Push** says what goes up and asks first. After a rebase it offers to replace the branch on GitHub, says when that would lose commits, and does it only while the branch there is still as it was shown. The default branch is never pushed from here.

**Update from** its base, for a branch with an open PR, does what GitHub's "Update branch" does: it reads the latest base from GitHub, merges it into the branch, and pushes. It asks first. If there is a conflict nothing is changed, and the files are named. Your local copy of the base branch is not needed and not touched.

**Rebase** moves the branch onto its base. It needs all changes committed, and when anything conflicts the branch is left exactly as it was, with the conflicting files named. **Put it back** returns to the old commits. Do not rebase or undo while Claude is working in that worktree.

**New** makes a worktree from a new branch, an existing one or a PR (`#123` or its link). It can copy the main checkout's ignored `.env` files and then run a command, such as `composer install`, which is shown for you to change before it runs. The folder goes in `.claude/worktrees` when the repository uses or ignores that, else in a folder next to the checkout.

**Clean up** picks the worktrees whose PR was merged or closed and asks before deleting them, as **Select** does.

`/studio user service` opens the file that fits, or shows the Explorer when several do. The Explorer lists the files you opened last.

## Managing worktrees

**Actions**, on each row and inside an open worktree, is a dropdown with **Open in VS Code**, **Open pull request**, **Copy branch name**, **Push**, **Update from** the base, **Rebase**, **Lock** and **Delete**.

**Delete** removes the worktree's folder and its local branch; the branch on the remote stays, and so does the repository's default branch. It first says what would be lost (uncommitted files, commits that are not pushed and on no other branch) and which programs are running in the folder, and waits for a second press. The main checkout, the session's own worktree and locked worktrees cannot be deleted.

**Colors** picks light or dark for the whole Claude app, chat included, and for code and the editor: **System** (with the Mac, changing as it does), **Light** or **Dark**. **VS Code theme** (the default) leaves the app as it is and draws code in your VS Code theme. Light and Dark draw code in your own VS Code theme of that kind when you have one, else VS Code's own, and work without VS Code too. The pick is kept, and other open sessions take it within 15 seconds. The app holds one theme at a time, so a pick replaces a theme another mod has set.

**Open in VS Code** opens the worktree's folder as a window of VS Code, or brings its window to the front.

**Lock** protects a worktree with git's own lock (`git worktree lock`): neither this pane nor `git worktree remove --force` deletes it until you press **Unlock**.

**Select** ticks several worktrees to delete them with one confirmation, which lists what each would lose. "Keep the … with warnings" leaves out those with uncommitted files, commits nothing else holds or a program running in them. One that changes after the question, or that git refuses to remove, is kept and named.

While the pane is showing it updates by itself: an open worktree every 5 seconds, the list a few worktrees at a time, and every 30 seconds once nothing has happened for 2 minutes. Open pull requests and base branches are read from the remote when the pane opens, every 5 minutes after that, and when you press Refresh.

It needs `git`, and the GitHub CLI (`gh`) signed in to find pull requests. It is made for macOS: opening VS Code, reading its theme and pasting in the editor use the Mac's own commands and folders.

It changes your repository only when you ask, with the buttons described above and by saving, making, renaming, deleting or replacing in files. By itself it updates `origin/<base branch>` for the branches it compares with and saves the git objects described above. It sends nothing anywhere but to your git remote and GitHub, and it watches tool calls only to see which worktree a message works in; it never approves or changes one.

## License

MIT, see [LICENSE](LICENSE).
