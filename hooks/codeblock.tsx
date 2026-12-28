import type { ClientSurface } from 'claude-code'
import { type CodeProps, costOf, piecesFor, rowsOf } from './code'
import type { BrowserPost } from './browser'
import { type DiffLine, linesOf } from './lines'
import type { Piece } from './highlight'

const ADDED = '#2ea04333'
const REMOVED = '#f8514933'
/** Room left for the numbers and boxes of a drawing once the colors have had theirs. */
const COLORED_CHARS = 88_000

/** How a key moves: files on, or presses of an arrow down. */
const MOVES: Record<string, [moved: number, scrolled: number]> = {
  left: [-1, 0], right: [1, 0], up: [0, -1], down: [0, 1], pageup: [0, -8], pagedown: [0, 8], space: [0, 8],
}

/**
 * A stretch of code as wide as its room, long lines going on below themselves. A click on
 * it takes the keys, so the arrows work from anywhere in the file and not from the bar alone.
 */
export default function CodeBlock(props: CodeProps, surface: ClientSurface<BrowserPost>) {
  const { Box, Text } = surface.elements
  const state = surface.state ?? { born: Date.now() + Math.random(), moved: 0, scrolled: 0 }
  if (!surface.state) surface.setState(state)
  if (props.hasKeys) {
    surface.onKey(event => {
      const [moved, scrolled] = MOVES[event.key] ?? [0, 0]
      if (event.ctrl || event.meta || event.shift || (moved === 0 && scrolled === 0)) return
      state.moved += moved
      state.scrolled += scrolled
      surface.setState(state)
      surface.post({ born: state.born, moved: state.moved, scrolled: state.scrolled })
    })
  }
  const lines = linesOf(props.source)
  const pieces = piecesFor(lines, props.path)
  const heading = props.source.split('\n', 1)[0]!.replace(/^@@.*?@@ ?/, '')
  let spent = 0

  const colored = (text: string, own: Piece[]) => {
    const parts: unknown[] = []
    let at = 0
    for (const piece of own) {
      const color = props.colors[piece.kind]
      if (!color || color === props.foreground || piece.from < at) continue
      if (piece.from > at) parts.push(text.slice(at, piece.from))
      parts.push(<Text color={color}>{text.slice(piece.from, piece.to)}</Text>)
      at = piece.to
    }
    if (at < text.length) parts.push(text.slice(at))

    return parts
  }
  const cell = (line: DiffLine | undefined, number: number, width: '50%' | '100%') => {
    if (!line) return <Box width={width} minWidth={0} backgroundColor="#80808014" />
    spent += costOf(line, pieces.get(line)?.length ?? 0)
    const own = spent > COLORED_CHARS ? [] : pieces.get(line) ?? []
    const tint = line.sign === '+' ? ADDED : line.sign === '-' ? REMOVED : undefined

    return (
      <Box width={width} minWidth={0} gap={1} {...(tint ? { backgroundColor: tint } : {})}>
        <Box width={props.digits + 1} flexShrink={0} justifyContent="flex-end">
          <Text color={props.number}>{String(number)}</Text>
        </Box>
        {!props.isPlain && (
          <Box width={1} flexShrink={0}>
            <Text color={props.foreground}>{line.sign}</Text>
          </Box>
        )}
        <Box flexGrow={1} flexShrink={1} minWidth={0}>
          <Text color={props.foreground} wrap="wrap" dir="ltr">{(line.text === '' ? ' ' : colored(line.text, own)) as never}</Text>
        </Box>
      </Box>
    )
  }

  return (
    <Box mono flexDirection="column" width="100%" backgroundColor={props.background}>
      {props.isFirst && heading !== '' && <Box paddingX={1}><Text color={props.number} wrap="truncate-end">{heading}</Text></Box>}
      {rowsOf(lines, props.isSplit).map(row =>
        props.isSplit ? (
          <Box width="100%" alignItems="stretch">
            {cell(row.old, row.old?.old ?? 0, '50%')}
            {cell(row.new, row.new?.new ?? 0, '50%')}
          </Box>
        ) : (
          cell(row.old ?? row.new, row.old ? row.old.old : row.new!.new, '100%')
        ),
      )}
    </Box>
  )
}
