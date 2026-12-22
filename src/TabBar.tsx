import { Plus, X } from 'lucide-react'
import { t } from './i18n'
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from 'react'
import { currentZoom } from './appearance'
import { TabLines, useTabLines } from './tabLines'
import { animationsOn, useListItems } from './animations'

// An open tab: a note, or the Games, Reminders or Mail tab
export interface Tab {
  id: string
  title: string
  icon?: ReactNode // special tabs (Games), so they don't look like a note with that name
  pinned?: boolean // first in the row, compact, no ✕ (App.tsx)
}

interface Props {
  tabs: Tab[]
  activeId: string | null
  onSelect: (id: string) => void
  onClose: (id: string) => void
  onNew: () => void
  onMenu: (id: string, x: number, y: number) => void
  onRename: (id: string) => void
  onReorder: (ids: string[], pinned: boolean) => void // the new order of the pinned or the other tabs
}

const MOUSE_DRAG_DISTANCE = 5 // px the mouse must move before a click becomes a drag
const TOUCH_HOLD_TIME = 400 // ms to hold a tab before it can be dragged on the phone
const TOUCH_SLOP = 8 // px a finger may move during the hold; more means it's a scroll
const PEEK = 24 // px of the next tab kept in view beside the open one, so you see there are more

// A press on a tab that may turn into a drag
interface Gesture {
  id: string
  pointerId: number
  pointerType: string
  startX: number
  startY: number
  index: number // in its group (pinned tabs, or the others)
  group: Tab[] // a tab moves only among its own group
  rects: DOMRect[] // where every tab of the group was when the press started
  held: boolean // touch: held long enough, can drag now
  dragging: boolean
  holdTimer?: number
}

interface Drag {
  id: string
  dx: number // how far the dragged tab follows the pointer
  to: number // where it would land
  shifts: number[] // how far each other tab slides aside to make room
  dropped: boolean // released, waiting for the new order to arrive
}

// Scrolls the tabs just enough to show the open one: when it changes (opened from the list, a link,
// a new note), once the notes are loaded at start, and when the row or a tab changes width
// (window, folding, a new tab growing in, a closed one going). Until you scroll or press the row yourself.
// Pinned tabs are outside the scrolling part, always in view.
function useOpenTabInView(row: RefObject<HTMLElement | null>, activeId: string | null, order: string) {
  const follow = useRef(true)
  const shown = useRef(false) // the first time, at start: no gliding

  useEffect(() => {
    const own = () => {
      follow.current = false
    }
    const el = row.current!
    el.addEventListener('pointerdown', own)
    el.addEventListener('wheel', own, { passive: true })
    return () => {
      el.removeEventListener('pointerdown', own)
      el.removeEventListener('wheel', own)
    }
  }, [row])

  useLayoutEffect(() => {
    follow.current = true
  }, [activeId])

  useLayoutEffect(() => {
    const el = row.current
    const tab = activeId && el?.querySelector(`[data-item="${CSS.escape(activeId)}"]`)
    if (!el || !tab) return
    const show = () => {
      if (!follow.current) return
      const zoom = currentZoom()
      const view = el.getBoundingClientRect()
      const box = tab.getBoundingClientRect()
      // How far it sticks out on each side, the peek included (a smaller one in a tight row: pinned
      // tabs on a phone). Too wide for the row: its start shows.
      const peek = Math.max(0, Math.min(PEEK, (view.width - box.width) / zoom / 2))
      const before = (view.left - box.left) / zoom + peek
      const after = (box.right - view.right) / zoom + peek
      const move = before > 0 ? -before : Math.min(after, -before)
      if (before > 1 || after > 1) {
        el.scrollTo({ left: el.scrollLeft + move, behavior: shown.current && animationsOn() ? 'smooth' : 'auto' })
      }
      shown.current = true
    }
    show()
    const sizes = new ResizeObserver(show)
    sizes.observe(el)
    for (const one of el.children) sizes.observe(one) // a closed one, still shrinking away, moves the others
    el.addEventListener('scrollend', show) // widths that changed mid-glide can leave it a bit short
    return () => {
      sizes.disconnect()
      el.removeEventListener('scrollend', show)
    }
  }, [row, activeId, order])
}

// The row of open notes at the top. Middle-click closes, double-click renames, right-click opens a menu.
// Drag a tab to move it (phone: hold, then drag; hold and release opens the menu).
// Pinned tabs come first, then a thin line, then the others: they don't scroll with the others
// and have no ✕ (closed from the menu only; middle-click does nothing). Special tabs show only
// their icon, notes a short title.
function TabBar({ tabs, activeId, onSelect, onClose, onNew, onMenu, onRename, onReorder }: Props) {
  const tabRefs = useRef(new Map<string, HTMLDivElement>())
  const gesture = useRef<Gesture | null>(null)
  const suppressClick = useRef(false)
  const [drag, setDrag] = useState<Drag | null>(null)
  const [lifted, setLifted] = useState<string | null>(null) // touch: held, ready to drag

  // After a drop, keep the tabs where they were dropped until the new order arrives
  // (it comes from the database a moment later), then remove the offsets in the same frame.
  const order = tabs.map((tab) => `${tab.id}${tab.pinned ? '*' : ''}`).join()
  const pinnedTabs = tabs.filter((tab) => tab.pinned)
  const otherTabs = tabs.filter((tab) => !tab.pinned)
  useLayoutEffect(() => {
    setDrag((current) => (current?.dropped ? null : current))
  }, [order])

  // While dragging with a finger, stop the tab row from scrolling. The open tab's line slides
  // over the whole row (pinned tabs too).
  const rowRef = useRef<HTMLDivElement>(null)
  const lines = useTabLines(rowRef, activeId)
  useListItems(rowRef) // opened tabs grow in, closed ones shrink away
  const scrollRef = useRef<HTMLElement>(null)
  useOpenTabInView(scrollRef, activeId, order)
  useEffect(() => {
    const nav = rowRef.current!
    const onTouchMove = (e: TouchEvent) => {
      if (gesture.current?.held) e.preventDefault()
    }
    nav.addEventListener('touchmove', onTouchMove, { passive: false })
    return () => nav.removeEventListener('touchmove', onTouchMove)
  }, [])

  function reset() {
    clearTimeout(gesture.current?.holdTimer)
    gesture.current = null
    setLifted(null)
  }

  function onPointerDown(e: React.PointerEvent, id: string, index: number, group: Tab[]) {
    if (e.button !== 0 || (e.target as HTMLElement).closest('.tab-close')) return
    const rects = group.map((tab) => tabRefs.current.get(tab.id)!.getBoundingClientRect())
    const g: Gesture = {
      id,
      pointerId: e.pointerId,
      pointerType: e.pointerType,
      startX: e.clientX,
      startY: e.clientY,
      index,
      group,
      rects,
      held: false,
      dragging: false,
    }
    if (e.pointerType === 'touch') {
      g.holdTimer = window.setTimeout(() => {
        g.held = true
        setLifted(id)
      }, TOUCH_HOLD_TIME)
    }
    gesture.current = g
  }

  function onPointerMove(e: React.PointerEvent) {
    const g = gesture.current
    if (!g || e.pointerId !== g.pointerId) return
    const dx = e.clientX - g.startX
    const distance = Math.hypot(dx, e.clientY - g.startY)

    if (!g.dragging) {
      if (g.pointerType === 'touch') {
        if (!g.held) {
          if (distance > TOUCH_SLOP) reset() // moved too early: it's a scroll
          return
        }
      } else if (distance < MOUSE_DRAG_DISTANCE) return
      g.dragging = true
      tabRefs.current.get(g.id)!.setPointerCapture(e.pointerId)
    }
    updateDrag(g, dx)
  }

  // Works out where the dragged tab would land and which tabs slide aside
  function updateDrag(g: Gesture, dx: number) {
    const { rects, index } = g
    const last = rects.length - 1
    // The tab stays within the row
    dx = Math.max(rects[0].left - rects[index].left, Math.min(rects[last].right - rects[index].right, dx))
    const center = (r: DOMRect) => (r.left + r.right) / 2
    // It takes a neighbor's place once its front edge passes that neighbor's middle
    let to = index
    while (to < last && rects[index].right + dx > center(rects[to + 1])) to++
    while (to > 0 && rects[index].left + dx < center(rects[to - 1])) to--
    // The space the dragged tab leaves: its width plus the gap between tabs
    const gap = last > 0 ? rects[1].left - rects[0].right : 0
    const slot = rects[index].width + gap
    const shifts = rects.map((_, i) => (i > index && i <= to ? -slot : i < index && i >= to ? slot : 0))
    setDrag({ id: g.id, dx, to, shifts, dropped: false })
  }

  function onPointerUp(e: React.PointerEvent) {
    const g = gesture.current
    if (!g || e.pointerId !== g.pointerId) return
    reset()
    if (g.dragging) {
      suppressClick.current = true
      setTimeout(() => (suppressClick.current = false))
      if (drag && drag.to !== g.index) {
        const ids = g.group.map((tab) => tab.id)
        ids.splice(drag.to, 0, ...ids.splice(g.index, 1))
        setDrag({ ...drag, dropped: true })
        onReorder(ids, !!g.group[0]?.pinned)
      } else setDrag(null)
    } else if (g.held) {
      // Held without moving: the menu, like a long-press anywhere else
      suppressClick.current = true
      setTimeout(() => (suppressClick.current = false))
      onMenu(g.id, e.clientX, e.clientY)
    }
  }

  function onPointerCancel() {
    reset()
    setDrag(null)
  }

  function renderTab(tab: Tab, index: number, group: Tab[]) {
    const isDragged = drag?.id === tab.id
    // Measured in screen pixels; the page is scaled by the app scaling setting
    const offset = (drag && group.some((t) => t.id === drag.id) ? (isDragged ? drag.dx : drag.shifts[index]) : 0) / currentZoom()
    let className = tab.id === activeId ? 'tab active' : 'tab' // i18n-ok
    if (tab.pinned) className += tab.icon ? ' pinned icon-only' : ' pinned' // i18n-ok
    if (lines.hovered === tab.id) className += ' hovered'
    if (isDragged) className += ' drag-source'
    if (lifted === tab.id) className += ' lifted'
    return (
      <div
        key={tab.id}
        data-item={tab.id}
        {...lines.tabProps(tab.id)}
        ref={(el) => {
          if (el) tabRefs.current.set(tab.id, el)
          else tabRefs.current.delete(tab.id)
        }}
        className={className}
        style={offset ? { transform: `translateX(${offset}px)` } : undefined}
        onPointerDown={(e) => onPointerDown(e, tab.id, index, group)}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={onPointerCancel}
        onClick={() => !suppressClick.current && onSelect(tab.id)}
        onAuxClick={(e) => e.button === 1 && !tab.pinned && onClose(tab.id)}
        onDoubleClick={() => onRename(tab.id)}
        onContextMenu={(e) => {
          e.preventDefault()
          // Phone: the menu opens on release instead (see onPointerUp), so holding can drag
          if (gesture.current?.pointerType === 'touch') return
          onMenu(tab.id, e.clientX, e.clientY)
        }}
        title={tab.title}
      >
        {/* Pinned special tabs: only the icon (the open tab's line goes under it) */}
        {!(tab.pinned && tab.icon) && tab.icon}
        <span className="tab-title">
          {tab.pinned && tab.icon ? tab.icon : tab.title}
          <TabLines />
        </span>
        {!tab.pinned && (
          <button
            className="tab-close"
            onClick={(e) => {
              e.stopPropagation()
              onClose(tab.id)
            }}
            title={t('Close tab')}
          >
            <X size={13} />
          </button>
        )}
      </div>
    )
  }

  return (
    <>
      <div
        className={drag ? 'tab-row dragging' : 'tab-row'}
        data-tauri-drag-region
        ref={rowRef}
        onPointerLeave={lines.onRowLeave}
      >
        {pinnedTabs.length > 0 && (
          <>
            <div className="tabs-pinned" data-tauri-drag-region>
              {pinnedTabs.map((tab, index) => renderTab(tab, index, pinnedTabs))}
            </div>
            <span className="tabs-divider" />
          </>
        )}
        <nav className="tabs" data-tauri-drag-region ref={scrollRef}>
          {otherTabs.map((tab, index) => renderTab(tab, index, otherTabs))}
        </nav>
      </div>
      {/* Outside the scrolling strip, so it stays visible when there are many tabs */}
      <button className="tab-new" onClick={onNew} title={t('New note')}>
        <Plus size={18} />
      </button>
    </>
  )
}

export default TabBar
