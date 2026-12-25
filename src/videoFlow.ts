// The Video tab's folder buttons sit on lines that wrap (index.css .video-chips). Where each one of a
// line's items goes, for a folder dragged to another place (videoDrag.ts dragFolder): the ones after
// it can end up on another line, as their widths differ. widths: the items', in their order (margins
// included). left is from the line's start, row counts from 0.
const ROUNDING = 0.5 // px: measured widths can be a hair over what the browser fits

export function flowPlaces(widths: number[], room: number, gap: number) {
  let left = 0
  let row = 0
  return widths.map((width) => {
    if (left > 0 && left + width > room + ROUNDING) {
      left = 0
      row++
    }
    const place = { left, row }
    left += width + gap
    return place
  })
}

// How far each item slides when the one at `from` goes to `to` (its place among all of them once
// moved): to its spot in the new order, in the items' own order. rowStep: a line's height and its gap.
export function flowMoves(widths: number[], from: number, to: number, room: number, gap: number, rowStep: number) {
  const order = widths.map((_, i) => i).filter((i) => i !== from)
  order.splice(to, 0, from)
  const before = flowPlaces(widths, room, gap)
  const after = flowPlaces(order.map((i) => widths[i]), room, gap)
  return widths.map((_, i) => {
    const now = after[order.indexOf(i)]
    return { x: now.left - before[i].left, y: (now.row - before[i].row) * rowStep }
  })
}
