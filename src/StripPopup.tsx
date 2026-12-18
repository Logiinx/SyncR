import { useEffect, useLayoutEffect, useRef, type ReactNode } from 'react'
import { placeMenu } from './menuPlace'

// The frame of a taskbar strip's pop-up (PC: the mouse battery's, the air purifier's remote),
// shown in the widget menu's window (widgetMenu.tsx, widget_menu.rs): a raised box like the menus,
// just above the strip, right edges lined up, unfolding upward. A click elsewhere (the strip too)
// or Esc closes it; the window losing the focus too (widgetMenu.tsx).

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
  onClose: () => void
  children: ReactNode
}

export default function StripPopup({ anchor, x, y, className, onClose, children }: Props) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose()
    addEventListener('keydown', onKey)
    return () => removeEventListener('keydown', onKey)
  }, [onClose])

  // Above the strip, right edges lined up (kept inside the screen); without the strip, by the mouse
  const box = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    if (!box.current) return
    if (anchor) placeMenu(box.current, anchor.right / devicePixelRatio, anchor.top / devicePixelRatio - GAP, true, true)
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
