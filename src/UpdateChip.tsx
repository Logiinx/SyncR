import { useEffect, useRef, useState, type ReactNode } from 'react'
import { Check, CircleArrowDown, TriangleAlert } from 'lucide-react'
import { currentZoom } from './appearance'
import { useBack } from './backStack'
import { useMenuEscape } from './ContextMenu'
import Spinner from './Spinner'

const BOX_WIDTH = 300 // index.css, .update-box
export const DONE_MS = 5000 // how long "Up to date" stays

// What updates show in the title bar, before the phone and sync buttons (user, 2026-12-27, mockup
// .claude/mockups/update-banners.html, A): a blue "Update" button, a quiet "Updating… 45%", a red
// "Update failed", a quiet "✓ Up to date". SyncR's own (UpdateButton.tsx) and the admin helper's
// (HelperUpdateButton.tsx), one at a time (index.css). With a `box`, a click drops it down from the
// button like a menu; it's told how to close it.
function UpdateChip({ look, label, title, box, onClick, onOpen }: {
  look: 'ready' | 'working' | 'failed' | 'done'
  label: string
  title?: string
  box?: (close: () => void) => ReactNode
  onClick?: () => void // instead of a box
  onOpen?: (open: boolean) => void
}) {
  const [place, setPlace] = useState<BoxPlace | null>(null)
  const button = useRef<HTMLButtonElement>(null)
  const open = !!place && !!box

  // The update started: its box closes, and doesn't come back by itself if it fails
  const hasBox = !!box
  useEffect(() => {
    if (!hasBox) setPlace(null)
  }, [hasBox])
  useEffect(() => {
    if (!open) return
    onOpen?.(true)
    return () => onOpen?.(false)
  }, [onOpen, open])

  const content = (
    <>
      {look === 'working' ? <Spinner /> : look === 'failed' ? <TriangleAlert size={15} /> : look === 'done' ? <Check size={15} /> : <CircleArrowDown size={15} />}
      <span>{label}</span>
    </>
  )
  if (!box && !onClick) {
    return (
      <span className={`update-chip ${look}`} title={title} role="status">
        {content}
      </span>
    )
  }

  const toggle = () => setPlace(place || !button.current ? null : boxPlace(button.current))

  return (
    <>
      <button ref={button} className={`update-chip ${look}`} title={title} aria-label={label} aria-expanded={box ? open : undefined} onClick={onClick ?? toggle}>
        {content}
      </button>
      {open && (
        <DropBox place={place} onClose={() => setPlace(null)}>
          {box(() => setPlace(null))}
        </DropBox>
      )}
    </>
  )
}

export interface BoxPlace {
  right: number
  top: number
}

// Under the button, their right edges in line, moved right if a narrow window would cut its left side
export function boxPlace(button: Element): BoxPlace {
  const rect = button.getBoundingClientRect()
  const zoom = currentZoom()
  const page = window.innerWidth / zoom
  const width = Math.min(BOX_WIDTH, page - 24)
  return { right: Math.min((window.innerWidth - rect.right) / zoom, page - width - 12), top: rect.bottom / zoom + 6 }
}

// The box itself (also the admin helper's in Settings, AdminHelperButton.tsx). Closes on a click
// outside, Escape or Back
export function DropBox({ place, onClose, children }: { place: BoxPlace; onClose: () => void; children: ReactNode }) {
  const box = useRef<HTMLDivElement>(null)
  useMenuEscape(onClose)
  useBack(onClose, true, box)
  return (
    <div className="menu-backdrop" onMouseDown={onClose}>
      <div ref={box} className="update-box" style={place} onMouseDown={(e) => e.stopPropagation()}>
        {children}
      </div>
    </div>
  )
}

// The box's inside: what it is, a dim line, the button, and a link beside it
export function UpdateBox({ title, text, button, disabled, onClick, children }: {
  title: string
  text: string
  button: string
  disabled?: boolean
  onClick: () => void
  children?: ReactNode
}) {
  return (
    <>
      <b>{title}</b>
      <p>{text}</p>
      <div className="update-box-buttons">
        <button className="setting-button primary" disabled={disabled} onClick={onClick}>
          {button}
        </button>
        {children}
      </div>
    </>
  )
}

export default UpdateChip
