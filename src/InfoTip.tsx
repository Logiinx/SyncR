import { useEffect, useLayoutEffect, useRef, useState, type MouseEvent as ReactMouseEvent, type PointerEvent as ReactPointerEvent, type ReactNode, type RefObject } from 'react'
import { createPortal, flushSync } from 'react-dom'
import { Info } from 'lucide-react'
import { currentZoom } from './appearance'

const GAP = 6 // px between the ⓘ and its box
const MARGIN = 8 // px kept from the screen's edges
const HOVER_DELAY = 350 // ms over a HoverTip before its box opens (the mouse just passing doesn't)
const MOVING_MS = 60 // the mouse moved this recently: still on its way

// The box of an InfoTip or a HoverTip: looks like a menu (.context-menu) and unfolds like one.
// It's drawn over the whole app (not inside its window, which would cut it off), below `at`, or
// above it when there's no room. Placed from screen pixels, so divided by the app scale (CSS zoom).
export function TipBox({ at, className, children }: { at: RefObject<Element | null>; className?: string; children: ReactNode }) {
  const boxRef = useRef<HTMLSpanElement>(null)
  // Placed again when its content changes size (e.g. a video card's numbers arriving)
  useEffect(() => {
    const box = boxRef.current
    if (!box) return
    const sizes = new ResizeObserver(() => place(box, at.current))
    sizes.observe(box)
    return () => sizes.disconnect()
  }, [at])
  useLayoutEffect(() => place(boxRef.current, at.current))
  return createPortal(
    <span ref={boxRef} className={`info-tip-box${className ? ` ${className}` : ''}`} role="tooltip" style={{ visibility: 'hidden' }}>
      {children}
    </span>,
    document.body,
  )
}

// Below its anchor, or above when there's no room (see TipBox)
function place(box: HTMLElement | null, anchor: Element | null) {
  if (!box || !anchor) return
  const zoom = currentZoom()
  const near = anchor.getBoundingClientRect()
  const size = box.getBoundingClientRect()
  const screenW = window.innerWidth / zoom
  const screenH = window.innerHeight / zoom
  const below = near.bottom / zoom + GAP
  const above = near.top / zoom - GAP - size.height / zoom
  const height = size.height / zoom
  // Fitting neither way (a big box, a small window): the side with more room, kept on screen
  const downwards = below + height <= screenH - MARGIN || (above < MARGIN && screenH - near.bottom / zoom >= near.top / zoom)
  const top = Math.max(MARGIN, Math.min(downwards ? below : above, screenH - MARGIN - height))
  const left = Math.max(MARGIN, Math.min(near.left / zoom - MARGIN, screenW - MARGIN - size.width / zoom))
  box.style.top = `${top}px`
  box.style.left = `${left}px`
  box.classList.toggle('above', !downwards)
  box.style.visibility = ''
}

// A small ⓘ after a label that explains it in a box: opens on hover with a mouse, or on a
// click / tap (phone); closes when the mouse leaves, or on a click / tap anywhere else.
export default function InfoTip({ label, children }: { label: string; children: ReactNode }) {
  const [open, setOpen] = useState(false)
  const ref = useRef<HTMLSpanElement>(null)
  const button = useRef<HTMLButtonElement>(null)
  const pointer = useRef('')
  useEffect(() => {
    if (!open) return
    const close = (e: PointerEvent) => !ref.current?.contains(e.target as Node) && setOpen(false)
    document.addEventListener('pointerdown', close)
    return () => document.removeEventListener('pointerdown', close)
  }, [open])
  return (
    <span
      ref={ref}
      className="info-tip"
      onPointerEnter={(e) => e.pointerType === 'mouse' && setOpen(true)}
      onPointerLeave={(e) => e.pointerType === 'mouse' && setOpen(false)}
    >
      {/* A mouse click doesn't close what hovering opened; a tap or the keyboard switches it */}
      <button
        ref={button}
        type="button"
        className="info-tip-button"
        aria-label={label}
        aria-expanded={open}
        onPointerDown={(e) => (pointer.current = e.pointerType)}
        onClick={(e) => (e.detail === 0 || pointer.current !== 'mouse' ? setOpen((o) => !o) : setOpen(true))}
      >
        <Info size={14} />
      </button>
      {open && <TipBox at={button}>{children}</TipBox>}
    </span>
  )
}

// Where the mouse was last pressed. What a click opens can come under it ("3 more" in the Queue): no box
// for that, until the mouse really moves.
let pressedAt = { x: -99, y: -99 }
if (typeof document !== 'undefined') document.addEventListener('pointerdown', (e) => void (pressedAt = { x: e.clientX, y: e.clientY }), true)

// Opens a box after a short hover with a mouse (the mouse just passing doesn't), closes when the
// mouse leaves, and on a click, a right-click or a scroll (the box would stay behind). Not while
// a button is held (a drag passing over). props go on the hovered element.
// card: its box, when parts of it take the mouse (GrownCard): it stays open while the mouse is on them,
// and cardLeft goes on it. A press there doesn't close it (its click would be lost), a drag from there does.
// link: for a box that moves a link of the element (its selector). It doesn't open with the mouse on that link,
// which stays under it, nor while the mouse is on its way: only once it rests elsewhere.
export function useHoverTip(delay = HOVER_DELAY, card?: () => Element | null | undefined, link?: string) {
  const [open, setOpen] = useState(false)
  const timer = useRef<number | undefined>(undefined)
  const cardRef = useRef(card)
  const clicked = useRef<{ x: number; y: number } | null>(null) // where a click closed it
  const waiting = useRef(false) // to open: the mouse came, nothing opened or stopped it yet
  const moved = useRef({ x: 0, y: 0, at: 0 }) // the mouse's last real move
  const came = useRef(false) // it came under a still mouse (pressedAt): waits for a move
  useEffect(() => {
    cardRef.current = card
  })
  const onCard = (target: EventTarget | null) => target instanceof Node && !!cardRef.current?.()?.contains(target)
  useEffect(() => () => clearTimeout(timer.current), [])
  useEffect(() => {
    if (!open) return
    let pressed: PointerEvent | null = null
    const close = (e: Event) => {
      if ((e.type !== 'pointerdown' && e.type !== 'contextmenu') || !onCard(e.target)) return setOpen(false)
      if (e.type === 'pointerdown') pressed = e as PointerEvent
    }
    const move = (e: PointerEvent) => {
      if (!e.buttons) pressed = null
      else if (pressed && Math.hypot(e.clientX - pressed.clientX, e.clientY - pressed.clientY) > 3) flushSync(() => setOpen(false)) // drawn before the drag marks the row (videoDrag.ts), or its mark goes
    }
    const events = ['scroll', 'wheel', 'pointerdown', 'contextmenu', 'keydown'] as const
    events.forEach((name) => document.addEventListener(name, close, true))
    document.addEventListener('pointermove', move, true)
    return () => {
      events.forEach((name) => document.removeEventListener(name, close, true))
      document.removeEventListener('pointermove', move, true)
    }
  }, [open])
  function hide() {
    clearTimeout(timer.current)
    waiting.current = false
    came.current = false
    setOpen(false)
  }
  function openIn(ms: number) {
    clearTimeout(timer.current)
    timer.current = window.setTimeout(() => {
      if (link && performance.now() - moved.current.at < MOVING_MS) return openIn(MOVING_MS)
      waiting.current = false
      setOpen(true)
    }, ms)
  }
  const onLink = (target: EventTarget | null) => !!link && target instanceof Element && !!target.closest(link)
  // The card goes from under the mouse, which then counts as coming onto what's under it: not again for that
  function hideOnClick(e: ReactMouseEvent) {
    clicked.current = { x: e.clientX, y: e.clientY }
    hide()
  }
  return {
    open,
    hideOnClick,
    // The mouse left the card: still open when it's back on the hovered element, under it
    cardLeft: (e: ReactPointerEvent, under: Element | null | undefined) => !(e.relatedTarget instanceof Node && under?.contains(e.relatedTarget)) && hide(),
    props: {
      onPointerEnter(e: ReactPointerEvent) {
        if (e.pointerType !== 'mouse' || e.buttons) return
        const still = clicked.current && Math.hypot(e.clientX - clicked.current.x, e.clientY - clicked.current.y) < 4
        clicked.current = null
        if (still) return
        moved.current = { x: e.clientX, y: e.clientY, at: 0 }
        came.current = Math.hypot(e.clientX - pressedAt.x, e.clientY - pressedAt.y) < 4
        if (came.current) return
        waiting.current = true
        openIn(delay)
      },
      // Onto the link, or off it (comes after onPointerEnter)
      onPointerOver(e: ReactPointerEvent) {
        if (!waiting.current) return
        if (onLink(e.target)) clearTimeout(timer.current)
        else if (onLink(e.relatedTarget)) openIn(delay)
      },
      onPointerMove(e: ReactPointerEvent) {
        if (!(waiting.current || came.current) || Math.hypot(e.clientX - moved.current.x, e.clientY - moved.current.y) <= 4) return
        moved.current = { x: e.clientX, y: e.clientY, at: performance.now() }
        if (!came.current) return
        came.current = false
        waiting.current = true
        if (!onLink(e.target)) openIn(delay)
      },
      onPointerLeave: (e: ReactPointerEvent) => !onCard(e.relatedTarget) && hide(),
      onWheel: hide, // before it opened
    },
  }
}

// The same box over something else (e.g. a Steam price in the Games lists), with a mouse only.
// tip is only made while it's open, so what it shows can be asked for then.
export function HoverTip({ tip, className, children }: { tip: () => ReactNode; className?: string; children: ReactNode }) {
  const hover = useHoverTip()
  const ref = useRef<HTMLSpanElement>(null)
  return (
    <span
      ref={ref}
      className={className}
      title="" // no browser tooltip from around it (e.g. a tile's game name) over its box
      {...hover.props}
    >
      {children}
      {hover.open && <TipBox at={ref}>{tip()}</TipBox>}
    </span>
  )
}
