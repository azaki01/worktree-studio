/** Rows a press of Up or Down moves the pane, and the rows from one mark to the next. */
export const SCROLL_ROWS = 3
/** Marks to each side of where the pane stands: as far as one move goes. */
const REACH = 20

const nearest = (row: number) => Math.max(0, Math.round(row / SCROLL_ROWS) * SCROLL_ROWS)

/** The rows that have a mark while the pane shows from `offset` on. */
export function marksAround(offset: number) {
  const middle = nearest(offset)
  const rows = Array.from({ length: 2 * REACH + 1 }, (_, i) => middle + (i - REACH) * SCROLL_ROWS)

  return rows.filter(row => row >= 0)
}

/** The marked row to go to for a move of `rows` from `offset`. */
export function markFor(offset: number, rows: number) {
  if (offset <= 0 && rows < 0) return offset
  const marks = marksAround(offset)

  return Math.max(marks[0]!, Math.min(marks.at(-1)!, nearest(offset + rows)))
}
