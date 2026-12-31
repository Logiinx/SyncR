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

// Rewatch's folders (VideoShelves.tsx), one of them dragged among them (videoDrag.ts shelfOrder). slots: the
// folders' places in their order, place: which one is free now (the others show around it), at: the mouse.
// Gives the free one from now on, and the folder it would go into: the one shown (its number among the
// others) whose middle half the mouse is on, if it takes it. Its sides: before or after it. What counts is
// where they show now, not where they were: the mouse on the free place always means that place.
export interface Spot { x: number; y: number; width: number; height: number }
const NEAR = 10 // px over and under a line that still count as on it
export function shelfSpot(slots: Spot[], place: number, at: { x: number; y: number }, { inColumn, takes }: {
  inColumn: boolean // the List layout: one under the other
  takes: (other: number) => boolean
}): { place: number; into: number | null } | null {
  let on = -1
  let nearest = { dx: Infinity, dy: NEAR }
  slots.forEach((slot, i) => {
    const dx = Math.max(slot.x - at.x, at.x - slot.x - slot.width, 0)
    const dy = Math.max(slot.y - at.y, at.y - slot.y - slot.height, 0)
    if (dy < nearest.dy || (dy === nearest.dy && dx < nearest.dx)) [on, nearest] = [i, { dx, dy }]
  })
  if (on < 0) return null // off them all
  if (on === place) return { place, into: null }
  const other = on < place ? on : on - 1
  const slot = slots[on]
  const part = inColumn ? (at.y - slot.y) / slot.height : (at.x - slot.x) / slot.width
  if (takes(other) && part > 1 / 4 && part < 3 / 4) return { place, into: other }
  return { place: part < 1 / 2 ? other : other + 1, into: null }
}
