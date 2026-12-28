/** A place in the text. */
export type Spot = { line: number; column: number }
type Past = { lines: string[]; caret: Spot; anchor: Spot }
/** The text being edited, with where the caret is and where the selection began. `auto` holds the closing marks put in by themselves after the caret. */
export type Buffer = Past & { past: Past[]; future: Past[]; lastEdit: string; auto: string }

const PAST_KEPT = 200
export const TAB = 4

export const newBuffer = (text: string, line = 0): Buffer => {
  const lines = text.split('\n')
  const spot = { line: Math.max(0, Math.min(line, lines.length - 1)), column: 0 }

  return { lines, caret: spot, anchor: spot, past: [], future: [], lastEdit: '', auto: '' }
}
export const textOf = (b: Buffer) => b.lines.join('\n')
const isBefore = (a: Spot, b: Spot) => a.line < b.line || (a.line === b.line && a.column < b.column)
export const range = (b: Buffer): [Spot, Spot] => (isBefore(b.anchor, b.caret) ? [b.anchor, b.caret] : [b.caret, b.anchor])
export const hasSelection = (b: Buffer) => b.anchor.line !== b.caret.line || b.anchor.column !== b.caret.column
export const clampSpot = (b: Buffer, spot: Spot): Spot => {
  const line = Math.max(0, Math.min(spot.line, b.lines.length - 1))

  return { line, column: Math.max(0, Math.min(spot.column, b.lines[line]!.length)) }
}

export function selected(b: Buffer) {
  const [from, to] = range(b)
  if (from.line === to.line) return b.lines[from.line]!.slice(from.column, to.column)

  return [b.lines[from.line]!.slice(from.column), ...b.lines.slice(from.line + 1, to.line), b.lines[to.line]!.slice(0, to.column)].join('\n')
}

export function move(b: Buffer, spot: Spot, isSelecting: boolean) {
  b.caret = clampSpot(b, spot)
  if (!isSelecting) b.anchor = b.caret
  b.lastEdit = ''
  b.auto = ''
}

/** Keeps how it was. Letters typed one after another are undone together. */
function remember(b: Buffer, edit: string) {
  if (edit === '' || edit !== b.lastEdit) {
    b.past.push({ lines: b.lines, caret: b.caret, anchor: b.anchor })
    if (b.past.length > PAST_KEPT) b.past.shift()
  }
  b.future = []
  b.lastEdit = edit
}

function replace(b: Buffer, from: Spot, to: Spot, text: string) {
  const added = text.split('\n')
  const tail = b.lines[to.line]!.slice(to.column)
  const last = added.length - 1
  const column = (last === 0 ? from.column : 0) + added[last]!.length
  added[0] = b.lines[from.line]!.slice(0, from.column) + added[0]!
  added[last] += tail
  b.lines = [...b.lines.slice(0, from.line), ...added, ...b.lines.slice(to.line + 1)]
  b.caret = b.anchor = { line: from.line + last, column }
}

export function insert(b: Buffer, text: string, edit = '') {
  remember(b, hasSelection(b) ? '' : edit)
  replace(b, ...range(b), text.replace(/\r\n?/g, '\n'))
}

const PAIRS: Record<string, string> = { '(': ')', '[': ']', '{': '}', '"': '"', "'": "'", '`': '`' }

/** Types one letter. An opening bracket or quote brings its closing one, or goes around what is selected. */
export function typeLetter(b: Buffer, letter: string) {
  const closer = PAIRS[letter]
  if (hasSelection(b)) {
    const [from, to] = range(b)
    insert(b, closer ? letter + selected(b) + closer : letter)
    b.auto = ''
    if (closer) {
      b.anchor = { line: from.line, column: from.column + 1 }
      b.caret = { line: to.line, column: to.column + (from.line === to.line ? 1 : 0) }
    }

    return
  }
  const line = b.lines[b.caret.line]!
  const [before, next] = [line[b.caret.column - 1] ?? '', line[b.caret.column] ?? '']
  if (b.auto !== '' && b.auto[0] === letter && next === letter) {
    b.caret = b.anchor = { line: b.caret.line, column: b.caret.column + 1 }
    b.auto = b.auto.slice(1)

    return
  }
  const isRoomy = next === '' || /[\s)\]},;:]/.test(next) || next === b.auto[0]
  // After a letter a quote is an apostrophe, and after a quote it closes or doubles it.
  const isOpening = closer !== undefined && isRoomy && (closer !== letter || !/[\w"'`\\]/.test(before))
  insert(b, isOpening ? letter + closer : letter, 'type')
  if (!isOpening) return
  b.caret = b.anchor = { line: b.caret.line, column: b.caret.column - 1 }
  b.auto = closer + b.auto
}

/** Takes away the empty pair the caret is in, if it was put in just now. */
export function erasePair(b: Buffer) {
  const { line, column } = b.caret
  const text = b.lines[line]!
  if (hasSelection(b) || b.auto === '' || text[column] !== b.auto[0] || PAIRS[text[column - 1] ?? ''] !== b.auto[0]) return false
  const auto = b.auto.slice(1)
  b.anchor = { line, column: column - 1 }
  b.caret = { line, column: column + 1 }
  insert(b, '')
  b.auto = auto

  return true
}

/** The first and last line the selection is on; one it only touches the start of is left out. */
function linesIn(b: Buffer): [number, number] {
  const [from, to] = range(b)

  return [from.line, to.line > from.line && to.column === 0 ? to.line - 1 : to.line]
}

export function duplicateLines(b: Buffer) {
  const [first, last] = linesIn(b)
  const count = last - first + 1
  remember(b, '')
  b.auto = ''
  b.lines = [...b.lines.slice(0, last + 1), ...b.lines.slice(first)]
  b.caret = { ...b.caret, line: b.caret.line + count }
  b.anchor = { ...b.anchor, line: b.anchor.line + count }
}

export function moveLines(b: Buffer, step: -1 | 1) {
  const [first, last] = linesIn(b)
  if (step < 0 ? first === 0 : last === b.lines.length - 1) return
  remember(b, '')
  b.auto = ''
  const lines = [...b.lines]
  const picked = lines.splice(first, last - first + 1)
  lines.splice(first + step, 0, ...picked)
  b.lines = lines
  const shift = (spot: Spot) => clampSpot(b, { line: spot.line + step, column: spot.column })
  ;[b.caret, b.anchor] = [shift(b.caret), shift(b.anchor)]
}

export function deleteLines(b: Buffer) {
  const [first, last] = linesIn(b)
  remember(b, '')
  b.auto = ''
  const lines = [...b.lines.slice(0, first), ...b.lines.slice(last + 1)]
  b.lines = lines.length > 0 ? lines : ['']
  b.caret = b.anchor = clampSpot(b, { line: first, column: b.caret.column })
}

const finder = (query: string) => new RegExp(query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'gi')
export const countOf = (text: string, query: string) => (query === '' ? 0 : [...text.matchAll(finder(query))].length)

/** Replaces the match that is selected, if one is, and selects the next one, from the caret on and around. */
export function swapNext(b: Buffer, query: string, text: string) {
  if (query === '') return
  if (selected(b).toLowerCase() === query.toLowerCase()) insert(b, text)
  const start = range(b)[1]
  for (let i = 0; i <= b.lines.length; i++) {
    const line = (start.line + i) % b.lines.length
    const match = [...b.lines[line]!.matchAll(finder(query))].find(one => i !== 0 || one.index >= start.column)
    if (!match) continue
    move(b, { line, column: match.index }, false)
    move(b, { line, column: match.index + match[0].length }, true)

    return
  }
}

/** Replaces every match, as one step to undo. */
export function swapAll(b: Buffer, query: string, text: string) {
  if (countOf(textOf(b), query) === 0) return
  remember(b, '')
  b.auto = ''
  b.lines = textOf(b).replace(finder(query), () => text).split('\n')
  b.caret = b.anchor = clampSpot(b, b.caret)
}

/** The name at the caret, or the one selected; a `$` before it is not part of it. */
export function nameAt(b: Buffer) {
  const [from, to] = hasSelection(b) ? range(b) : wordAt(b, b.caret)
  const name = from.line === to.line ? b.lines[from.line]!.slice(from.column, to.column).replace(/^\$+/, '') : ''

  return /^[\w\u0080-\uffff]{1,100}$/.test(name) ? name : ''
}

/** Where a word to the left or right ends. */
export function wordEdge(b: Buffer, spot: Spot, step: -1 | 1): Spot {
  const line = b.lines[spot.line]!
  if (step < 0) {
    if (spot.column === 0) return spot.line === 0 ? spot : { line: spot.line - 1, column: b.lines[spot.line - 1]!.length }
    const kept = line.slice(0, spot.column).replace(/(?:[\w$\u0080-\uffff]+|[^\w\s$\u0080-\uffff]+|)\s*$/, '')

    return { line: spot.line, column: kept.length }
  }
  if (spot.column === line.length) return spot.line === b.lines.length - 1 ? spot : { line: spot.line + 1, column: 0 }

  return { line: spot.line, column: spot.column + /^\s*(?:[\w$\u0080-\uffff]+|[^\w\s$\u0080-\uffff]+|)/.exec(line.slice(spot.column))![0].length }
}

export function wordAt(b: Buffer, spot: Spot): [Spot, Spot] {
  const line = b.lines[spot.line]!
  const from = spot.column - /[\w$\u0080-\uffff]*$/.exec(line.slice(0, spot.column))![0].length
  const to = spot.column + /^[\w$\u0080-\uffff]*/.exec(line.slice(spot.column))![0].length

  return [{ line: spot.line, column: from }, { line: spot.line, column: to }]
}

export const besides = (b: Buffer, spot: Spot, step: -1 | 1): Spot => {
  const line = b.lines[spot.line]!
  if (step < 0 && spot.column === 0) return spot.line === 0 ? spot : { line: spot.line - 1, column: b.lines[spot.line - 1]!.length }
  if (step > 0 && spot.column === line.length) return spot.line === b.lines.length - 1 ? spot : { line: spot.line + 1, column: 0 }
  // An emoji is two units long: step over it whole.
  const isPair = step > 0 ? /^[\ud800-\udbff][\udc00-\udfff]/.test(line.slice(spot.column)) : /[\ud800-\udbff][\udc00-\udfff]$/.test(line.slice(0, spot.column))

  return { line: spot.line, column: spot.column + step * (isPair ? 2 : 1) }
}

export function erase(b: Buffer, to: (b: Buffer, spot: Spot, step: -1 | 1) => Spot, step: -1 | 1) {
  const [from, end] = hasSelection(b) ? range(b) : step < 0 ? [to(b, b.caret, -1), b.caret] : [b.caret, to(b, b.caret, 1)]
  if (from.line === end.line && from.column === end.column) return
  remember(b, hasSelection(b) ? '' : 'erase')
  replace(b, from, end, '')
}

/** One step of indentation, as the file already does it. */
export function indentOf(b: Buffer) {
  const first = b.lines.find(line => /^(\t| {2,})\S/.test(line) && !/^ \*/.test(line))
  if (first === undefined) return ' '.repeat(TAB)

  return first.startsWith('\t') ? '\t' : ' '.repeat(first.search(/\S/) % 4 === 0 ? 4 : 2)
}

export function breakLine(b: Buffer) {
  const [from, to] = range(b)
  const line = b.lines[from.line]!
  const indent = /^[ \t]*/.exec(line.slice(0, from.column))![0]
  const isOpening = /[{([:]\s*$/.test(line.slice(0, from.column))
  const isClosing = /^\s*[})\]]/.test(b.lines[to.line]!.slice(to.column))
  const inner = isOpening ? indent + indentOf(b) : indent
  b.auto = ''
  insert(b, `\n${inner}${isOpening && isClosing ? `\n${indent}` : ''}`)
  if (isOpening && isClosing) b.caret = b.anchor = { line: b.caret.line - 1, column: inner.length }
}

function eachLine(b: Buffer, change: (line: string) => string) {
  const [from, to] = range(b)
  // A selection that only touches the start of its last line leaves that line out.
  const last = to.line > from.line && to.column === 0 ? to.line - 1 : to.line
  remember(b, '')
  const lines = [...b.lines]
  const moved = new Map<number, number>()
  for (let i = from.line; i <= last; i++) {
    lines[i] = change(b.lines[i]!)
    moved.set(i, lines[i]!.length - b.lines[i]!.length)
  }
  b.lines = lines
  const shift = (spot: Spot) => clampSpot(b, { line: spot.line, column: spot.column + (moved.get(spot.line) ?? 0) })
  ;[b.caret, b.anchor] = [shift(b.caret), shift(b.anchor)]
}

export function indent(b: Buffer, step: -1 | 1) {
  const unit = indentOf(b)
  eachLine(b, line => (step > 0 ? (line === '' ? line : unit + line) : line.replace(unit === '\t' ? /^(\t| {1,4})/ : new RegExp(`^(\\t| {1,${unit.length}})`), '')))
}

export function toggleComment(b: Buffer, mark: string) {
  if (mark === '') return
  const [from, to] = range(b)
  const lines = b.lines.slice(from.line, to.line + 1).filter(line => line.trim() !== '')
  const isOn = lines.length > 0 && lines.every(line => line.trimStart().startsWith(mark))
  const least = Math.min(...lines.map(line => line.search(/\S/)))
  eachLine(b, line => {
    if (line.trim() === '') return line
    if (!isOn) return `${line.slice(0, least)}${mark} ${line.slice(least)}`
    const at = line.indexOf(mark)

    return line.slice(0, at) + line.slice(at + mark.length).replace(/^ /, '')
  })
}

export function undo(b: Buffer, from: 'past' | 'future') {
  const step = b[from].pop()
  if (!step) return
  b[from === 'past' ? 'future' : 'past'].push({ lines: b.lines, caret: b.caret, anchor: b.anchor })
  Object.assign(b, step, { lastEdit: '', auto: '' })
}

/** The column drawn for a place in a line: a tab reaches the next stop. */
export function drawnColumn(line: string, column: number) {
  if (!line.includes('\t')) return column
  let drawn = 0
  for (let i = 0; i < column; i++) drawn += line[i] === '\t' ? TAB - (drawn % TAB) : 1

  return drawn
}
export function columnAt(line: string, drawn: number) {
  let column = 0
  while (column < line.length && drawnColumn(line, column + 1) <= drawn + 0.5) column++

  return column
}
export const expand = (line: string) => {
  if (!line.includes('\t')) return line
  let out = ''
  for (const letter of line) out += letter === '\t' ? ' '.repeat(TAB - (out.length % TAB)) : letter

  return out
}
