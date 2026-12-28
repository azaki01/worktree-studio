import type { ClientSurface } from 'claude-code'

/** What the hooks module hands the bar: the open file, or none (`at` is -1) while the list shows; `empty` is said when there are no files. */
export type BrowserProps = { at: number; count: number; name: string; empty: string }
/** Files `moved` and presses `scrolled`, summed since `born`: of two posts in one frame, only the last arrives. The code of a file tells the same. */
export type BrowserPost = { born: number; moved: number; scrolled: number }

type State = BrowserPost & { over: -1 | 0 | 1 }

/** An arrow's room, in cells. */
const ARROW = 5

/**
 * The bar over the changed files. It is a module of its own, as is each block of code,
 * because only one of those hears the arrow keys, from a click on it until a click elsewhere or Escape.
 */
export default function Browser(props: BrowserProps, surface: ClientSurface<State>) {
  const { Box, Text } = surface.elements
  const state = surface.state ?? { born: Date.now() + Math.random(), moved: 0, scrolled: 0, over: 0 }
  if (!surface.state) surface.setState(state)
  const step = (by: number, scroll = 0) => {
    // Several keys may come before the next drawing, so the state itself is moved on.
    state.moved += by
    state.scrolled += scroll
    surface.setState(state)
    surface.post({ born: state.born, moved: state.moved, scrolled: state.scrolled })
  }
  surface.onKey(event => {
    if (event.ctrl || event.meta || event.shift) return
    if (event.key === 'left') step(-1)
    if (event.key === 'right') step(1)
    if (event.key === 'up') step(0, -1)
    if (event.key === 'down') step(0, 1)
  })
  /** The arrow a column belongs to, or 0 between them. */
  const sideOf = (x: number) => (x < ARROW ? -1 : surface.columns > 0 && x >= surface.columns - ARROW ? 1 : 0)
  surface.onPointer(event => {
    const side = event.type === 'leave' ? 0 : sideOf(event.x)
    if (event.type === 'down' && side !== 0) step(side)
    else if (side !== state.over) {
      state.over = side
      surface.setState(state)
    }
  })
  const isOpen = props.at >= 0
  const place = `${props.at + 1} / ${props.count}`
  // The file's own row names it right below, so a bar too narrow for the whole name leaves it out.
  const hasName = surface.columns === 0 || surface.columns >= props.name.length + place.length + 2 * ARROW + 4
  const arrow = (sign: string, side: -1 | 1, isLive: boolean) => (
    <Box width={ARROW} flexShrink={0} justifyContent="center" {...(isLive && state.over === side ? { backgroundColor: 'userMessageBackgroundHover' as const } : {})}>
      <Text dimColor={!isLive || state.over !== side}>{isLive ? sign : ' '}</Text>
    </Box>
  )

  return (
    <Box width="100%" height={1}>
      {arrow('←', -1, props.count > 0 && props.at !== 0)}
      <Box flexGrow={1} flexShrink={1} minWidth={0} justifyContent="center" gap={2}>
        {isOpen && !hasName ? null : (
          <Text dimColor={!isOpen} bold={isOpen}>
            {isOpen ? props.name : props.count === 0 ? props.empty : surface.columns >= 50 ? 'Click here to browse with the arrow keys' : 'Browse with arrow keys'}
          </Text>
        )}
        {isOpen ? <Text dimColor>{place}</Text> : null}
      </Box>
      {arrow('→', 1, props.at < props.count - 1)}
    </Box>
  )
}
