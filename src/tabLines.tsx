import { useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from 'react'
import { currentZoom } from './appearance'
import { animationsOn, TIMING } from './animations'

// Tab rows (note tabs, Games' status tabs): the open tab's blue line, and a faint one under
// the mouse, slide to their new tab instead of jumping. Each tab holds both lines (<TabLines />,
// shown by the tab's classes). While one slides, a copy of it moves over the row, following
// the new tab as it moves (tabs widen or narrow while their ✕ shows), and the tab's own line
// waits hidden until the copy arrives.
// Filled switches (My games | Calendar, grid / list…) do the same with the chosen button's blue
// fill (<TabLines fill />). Their copy moves inside the row, behind the buttons' text.
// Lists (sidebar, History, Video column) do the same with the selected item's short mark on its
// left (<TabLines mark />). The row is the list's scrolling box: the copy moves inside it, over
// the items, so it scrolls with them and is cut at the list's edges.

export type LineKind = 'line' | 'fill' | 'mark'

const CLASS: Record<LineKind, string> = { line: 'tab-line', fill: 'tab-fill', mark: 'list-mark' }

const SLIDE_MS = TIMING.openSmall
const FADE_MS = 150

// Put inside each tab, in the element the line should be as wide as (position: relative)
export function TabLines({ fill = false, mark = false }: { fill?: boolean; mark?: boolean }) {
  const className = CLASS[fill ? 'fill' : mark ? 'mark' : 'line']
  return (
    <>
      <span className={`${className} ghost`} />
      <span className={className} />
    </>
  )
}

// row: the row of tabs. active: the open tab's key. Each tab gets tabProps(key) and the
// class "hovered" when its key is `hovered`. kind: a filled switch (<TabLines fill />), a list
// (<TabLines mark />).
export function useTabLines(row: RefObject<HTMLElement | null>, active: string | null, kind: LineKind = 'line') {
  const [hovered, setHovered] = useState<string | null>(null)
  const find = (selector: string) => (key: string) =>
    row.current?.querySelector<HTMLElement>(`[data-line="${CSS.escape(key)}"] .${CLASS[kind]}${selector}`)
  useSlidingLine(row, active, find(':not(.ghost)'), kind)
  useSlidingLine(row, hovered, find('.ghost'), kind)
  return {
    hovered,
    // Only a mouse: a finger has no hover
    tabProps: (key: string) => ({
      'data-line': key,
      onPointerEnter: (e: React.PointerEvent) => e.pointerType === 'mouse' && setHovered(key),
    }),
    onRowLeave: () => setHovered(null),
  }
}

interface SwitchOption<T> {
  value: T
  label: ReactNode
  title?: string
  disabled?: boolean // grayed, can't be picked (no hover line)
}

// A filled switch: the chosen button is blue (My games | Calendar, Top 100…, grid / list).
// before: shown in the row before the buttons ("Top"). label: what the buttons choose, for
// screen readers ("Status").
export function FillSwitch<T extends string | number>({
  className,
  options,
  value,
  onChange,
  before,
  title,
  label,
}: {
  className: string
  options: SwitchOption<T>[]
  value: T
  onChange: (value: T) => void
  before?: ReactNode
  title?: string
  label?: string
}) {
  const row = useRef<HTMLDivElement>(null)
  const lines = useTabLines(row, String(value), 'fill')
  const group = { title, role: label ? 'group' : undefined, 'aria-label': label }
  // The track holds only the buttons: "before" sits outside it, in the outer row
  const track = (
    <div
      className={before ? 'fill-switch' : `${className} fill-switch`}
      ref={row}
      onPointerLeave={lines.onRowLeave}
      {...(before ? {} : group)}
    >
      {options.map((option) => {
        let buttonClass = option.value === value ? 'active' : ''
        if (lines.hovered === String(option.value)) buttonClass += ' hovered'
        return (
          <button
            key={option.value}
            {...lines.tabProps(String(option.value))}
            {...(option.disabled && { onPointerEnter: undefined })}
            className={buttonClass}
            onClick={() => onChange(option.value)}
            title={option.title}
            disabled={option.disabled}
          >
            <TabLines fill />
            {option.label}
          </button>
        )
      })}
    </div>
  )
  return before ? (
    <div className={className} {...group}>
      {before}
      {track}
    </div>
  ) : (
    track
  )
}

interface Box {
  left: number
  top: number
  width: number
  height: number
}

interface Slide {
  copy: HTMLElement
  target: HTMLElement | null // null: fading out where it was (the mouse left the row)
  from: Box
  now: Box
  start: number
  frame: number
  played?: Animation // a list's mark: the move the graphics card plays (see useSlidingLine)
}

function box(el: HTMLElement): Box {
  const { left, top, width, height } = el.getBoundingClientRect()
  return { left, top, width, height }
}

function mix(a: Box, b: Box, t: number): Box {
  const at = (x: number, y: number) => x + (y - x) * t
  return { left: at(a.left, b.left), top: at(a.top, b.top), width: at(a.width, b.width), height: at(a.height, b.height) }
}

// Moves one kind of line (open tab's, or the mouse's) when `key` changes
function useSlidingLine(
  row: RefObject<HTMLElement | null>,
  key: string | null,
  line: (key: string) => HTMLElement | null | undefined,
  kind: LineKind,
) {
  const inside = kind !== 'line' // the copy moves inside the row (see above)
  const last = useRef(key)
  const slide = useRef<Slide | null>(null)

  function stop() {
    const s = slide.current
    if (!s) return
    cancelAnimationFrame(s.frame)
    s.played?.cancel()
    s.copy.remove()
    s.target?.classList.remove('sliding')
    slide.current = null
  }

  // Screen pixels → the zoomed page's pixels (Settings → App → App scaling). A line: on the page,
  // never outside the row. A fill or a mark: inside the row (from its top left corner, plus how
  // far a list is scrolled).
  function draw(s: Slide) {
    const zoom = currentZoom()
    const bounds = row.current?.getBoundingClientRect()
    let { left, top, width } = s.now
    if (inside && bounds) {
      left -= bounds.left
      top -= bounds.top
    } else if (bounds) {
      const right = Math.min(left + width, bounds.right)
      left = Math.max(left, bounds.left)
      width = right - left
    }
    // Placed from inside the row's frame (a switch's track has one), not its outer edge
    const el = row.current
    const frameLeft = inside && el ? el.clientLeft - el.scrollLeft : 0
    const frameTop = inside && el ? el.clientTop - el.scrollTop : 0
    const style = s.copy.style
    style.display = width > 0 ? '' : 'none'
    style.left = `${left / zoom - frameLeft}px`
    style.top = `${top / zoom - frameTop}px`
    style.width = `${width / zoom}px`
    style.height = `${s.now.height / zoom}px`
  }

  function step(s: Slide, time: number) {
    const t = Math.min(1, Math.max(0, (time - s.start) / (s.target ? SLIDE_MS : FADE_MS)))
    if (s.target) {
      if (!s.target.isConnected) return stop()
      const eased = 1 - (1 - t) ** 3 // fast, then slowing down
      s.now = mix(s.from, box(s.target), eased)
    } else s.copy.style.opacity = String(1 - t)
    draw(s)
    if (t < 1) s.frame = requestAnimationFrame((time) => step(s, time))
    else stop()
  }

  // A list's mark keeps its size and the list doesn't move under it (the copy scrolls with it),
  // so the copy is placed once where it ends and the move there is handed to the graphics card
  // (a transform). It keeps playing while the page is busy: opening a note used to make the
  // frame-by-frame slide skip ~70 px. No text in it, so nothing to blur.
  function play(s: Slide) {
    const zoom = currentZoom()
    const to = s.target ? box(s.target) : s.from
    s.now = to
    draw(s)
    const dx = (s.from.left - to.left) / zoom
    const dy = (s.from.top - to.top) / zoom
    s.played = s.copy.animate(
      s.target ? [{ transform: `translate(${dx}px, ${dy}px)` }, { transform: 'none' }] : [{ opacity: 1 }, { opacity: 0 }],
      // Same easing as step(): fast, then slowing down
      { duration: s.target ? SLIDE_MS : FADE_MS, easing: s.target ? 'cubic-bezier(0.33, 1, 0.68, 1)' : 'linear' },
    )
    s.played.onfinish = () => slide.current === s && stop()
  }

  useLayoutEffect(() => {
    const prevKey = last.current
    last.current = key
    if (prevKey === key) return
    const target = (key && line(key)) || null
    const old = (prevKey && line(prevKey)) || null // gone if that tab was closed
    // From where the line is now: mid-slide, or on the old tab
    const running = slide.current
    const from = running ? (running.played ? box(running.copy) : running.now) : old && box(old)
    const look = target ?? old
    stop()
    if (!from || !look || !row.current || !animationsOn()) return

    const copy = document.createElement('div')
    const { backgroundColor, borderRadius } = getComputedStyle(look)
    copy.className = `${CLASS[kind]}-copy`
    copy.style.backgroundColor = backgroundColor
    copy.style.borderRadius = borderRadius
    if (kind === 'fill') row.current.prepend(copy) // first: the buttons cover it
    else if (kind === 'mark') row.current.append(copy) // last: over the items' backgrounds
    else document.body.append(copy)
    target?.classList.add('sliding')
    const s: Slide = { copy, target, from, now: from, start: performance.now(), frame: 0 }
    slide.current = s
    if (kind === 'mark') return play(s)
    draw(s)
    s.frame = requestAnimationFrame((time) => step(s, time))
  }, [key])

  useLayoutEffect(() => stop, [])
}
