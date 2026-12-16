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

// A place in the copy's own CSS pixels (from its top left corner)
interface Spot {
  x: number
  y: number
  w: number
  h: number
}

interface Slide {
  copy: HTMLElement
  target: HTMLElement | null // null: fading out where it was (the mouse left the row)
  from: Box
  now: Box // a fill: where it is drawn now (frame by frame)
  start: number
  frame: number
  // A line or a mark: the moves the graphics card plays (see play())
  ends?: HTMLElement
  bar?: HTMLElement
  origin?: Spot // where it started, in the copy's pixels
  to?: Spot
  played?: Animation[]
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
  const last = useRef(key)
  const slide = useRef<Slide | null>(null)

  function stop() {
    const s = slide.current
    if (!s) return
    cancelAnimationFrame(s.frame)
    s.played?.forEach((move) => move.cancel())
    s.copy.remove()
    s.target?.classList.remove('sliding')
    slide.current = null
  }

  // A fill, frame by frame: screen pixels → the zoomed page's pixels (Settings → App → App
  // scaling), inside the row (from its top left corner)
  function draw(s: Slide) {
    const zoom = currentZoom()
    const el = row.current
    if (!el) return
    const bounds = el.getBoundingClientRect()
    const left = s.now.left - bounds.left
    const top = s.now.top - bounds.top
    const width = s.now.width
    // Placed from inside the row's frame (a switch's track has one), not its outer edge
    const frameLeft = el.clientLeft - el.scrollLeft
    const frameTop = el.clientTop - el.scrollTop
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

  // Lines and marks: the move is handed to the graphics card, so it keeps playing while the page
  // is busy (opening a heavy note or Games made the frame-by-frame slide freeze, then skip ahead).
  // The copy holds two boxes that only move, never resize: the outer one's left side is where the
  // line starts (it hides what's left of it), the bar inside it ends where the line ends. So a
  // tab line can change width without the page drawing a frame. No text in them, nothing to blur.
  // Fills stay frame by frame: moving a layer under the buttons' text would blur that text.
  function play(s: Slide, color: string, radius: string) {
    const ends = document.createElement('div')
    const bar = document.createElement('div')
    ends.className = 'slide-ends'
    ends.style.borderRadius = radius
    bar.className = 'slide-bar'
    bar.style.backgroundColor = color
    ends.append(bar)
    s.copy.append(ends)
    Object.assign(s, { ends, bar })
    if (s.target) {
      aim(s, spot(s, box(s.target)))
      follow(s)
    } else {
      aim(s, spot(s, s.from)) // stays where it was, fades
      s.copy.style.opacity = '0' // how it ends, even if the page is too busy to remove it at once
      s.played = [s.copy.animate([{ opacity: 1 }, { opacity: 0 }], FADE_MS)]
    }
    s.played![0].onfinish = () => slide.current === s && stop()
  }

  // From the screen's pixels to the copy's own (it scrolls with a list, see above)
  function spot(s: Slide, b: Box): Spot {
    const zoom = currentZoom()
    const origin = s.copy.getBoundingClientRect()
    return { x: (b.left - origin.left) / zoom, y: (b.top - origin.top) / zoom, w: b.width / zoom, h: b.height / zoom }
  }

  // Sends the line to `to`. Mid-slide (the tab moved), the move keeps its timing: it bends
  // toward the new place, as the frame-by-frame slide did.
  function aim(s: Slide, to: Spot) {
    const ends = s.ends!
    const bar = s.bar!
    const from = (s.origin ??= spot(s, s.from))
    const wide = Math.max(from.w, to.w)
    const move = (p: Spot) => ({ transform: `translate(${p.x}px, ${p.y}px)` })
    const cut = (p: Spot) => ({ transform: `translateX(${p.w - wide}px)` })
    s.to = to
    ends.style.width = `${wide}px`
    ends.style.height = `${to.h}px`
    // How it ends, even if the page is too busy to remove the copy right away
    ends.style.transform = move(to).transform
    bar.style.transform = cut(to).transform
    if (!s.target) return
    const moves = [
      [move(from), move(to)],
      [cut(from), cut(to)],
    ]
    if (s.played) moves.forEach((frames, i) => (s.played![i].effect as KeyframeEffect).setKeyframes(frames))
    // Same easing as step(): fast, then slowing down
    else s.played = moves.map((frames, i) => [ends, bar][i].animate(frames, { duration: SLIDE_MS, easing: 'cubic-bezier(0.33, 1, 0.68, 1)' }))
  }

  // Tabs widen or narrow while their ✕ shows, the row may scroll: follows the new tab. Only
  // checks, the graphics card does the moving (a busy page just checks less often).
  function follow(s: Slide) {
    s.frame = requestAnimationFrame(() => {
      if (!s.target?.isConnected) return stop()
      const to = spot(s, box(s.target))
      const was = s.to!
      const moved = Math.max(Math.abs(to.x - was.x), Math.abs(to.y - was.y), Math.abs(to.w - was.w), Math.abs(to.h - was.h))
      if (moved > 0.5) aim(s, to)
      follow(s)
    })
  }

  // Where a line or mark is drawn now, in screen pixels (mid-move)
  function drawnAt(s: Slide): Box {
    if (!s.target || !s.ends || !s.bar) return s.from
    const ends = s.ends.getBoundingClientRect()
    const bar = s.bar.getBoundingClientRect()
    return { left: ends.left, top: ends.top, width: bar.right - ends.left, height: ends.height }
  }

  useLayoutEffect(() => {
    const prevKey = last.current
    last.current = key
    if (prevKey === key) return
    const target = (key && line(key)) || null
    const old = (prevKey && line(prevKey)) || null // gone if that tab was closed
    // From where the line is now: mid-slide, or on the old tab
    const running = slide.current
    const from = running ? (kind === 'fill' ? running.now : drawnAt(running)) : old && box(old)
    const look = target ?? old
    stop()
    if (!from || !look || !row.current || !animationsOn()) return

    const copy = document.createElement('div')
    const { backgroundColor, borderRadius } = getComputedStyle(look)
    copy.className = `${CLASS[kind]}-copy`
    if (kind === 'fill') row.current.prepend(copy) // first: the buttons cover it
    else if (kind === 'mark') row.current.append(copy) // last: over the items' backgrounds
    else {
      // A line: on the page, cut at the row's sides (tabs scrolled out of view)
      const zoom = currentZoom()
      const bounds = row.current.getBoundingClientRect()
      copy.style.left = `${bounds.left / zoom}px`
      copy.style.width = `${bounds.width / zoom}px`
      document.body.append(copy)
    }
    target?.classList.add('sliding')
    const s: Slide = { copy, target, from, now: from, start: performance.now(), frame: 0 }
    slide.current = s
    if (kind !== 'fill') return play(s, backgroundColor, borderRadius)
    copy.style.backgroundColor = backgroundColor
    copy.style.borderRadius = borderRadius
    draw(s)
    s.frame = requestAnimationFrame((time) => step(s, time))
  }, [key])

  useLayoutEffect(() => stop, [])
}
