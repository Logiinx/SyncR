import { useRef, type CSSProperties, type MouseEvent as ReactMouseEvent, type PointerEvent as ReactPointerEvent } from 'react'
import { currentZoom } from './appearance'
import { useLocalState } from './localState'

// The Queue on a side: its width dragged on its line, like the Board's edge (user, 2026-12-09,
// mockup video-space-queue.html A2 + A3). Wider = bigger pictures, narrower = more cards per line
// in the list. Double-click the line: back to the automatic width. Remembered on this PC.
// index.css (.video-toc.with-queue) keeps the same limits when the window changes.
const MIN = 230 // its pictures stay 100 px, where the longest time still fits at 10 px
const ROOM_AROUND = 686 // the column of names at most (230) + the two gaps (36) + what the list keeps (420)
const EDGE_OUT = 6 // the zone that grabs the line: page pixels on the list's side
const EDGE_IN = 3 // and on the Queue's own side (its scrollbar is there when it's on the left)

// side: where the Queue is, or null when it's not on a side (no dragging then)
export function useQueueWidth(side: 'left' | 'right' | null) {
  const [width, setWidth] = useLocalState<number | null>('syncr.video.queueWidth', null)
  const drag = useRef<{ startX: number; startWidth: number; last: number } | null>(null)

  const queueOf = (toc: HTMLElement) => toc.querySelector<HTMLElement>(':scope > .video-queue-column')
  // Over the Queue's line (within its height)?
  function onLine(event: ReactMouseEvent<HTMLElement>) {
    const queue = side && queueOf(event.currentTarget)
    if (!queue) return false
    const box = queue.getBoundingClientRect()
    if (event.clientY < box.top || event.clientY > box.bottom) return false
    const inside = (side === 'right' ? event.clientX - box.left : box.right - event.clientX) / currentZoom()
    return inside >= -EDGE_OUT && inside <= EDGE_IN
  }
  const mark = (toc: HTMLElement, on: boolean) => toc.classList.toggle('queue-edge', on)

  function onPointerDown(event: ReactPointerEvent<HTMLElement>) {
    if (event.button !== 0 || !onLine(event)) return
    const queue = queueOf(event.currentTarget)!
    event.preventDefault() // no text selected while dragging
    event.stopPropagation()
    const startWidth = queue.getBoundingClientRect().width / currentZoom()
    drag.current = { startX: event.clientX, startWidth, last: startWidth }
    // Capture: keeps getting the moves even when the pointer leaves the line
    event.currentTarget.setPointerCapture(event.pointerId)
  }

  function onPointerMove(event: ReactPointerEvent<HTMLElement>) {
    const toc = event.currentTarget
    if (!drag.current) {
      if (event.buttons === 0) mark(toc, onLine(event)) // not while a video is being dragged
      return
    }
    const zoom = currentZoom()
    // On the right, moving left makes it wider; on the left, moving right
    const moved = (event.clientX - drag.current.startX) / zoom
    const most = Math.max(MIN, toc.getBoundingClientRect().width / zoom - ROOM_AROUND)
    const next = Math.min(most, Math.max(MIN, drag.current.startWidth + (side === 'right' ? -moved : moved)))
    drag.current.last = next
    // Straight on the page while dragging (no re-render of the whole list on every move)
    toc.style.setProperty('--queue-width', `${next}px`)
  }

  function onPointerUp(event: ReactPointerEvent<HTMLElement>) {
    if (!drag.current) return
    setWidth(Math.round(drag.current.last))
    drag.current = null
    mark(event.currentTarget, onLine(event))
  }

  function onDoubleClick(event: ReactMouseEvent<HTMLElement>) {
    if (!onLine(event)) return
    event.currentTarget.style.removeProperty('--queue-width')
    setWidth(null)
  }

  const style = width && side ? ({ '--queue-width': `${width}px` } as CSSProperties) : undefined
  if (!side) return { style }
  return {
    style,
    onPointerDown,
    onPointerMove,
    onPointerUp,
    onPointerCancel: onPointerUp,
    onPointerLeave: (event: ReactPointerEvent<HTMLElement>) => !drag.current && mark(event.currentTarget, false),
    onDoubleClick,
  }
}
