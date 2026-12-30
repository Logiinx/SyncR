import { useEffect, useLayoutEffect, useReducer, useRef, type ReactNode } from 'react'
import { useBack } from './backStack'
import { placeBy, placeMenu } from './menuPlace'

// The frame of a taskbar strip's pop-up (PC: the mouse battery's, the air purifier's remote),
// shown in the widget menu's window (widgetMenu.tsx, widget_menu.rs): a raised box like the menus,
// just above the strip, right edges lined up, unfolding upward. A click elsewhere (the strip too)
// Esc or the mouse's back button closes it; the window losing the focus too (widgetMenu.tsx).
// Also the Hardware widget's graph (HardwareGraph.tsx), `below`: a widget can be anywhere on the
// screen, so it opens under it, unfolding downward, or where there's room.

const GAP = 8 // between the strip's top and the pop-up (CSS pixels)

export interface Anchor {
  left: number
  top: number
  right: number
  bottom: number
}

interface Props {
  anchor: Anchor | null // the strip, screen pixels from the window's corner (null: by the mouse)
  x: number // the mouse, CSS pixels
  y: number
  className: string
  below?: boolean
  onEscape?: () => void // Esc does this instead of closing
  onClose: () => void
  children: ReactNode
}

export default function StripPopup({ anchor, x, y, className, below, onClose, onEscape = onClose, children }: Props) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onEscape()
    addEventListener('keydown', onKey)
    return () => removeEventListener('keydown', onKey)
  }, [onEscape])

  // Above the strip, right edges lined up (kept inside the screen); without the strip, by the mouse
  const box = useRef<HTMLDivElement>(null)
  useBack(onEscape, true, box) // the mouse's back button does as Esc
  // Placed again when its own size changes (the purifier's queues, taller than its remote)
  const [, placeAgain] = useReducer((count: number) => count + 1, 0)
  useEffect(() => {
    if (!box.current) return
    const size = new ResizeObserver(placeAgain)
    size.observe(box.current)
    return () => size.disconnect()
  }, [])
  useLayoutEffect(() => {
    if (!box.current) return
    if (below) {
      const screen = anchor ?? { left: x * devicePixelRatio, right: x * devicePixelRatio, top: y * devicePixelRatio, bottom: y * devicePixelRatio }
      const [left, top, right, bottom] = [screen.left, screen.top, screen.right, screen.bottom].map((n) => n / devicePixelRatio)
      box.current.classList.toggle('downward', placeBy(box.current, { left, top, right, bottom }, GAP) !== 'above')
    } else if (anchor) placeMenu(box.current, anchor.right / devicePixelRatio, anchor.top / devicePixelRatio - GAP, true, true)
    else placeMenu(box.current, x, y, true, true)
  })

  return (
    <div className="strip-popup-backdrop" onMouseDown={onClose} onContextMenu={(e) => e.preventDefault()}>
      <div ref={box} className={`strip-popup ${className}`} onMouseDown={(e) => e.stopPropagation()}>
        {children}
      </div>
    </div>
  )
}
