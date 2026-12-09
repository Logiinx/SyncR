import { useRef, type CSSProperties, type MouseEvent as ReactMouseEvent, type PointerEvent as ReactPointerEvent } from 'react'
import { currentZoom } from './appearance'
import { useLocalState } from './localState'

// To watch's side columns, their widths dragged on their line next to the list, like the Board's edge:
// the Queue (user, 2026-12-09, mockup video-space-queue.html A2 + A3: wider = bigger pictures,
// narrower = more cards per line in the list) and the column of names (user, 2026-12-09, "like the
// Queue"). Double-click a line: back to the automatic width. Remembered on this PC.
// index.css (.video-toc) keeps the same limits when the window changes.
const LIST_KEEPS = 420 // the list's width at least
const EDGE_OUT = 6 // the zone that grabs a line: page pixels on the list's side
const EDGE_IN = 3 // and on the column's own side (its scrollbar can be there)

type Side = 'left' | 'right'
type Part = 'queue' | 'names'
const PARTS: Record<Part, { min: number; max: number; column: string; variable: string; mark: string }> = {
  // its pictures stay 100 px, where the longest time still fits at 10 px
  queue: { min: 230, max: Infinity, column: ':scope > .video-queue-column', variable: '--queue-width', mark: 'queue-edge' },
  names: { min: 150, max: 400, column: ':scope > .video-toc-side', variable: '--names-width', mark: 'names-edge' },
}

// queueSide: where the Queue is, or null when it's not on a side (no dragging it then);
// namesSide: where the column of names is
export function useColumnWidths(queueSide: Side | null, namesSide: Side) {
  const [queueWidth, setQueueWidth] = useLocalState<number | null>('syncr.video.queueWidth', null)
  const [namesWidth, setNamesWidth] = useLocalState<number | null>('syncr.video.namesWidth', null)
  const drag = useRef<{ part: Part; startX: number; startWidth: number; most: number; last: number } | null>(null)
  const sides: Record<Part, Side | null> = { queue: queueSide, names: namesSide }
  const save = (part: Part, width: number | null) => (part === 'queue' ? setQueueWidth : setNamesWidth)(width)

  // The column whose line the mouse is on (within its height), if any
  function lineUnder(event: ReactMouseEvent<HTMLElement>): Part | null {
    for (const part of ['queue', 'names'] as Part[]) {
      const side = sides[part]
      const column = side && event.currentTarget.querySelector<HTMLElement>(PARTS[part].column)
      if (!column) continue
      const box = column.getBoundingClientRect()
      if (event.clientY < box.top || event.clientY > box.bottom) continue
      // A column on the right has its line on its left edge
      const inside = (side === 'right' ? event.clientX - box.left : box.right - event.clientX) / currentZoom()
      if (inside >= -EDGE_OUT && inside <= EDGE_IN) return part
    }
    return null
  }
  function mark(toc: HTMLElement, on: Part | null) {
    for (const part of ['queue', 'names'] as Part[]) toc.classList.toggle(PARTS[part].mark, on === part)
  }

  function onPointerDown(event: ReactPointerEvent<HTMLElement>) {
    const part = event.button === 0 ? lineUnder(event) : null
    if (!part) return
    const toc = event.currentTarget
    event.preventDefault() // no text selected while dragging
    event.stopPropagation()
    const zoom = currentZoom()
    const startWidth = toc.querySelector<HTMLElement>(PARTS[part].column)!.getBoundingClientRect().width / zoom
    // As wide as leaves the list its 420 px, the other column as it is
    const listWidth = toc.querySelector<HTMLElement>(':scope > .video-main')!.getBoundingClientRect().width / zoom
    const most = Math.min(PARTS[part].max, Math.max(PARTS[part].min, startWidth + listWidth - LIST_KEEPS))
    drag.current = { part, startX: event.clientX, startWidth, most, last: startWidth }
    // Capture: keeps getting the moves even when the pointer leaves the line
    toc.setPointerCapture(event.pointerId)
  }

  function onPointerMove(event: ReactPointerEvent<HTMLElement>) {
    const toc = event.currentTarget
    const now = drag.current
    if (!now) {
      if (event.buttons === 0) mark(toc, lineUnder(event)) // not while a video is being dragged
      return
    }
    // On the right, moving left makes it wider; on the left, moving right
    const moved = (event.clientX - now.startX) / currentZoom()
    const wanted = now.startWidth + (sides[now.part] === 'right' ? -moved : moved)
    now.last = Math.min(now.most, Math.max(PARTS[now.part].min, wanted))
    // Straight on the page while dragging (no re-render of the whole list on every move)
    toc.style.setProperty(PARTS[now.part].variable, `${now.last}px`)
  }

  function onPointerUp(event: ReactPointerEvent<HTMLElement>) {
    if (!drag.current) return
    save(drag.current.part, Math.round(drag.current.last))
    drag.current = null
    mark(event.currentTarget, lineUnder(event))
  }

  function onDoubleClick(event: ReactMouseEvent<HTMLElement>) {
    const part = lineUnder(event)
    if (!part) return
    event.currentTarget.style.removeProperty(PARTS[part].variable)
    save(part, null)
  }

  const style = {
    ...(queueWidth && queueSide ? { '--queue-width': `${queueWidth}px` } : {}),
    ...(namesWidth ? { '--names-width': `${namesWidth}px` } : {}),
  } as CSSProperties
  return {
    style,
    onPointerDown,
    onPointerMove,
    onPointerUp,
    onPointerCancel: onPointerUp,
    onPointerLeave: (event: ReactPointerEvent<HTMLElement>) => !drag.current && mark(event.currentTarget, null),
    onDoubleClick,
  }
}
