import type { ClientKeyEvent, ClientPointerEvent, ClientSurface } from 'claude-code'
import type { Theme } from '../types'
import {
  type Buffer, type Spot, besides, breakLine, clampSpot, columnAt, deleteLines, drawnColumn, duplicateLines, erase, erasePair, expand, hasSelection, indent, insert, move, moveLines,
  nameAt, newBuffer, range, selected, swapAll, swapNext, TAB, textOf, toggleComment, typeLetter, undo, wordAt, wordEdge,
} from './buffer'
import { commentMark, highlight, languageOf, type Piece } from './highlight'

/** What the hooks module hands the editor. A `rev` it has not seen means a new text; anything else leaves the typing alone. */
export type EditorProps = {
  id: string
  path: string
  rev: number
  text: string
  /** The first row on screen and how many show, so a long file is drawn only around there. */
  top: number
  rows: number
  theme: Theme
  find: string
  jump: { n: number; line: number; column: number; length: number }
  /** A replacement asked for in the pane's fields, made here so it can be undone here. */
  swap: { n: number; query: string; text: string; isAll: boolean }
  paste?: { born: number; n: number; text: string }
}
/** What the editor tells the hooks module. The counters only grow: of two posts in one frame, only the last arrives. */
export type EditorPost = { id: string; rev: number; born: number; text: string; line: number; saves: number; pastes: number; copies: number; copied: string; finds: number; word: string; looks: number; uses: number }

type Model = {
  id: string
  rev: number
  born: number
  buffer: Buffer
  left: number
  /** The column Up and Down aim for. */
  goal: number
  jumped: number
  pasted: number
  swapped: number
  saves: number
  pastes: number
  copies: number
  finds: number
  /** Times the definition, or the places a name is used, were asked for. */
  looks: number
  uses: number
  copied: string
  isDragging: boolean
  click: { at: number; line: number; column: number; count: number }
}
type State = { model: Model }

/** A drawing takes 100,000 characters written out; this leaves room for the rest of it. */
const ROOM = 70_000
const PIECE_COST = 95

let colored: { lines: string[]; key: string; pieces: Piece[][] } | undefined
function piecesOf(lines: string[], path: string) {
  const key = languageOf(path)
  if (colored?.lines !== lines || colored.key !== key) colored = { lines, key, pieces: highlight(lines.join('\n'), key) }

  return colored.pieces
}

export default function Editor(props: EditorProps, surface: ClientSurface<State>) {
  const { Box, Text } = surface.elements
  const { theme } = props
  let model = surface.state?.model
  const isNew = !model || model.id !== props.id || model.rev !== props.rev
  if (!model || isNew) {
    const isAgain = model?.id === props.id
    const buffer = newBuffer(props.text)
    if (model && isAgain) buffer.caret = buffer.anchor = clampSpot(buffer, model.buffer.caret)
    model = {
      id: props.id, rev: props.rev, born: Date.now() + Math.random(), buffer, left: 0, goal: -1, jumped: isAgain && model ? model.jumped : 0, pasted: 0,
      swapped: props.swap.n, saves: 0, pastes: 0, copies: 0, finds: 0, looks: 0, uses: 0, copied: '', isDragging: false, click: { at: 0, line: -1, column: -1, count: 0 },
    }
  }
  const m = model
  const b = m.buffer
  const post = () => {
    const told: EditorPost = {
      id: m.id, rev: m.rev, born: m.born, text: textOf(b), line: b.caret.line, saves: m.saves, pastes: m.pastes, copies: m.copies, copied: m.copied, finds: m.finds,
      word: nameAt(b), looks: m.looks, uses: m.uses,
    }
    surface.post(told)
  }
  const digits = Math.max(3, String(b.lines.length).length)
  const gutter = digits + 3
  const width = Math.max(10, (surface.columns || 100) - gutter - 1)
  const follow = () => {
    const at = drawnColumn(b.lines[b.caret.line]!, b.caret.column)
    if (at < m.left) m.left = Math.max(0, at - 10)
    else if (at > m.left + width - 2) m.left = at - width + 10
  }
  const changed = () => {
    follow()
    surface.setState({ model: m })
    post()
  }

  if (props.jump.n > m.jumped) {
    m.jumped = props.jump.n
    const from = { line: props.jump.line, column: props.jump.column }
    move(b, from, false)
    move(b, { ...from, column: from.column + props.jump.length }, true)
    follow()
  }
  if (props.paste && props.paste.born === m.born && props.paste.n > m.pasted) {
    m.pasted = props.paste.n
    insert(b, props.paste.text)
    follow()
    post()
  }
  if (props.swap.n > m.swapped) {
    m.swapped = props.swap.n
    const change = props.swap.isAll ? swapAll : swapNext
    change(b, props.swap.query, props.swap.text)
    follow()
    post()
  }
  if (isNew) surface.setState({ model: m })

  surface.onKey(event => {
    if (press(m, event, props, width)) changed()
  })
  surface.onPointer(event => {
    if (point(m, event, gutter)) changed()
  })

  const pieces = piecesOf(b.lines, props.path)
  const [from, to] = range(b)
  const isSelecting = hasSelection(b)
  const find = props.find.toLowerCase()
  const row = (i: number) => {
    const line = b.lines[i]!
    const drawn = expand(line)
    const seen = drawn.slice(m.left, m.left + width)
    const parts: unknown[] = []
    let at = 0
    for (const piece of pieces[i] ?? []) {
      const start = Math.max(at, drawnColumn(line, piece.from) - m.left)
      const end = Math.min(seen.length, drawnColumn(line, piece.to) - m.left)
      const style = theme.tokens[piece.kind]
      if (end <= start || !style || (style.color === theme.foreground && !style.isItalic)) continue
      if (start > at) parts.push(seen.slice(at, start))
      parts.push(<Text color={style.color} {...(style.isItalic ? { italic: true } : {})}>{seen.slice(start, end)}</Text>)
      at = end
    }
    if (at < seen.length) parts.push(seen.slice(at))
    /** A patch behind the letters from one drawn column to another. */
    const patch = (start: number, end: number, color: string) => {
      const [left, right] = [Math.max(0, start - m.left), Math.min(width, end - m.left)]

      return right > left && color !== '' && <Box position="absolute" top={0} left={gutter + left} width={right - left} height={1} backgroundColor={color} />
    }
    const isIn = isSelecting && i >= from.line && i <= to.line
    const matches: number[] = []
    if (find !== '') {
      const plain = line.toLowerCase()
      for (let f = plain.indexOf(find); f >= 0 && matches.length < 20; f = plain.indexOf(find, f + find.length)) matches.push(f)
    }
    const isActive = i === b.caret.line
    const caret = drawnColumn(line, b.caret.column) - m.left

    return {
      cost: 260 + seen.length + parts.length * PIECE_COST + (matches.length + Number(isIn)) * 150,
      node: (
        <Box position="relative" width="100%" height={1} flexShrink={0} {...(isActive && theme.line !== '' ? { backgroundColor: theme.line } : {})}>
          {matches.map(f => patch(drawnColumn(line, f), drawnColumn(line, f + find.length), theme.match))}
          {isIn &&
            patch(
              i === from.line ? drawnColumn(line, from.column) : 0,
              i === to.line ? drawnColumn(line, to.column) : drawn.length + 1,
              theme.selection,
            )}
          <Box position="absolute" top={0} left={0} width={gutter - 2} height={1} justifyContent="flex-end">
            <Text color={isActive ? theme.activeNumber : theme.number}>{String(i + 1)}</Text>
          </Box>
          <Box position="absolute" top={0} left={gutter} width={width} height={1}>
            <Text color={theme.foreground} wrap="clip" dir="ltr">
              {parts as never}
            </Text>
          </Box>
          {isActive && caret >= 0 && caret <= width && (
            <Box position="absolute" top={0} left={gutter + caret} width={0.2} height={1} backgroundColor={theme.cursor} />
          )}
        </Box>
      ),
    }
  }

  // From the middle of what shows outward, until the drawing is full.
  const count = b.lines.length
  const middle = Math.max(0, Math.min(count - 1, props.top + Math.floor(props.rows / 2)))
  const nodes = [row(middle)]
  let [first, last, cost] = [middle, middle, nodes[0]!.cost]
  while (first > 0 || last < count - 1) {
    const isUp = first > 0 && (last === count - 1 || middle - first <= last - middle)
    const next = row(isUp ? first - 1 : last + 1)
    cost += next.cost
    if (cost > ROOM) break
    if (isUp) {
      nodes.unshift(next)
      first--
    } else {
      nodes.push(next)
      last++
    }
  }

  return (
    <Box mono width="100%" height={count} position="relative" backgroundColor={theme.background} overflow="hidden">
      <Box position="absolute" top={first} left={0} width="100%" flexDirection="column">
        {nodes.map(one => one.node)}
      </Box>
    </Box>
  )
}

/** Answers whether the key did something. Command and Option arrive as the same `meta`. */
function press(m: Model, e: ClientKeyEvent, props: EditorProps, width: number) {
  const b = m.buffer
  const { caret } = b
  const isShift = e.shift === true
  const isCommand = e.meta === true || e.ctrl === true
  const key = e.key.length === 1 ? e.key.toLowerCase() : e.key
  const go = (spot: Spot) => {
    m.goal = -1
    move(b, spot, isShift)
  }
  const goRows = (rows: number) => {
    if (m.goal < 0) m.goal = drawnColumn(b.lines[caret.line]!, caret.column)
    const line = Math.max(0, Math.min(b.lines.length - 1, caret.line + rows))
    const isPast = caret.line + rows !== line
    move(b, { line, column: isPast ? (rows < 0 ? 0 : b.lines[line]!.length) : columnAt(b.lines[line]!, m.goal) }, isShift)
  }
  if (e.ctrl && e.meta && (key === 'up' || key === 'down')) {
    moveLines(b, key === 'up' ? -1 : 1)
    return true
  }
  const indentation = b.lines[caret.line]!.search(/\S|$/)
  switch (key) {
    case 'left':
      if (e.meta) go({ line: caret.line, column: caret.column > indentation ? indentation : 0 })
      else if (e.ctrl) go(wordEdge(b, caret, -1))
      else go(hasSelection(b) && !isShift ? range(b)[0] : besides(b, caret, -1))
      return true
    case 'right':
      if (e.meta) go({ line: caret.line, column: Infinity })
      else if (e.ctrl) go(wordEdge(b, caret, 1))
      else go(hasSelection(b) && !isShift ? range(b)[1] : besides(b, caret, 1))
      return true
    case 'up':
      if (e.meta) go({ line: 0, column: 0 })
      else goRows(-1)
      return true
    case 'down':
      if (e.meta) go({ line: b.lines.length - 1, column: Infinity })
      else goRows(1)
      return true
    case 'pageup':
    case 'pagedown':
      goRows((key === 'pageup' ? -1 : 1) * Math.max(1, props.rows - 4))
      return true
    case 'home':
      go(isCommand ? { line: 0, column: 0 } : { line: caret.line, column: caret.column > indentation ? indentation : 0 })
      return true
    case 'end':
      go(isCommand ? { line: b.lines.length - 1, column: Infinity } : { line: caret.line, column: Infinity })
      return true
  }
  m.goal = -1
  switch (key) {
    case 'backspace': {
      const before = b.lines[caret.line]!.slice(0, caret.column)
      const unit = /^ +$/.test(before) ? ((before.length - 1) % TAB) + 1 : 0
      if (!isCommand && erasePair(b)) return true
      if (isCommand) erase(b, wordEdge, -1)
      else if (unit > 1 && !hasSelection(b)) erase(b, (_, spot) => ({ line: spot.line, column: spot.column - unit }), -1)
      else erase(b, besides, -1)
      return true
    }
    case 'delete':
      erase(b, isCommand ? wordEdge : besides, 1)
      return true
    case 'return':
      if (isCommand) move(b, { line: caret.line, column: Infinity }, false)
      breakLine(b)
      return true
    case 'tab':
      if (isShift || hasSelection(b)) indent(b, isShift ? -1 : 1)
      else insert(b, ' '.repeat(TAB - (caret.column % TAB)))
      return true
    case 'space':
      if (isCommand) return false
      insert(b, ' ', 'type')
      return true
  }
  if (key === 'f12') {
    if (isShift) m.uses++
    else m.looks++
    return true
  }
  if (!isCommand) {
    if ([...e.key].length !== 1) return false
    typeLetter(b, e.key)
    return true
  }
  if (isShift && (key === 'd' || key === 'k')) {
    if (key === 'd') duplicateLines(b)
    else deleteLines(b)
    return true
  }
  switch (key) {
    case 's':
      m.saves++
      return true
    case 'v':
      m.pastes++
      return true
    case 'c':
    case 'x':
      // With nothing selected, the whole line, as VS Code does.
      if (!hasSelection(b)) {
        const line = b.lines[caret.line]!
        m.copied = `${line}\n`
        if (key === 'x') {
          const isLast = caret.line === b.lines.length - 1
          b.anchor = isLast ? { line: caret.line, column: 0 } : { line: caret.line, column: 0 }
          b.caret = isLast ? { line: caret.line, column: line.length } : { line: caret.line + 1, column: 0 }
          insert(b, '')
        }
      } else {
        m.copied = selected(b)
        if (key === 'x') insert(b, '')
      }
      m.copies++
      return true
    case 'a':
      b.anchor = { line: 0, column: 0 }
      b.caret = clampSpot(b, { line: b.lines.length - 1, column: Infinity })
      return true
    case 'z':
      undo(b, isShift ? 'future' : 'past')
      return true
    case 'y':
      undo(b, 'future')
      return true
    case 'g':
      m.finds++
      return true
    case '/':
      toggleComment(b, commentMark(props.path))
      return true
    case ']':
    case '[':
      indent(b, key === ']' ? 1 : -1)
      return true
  }
  // Option types letters such as ß and •.
  if (e.meta && !e.ctrl && [...e.key].length === 1 && e.key > '\x7f') {
    insert(b, e.key, 'type')
    return true
  }

  return false
}

function point(m: Model, e: ClientPointerEvent, gutter: number) {
  const b = m.buffer
  const spot = () => {
    const line = Math.max(0, Math.min(b.lines.length - 1, e.y))
    // Half a letter over lands after it.
    const drawn = Math.max(0, Math.round((e.fine?.x ?? e.x) - gutter) + m.left)

    return { line, column: columnAt(b.lines[line]!, drawn) }
  }
  if (e.type === 'down' && e.button === 'left') {
    const at = spot()
    m.goal = -1
    m.isDragging = true
    if (e.x < gutter - 1) {
      move(b, { line: at.line, column: 0 }, false)
      move(b, at.line === b.lines.length - 1 ? { line: at.line, column: Infinity } : { line: at.line + 1, column: 0 }, true)
      m.isDragging = false

      return true
    }
    const now = Date.now()
    const isAgain = now - m.click.at < 400 && m.click.line === at.line && Math.abs(m.click.column - at.column) < 2
    m.click = { at: now, ...at, count: isAgain ? m.click.count + 1 : 1 }
    if (e.alt) {
      move(b, at, false)
      m.looks++
      m.isDragging = false
    } else if (m.click.count === 1) move(b, at, e.shift === true)
    else {
      const [from, to] = m.click.count === 2 ? wordAt(b, at) : [{ line: at.line, column: 0 }, { line: at.line, column: Infinity }]
      move(b, from, false)
      move(b, to, true)
      m.isDragging = false
    }

    return true
  }
  if (e.type === 'move' && m.isDragging && e.button === 'left') {
    const at = spot()
    if (at.line === b.caret.line && at.column === b.caret.column) return false
    move(b, at, true)

    return true
  }
  if (e.type === 'up') m.isDragging = false

  return false
}
