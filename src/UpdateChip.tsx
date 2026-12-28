import { useEffect, useRef, useState, type ReactNode } from 'react'
import { ArrowDownToLine, Check, CircleAlert } from 'lucide-react'
import { currentZoom } from './appearance'
import { useBack } from './backStack'
import CloseButton from './CloseButton'
import { useMenuEscape } from './ContextMenu'
import { ErrorLine } from './ErrorBox'
import { read, write } from './localState'
import { usePageCovered } from './openWindows'
import { isPcApp } from './platform'
import Spinner from './Spinner'

const BOX_WIDTH = 300
const NARROW = 480 // a phone: the box takes the window's width
export const DONE_MS = 5000 // how long "Up to date" stays

// An update that opens its box by itself, once per version: closed, it's remembered under `key` (this
// device). No key: not remembered. `asked` goes up when the user asked ("Check for updates"): it
// opens again.
export interface Arrival {
  key?: string
  version: string
  asked?: number
}

// What updates show in the title bar, before the phone and sync buttons (user, 2026-12-27, mockup
// .claude/mockups/update-flow.html, C): a blue icon that unfolds its word to the left under the mouse,
// a ring that fills while downloading, a red "Update failed", a green "Up to date". SyncR's own
// (UpdateButton.tsx) and the admin helper's (HelperUpdateButton.tsx), one at a time (index.css).
// Its `box` drops down from it: by itself when the update arrives, then with a click.
function UpdateChip({ look, label, title, share, box, arrival, onClick, onOpen }: {
  look: 'ready' | 'working' | 'failed' | 'done'
  label: string
  title?: string
  share?: number // the downloaded part (0 to 1): a ring instead of the spinner
  box?: (close: () => void) => ReactNode
  arrival?: Arrival
  onClick?: () => void // instead of a box
  onOpen?: (open: boolean) => void
}) {
  const [place, setPlace] = useState<BoxPlace | null>(null)
  const [byItself, setByItself] = useState(false)
  const button = useRef<HTMLButtonElement>(null)
  const hasBox = !!box
  const open = !!place && hasBox

  useEffect(() => {
    if (!hasBox) setPlace(null)
  }, [hasBox])
  useEffect(() => {
    if (!open) return
    onOpen?.(true)
    return () => onOpen?.(false)
  }, [onOpen, open])

  const { key, version, asked } = arrival ?? {}
  const covered = usePageCovered() // a window is open: the box waits until it's closed
  const arrived = useRef('') // the arrival that opened it: a window closing later doesn't open it again
  useEffect(() => {
    const now = `${version} ${asked}`
    if (!version || !button.current || covered || arrived.current === now) return
    if (!asked && key && read<string | null>(key, null) === version) return
    arrived.current = now
    setByItself(true)
    setPlace(boxPlace(button.current))
  }, [key, version, asked, covered])

  // It can stay open for long: it follows its button (the window's size, the app scale, the admin
  // helper's button showing once SyncR's is gone)
  useEffect(() => {
    const el = button.current
    if (!open || !el) return
    const follow = () => {
      if (!el.getClientRects().length) return
      const next = boxPlace(el)
      setPlace((now) => (now && now.right === next.right && now.top === next.top && now.width === next.width ? now : next))
    }
    const sizes = new ResizeObserver(follow)
    sizes.observe(el)
    window.addEventListener('resize', follow)
    return () => {
      sizes.disconnect()
      window.removeEventListener('resize', follow)
    }
  }, [open])

  const content = (
    <>
      {look === 'working' ? (share === undefined ? <Spinner size={18} /> : <Ring share={share} />)
        : look === 'failed' ? <CircleAlert size={18} /> : look === 'done' ? <Check size={18} /> : <ArrowDownToLine size={18} />}
      <span>{label}</span>
    </>
  )
  const className = `update-chip ${look}${open || look !== 'ready' ? ' unfolded' : ''}`
  if (!box && !onClick) {
    return (
      <span className={className} title={title} role="status">
        {content}
      </span>
    )
  }

  const close = () => {
    setPlace(null)
    if (key && version) write(key, version)
  }
  const toggle = () => {
    if (open) return close()
    if (!button.current) return
    setByItself(false)
    setPlace(boxPlace(button.current))
  }

  return (
    <>
      <button ref={button} className={className} title={title} aria-label={label} aria-expanded={box ? open : undefined} onClick={onClick ?? toggle}>
        {content}
      </button>
      {open && (
        <DropBox place={place} className="update-card" byItself={byItself} onClose={close}>
          {box(close)}
        </DropBox>
      )}
    </>
  )
}

// The arrow in a ring that fills while downloading
function Ring({ share }: { share: number }) {
  return (
    <svg className="update-ring" width={18} height={18} viewBox="0 0 22 22" aria-hidden>
      <circle cx="11" cy="11" r="9.5" />
      <circle className="filled" cx="11" cy="11" r="9.5" pathLength={100} strokeDasharray={`${share * 100} 100`} transform="rotate(-90 11 11)" />
      <path d="M11 6.5v8M7.8 11.5l3.2 3.2 3.2-3.2" />
    </svg>
  )
}

export interface BoxPlace {
  right: number
  top: number
  width: number
}

// Under the button, their right edges in line, moved right if a narrow window would cut its left side
export function boxPlace(button: Element): BoxPlace {
  const rect = button.getBoundingClientRect()
  const zoom = currentZoom()
  const page = window.innerWidth / zoom
  const width = page < NARROW ? page - 24 : BOX_WIDTH
  return { right: Math.min((window.innerWidth - rect.right) / zoom, page - width - 12), top: rect.bottom / zoom + 6, width }
}

// The box itself (also the admin helper's in Settings, AdminHelperButton.tsx). Closes on a click
// outside, Escape or Back. Opened by itself, it takes nothing from what you're doing: it stays until
// it's closed, clicks and Escape go to the page (Back closes it on a phone).
export function DropBox({ place, className = '', byItself = false, onClose, children }: {
  place: BoxPlace
  className?: string
  byItself?: boolean
  onClose: () => void
  children: ReactNode
}) {
  const box = useRef<HTMLDivElement>(null)
  useMenuEscape(onClose, !byItself)
  useBack(onClose, !byItself || !isPcApp(), box)
  const content = (
    <div ref={box} className={`update-box ${className}`} style={place} onMouseDown={(e) => e.stopPropagation()}>
      {children}
    </div>
  )
  if (byItself) return content
  return (
    <div className="menu-backdrop" onMouseDown={onClose}>
      {content}
    </div>
  )
}

// The box's inside: what it is and its ✕, what's in it, the button and a dim line under it. While it
// works: no button, and a bar with the downloaded part.
export function UpdateBox({ icon, title, text, failed, share, button, disabled, note, onClick, onClose, children }: {
  icon: ReactNode
  title: string
  text: string
  failed?: boolean
  share?: number
  button?: string
  disabled?: boolean
  note?: string
  onClick?: () => void
  onClose: () => void
  children?: ReactNode
}) {
  return (
    <>
      <div className="update-card-head">
        {icon}
        <span>
          <b>{title}</b>
          <small>{failed ? <ErrorLine>{text}</ErrorLine> : text}</small>
        </span>
        <CloseButton onClick={onClose} />
      </div>
      {share !== undefined && (
        <div className="update-card-bar">
          <div style={{ width: `${share * 100}%` }} />
        </div>
      )}
      {children && <div className="update-card-body">{children}</div>}
      {button && (
        <div className="update-card-foot">
          <button className="setting-button primary" disabled={disabled} onClick={onClick}>
            {button}
          </button>
          {note && <small>{note}</small>}
        </div>
      )}
    </>
  )
}

// SyncR's logo at the top of its box
export const AppLogo = () => <img className="update-card-logo" src={`${import.meta.env.BASE_URL}favicon.svg`} alt="" />

export default UpdateChip
