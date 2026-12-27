import { createContext, useContext, useMemo, useRef, type ButtonHTMLAttributes, type ReactNode, type RefObject } from 'react'
import { TabLines, useTabLines } from './tabLines'

const LEAVE_MS = 150 // ms beside the buttons before the faint fill goes: crossing a gap or a divider, it slides on

const Fills = createContext<{ hovered: string | null; tabProps: (key: string) => object }>({ hovered: null, tabProps: () => ({}) })

// The box of the Video tab's folder buttons (user, 2026-12-27, mockup video-channel-filter.html 1A): the
// picked button's blue fill and the faint one under the mouse slide between them, as in the switches
// (tabLines.tsx). channel: the picked channel's button among them (VideoFaces.tsx), with a blue fill too. On its own, so that moving the mouse draws only the buttons again, not the whole tab.
export function VideoChips({ box, lit, channel, children }: { box: RefObject<HTMLElement | null>; lit: string; channel: string | null; children: ReactNode }) {
  const { hovered, tabProps, onRowLeave } = useTabLines(box, lit, 'fill')
  useTabLines(box, channel, 'fill')
  const leaving = useRef(0)
  const props = useRef(tabProps)
  const fills = useMemo(() => ({ hovered, tabProps: props.current }), [hovered])
  return (
    <nav
      className="video-chips"
      ref={box}
      onPointerOver={(e) => {
        window.clearTimeout(leaving.current)
        if (!(e.target as HTMLElement).closest('.video-chip')) leaving.current = window.setTimeout(onRowLeave, LEAVE_MS)
      }}
      onPointerLeave={() => {
        window.clearTimeout(leaving.current)
        onRowLeave()
      }}
    >
      <Fills value={fills}>{children}</Fills>
    </nav>
  )
}

// One of its buttons. id: what `lit` says when it's the picked one. open: its menu is open. The fills
// have their classes on a span of their own: a drag adds some to the button (videoDrag.ts), which
// writing its className again would remove.
export function VideoChip({ id, lit, open, className = '', children, ...button }: {
  id: string
  lit?: boolean
  open?: boolean
} & Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'id'>) {
  const { hovered, tabProps } = useContext(Fills)
  return (
    <button {...button} {...tabProps(id)} className={`video-chip ${className}${lit ? ' lit' : ''}`}>
      <span className={`video-chip-fills${lit ? ' active' : ''}${open || hovered === id ? ' hovered' : ''}`}>
        <TabLines fill />
      </span>
      {children}
    </button>
  )
}
