import { Fragment, type ReactNode, useEffect, useLayoutEffect, useReducer, useRef, useState } from 'react'
import { Check, ChevronRight, type LucideIcon } from 'lucide-react'
import { currentZoom } from './appearance'
import { useBack } from './backStack'
import { MENU_EDGE, placeMenu } from './menuPlace'

export interface MenuItem {
  label: string
  icon?: LucideIcon // before the label
  iconNode?: ReactNode // an icon of its own before the label (a video folder's: FolderIcon), 15 px
  indent?: number // steps to the right (a folder inside another: one per level)
  danger?: boolean // red; put it last: it always gets the line above it
  divider?: boolean // a thin line above it (starts a new group of actions)
  section?: string // a small dim title above it, naming the group it starts (only when there are two to tell apart)
  swatch?: string // a small round color dot before the label (a CSS color)
  checked?: boolean // a ✓ after the label (the current choice)
  disabled?: boolean // grayed, can't be pressed
  info?: boolean // only says something (icon and label, dim), never pressed
  hint?: string // tooltip
  detail?: string // short dim text after the label, cut with … when long (the whole of it: put it in hint)
  detailRight?: boolean // the detail at the line's end, under the other lines' (a date)
  keepFocus?: boolean // pressing it leaves the cursor where it is (e.g. in the text being edited)
  stayOpen?: boolean // pressing it leaves the menu open (ticks often changed several in a row)
  onPreview?: (on: boolean) => void // the mouse came onto it (true) or left it (false): shows what it would do
  onClick?: () => void
  // A list of its own (e.g. Move to folder), with a › after the label: with a mouse it opens beside
  // the menu on hover (or a click); on a touch screen a tap shows it in the menu's place, under its title.
  // With an onClick too (Add to Rewatch): a click does that right away, the list is only for choosing.
  // footer: more under its lines (a box to type in), given what closes the menu
  submenu?: { title: string; items: MenuItem[]; footer?: (close: () => void) => ReactNode }
}

interface Props {
  x: number
  y: number
  items: MenuItem[]
  header?: { title: string; subtitle?: string } // what was right-clicked (e.g. a mail), above a line
  alignRight?: boolean // x is where the menu ends, not where it starts (a menu under a button on the right)
  above?: boolean // y is where the menu ends, not where it starts (a menu over a button at the bottom)
  onClose: () => void
}

const EDGE = MENU_EDGE
const GAP = 2 // px between the menu and its side list
const SWITCH_AFTER = 120 // ms over another line before an open side list gives way (the mouse crossing it)
const hasMouse = () => window.matchMedia('(hover: hover) and (pointer: fine)').matches

// Escape closes an open menu and nothing else: caught before the window it's in (Settings), or what
// else listens (an open email), can take it too
export function useMenuEscape(onClose: () => void, active = true) {
  useEffect(() => {
    if (!active) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return
      e.stopPropagation()
      onClose()
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [onClose, active])
}

// Right-click menu (long press on a phone). Closes on any click elsewhere, Escape or Back
// (backStack.ts; a list shown in the menu's place goes back to the menu first).
function ContextMenu({ x, y, items, header, alignRight, above, onClose }: Props) {
  useMenuEscape(onClose)

  // The side list open (the index of its line), or on a touch screen the list shown instead
  const [open, setOpen] = useState<number | null>(null)
  const [inPlace, setInPlace] = useState<MenuItem['submenu'] | null>(null)
  const switchTimer = useRef<number | undefined>(undefined)
  useEffect(() => () => clearTimeout(switchTimer.current), [])

  // x / y are screen pixels (mouse position): keep the menu inside the window, from its real size
  // (again when it changes, e.g. to a color list), and convert to the zoomed page (app scaling)
  const box = useRef<HTMLDivElement>(null)
  const side = useRef<HTMLDivElement>(null)
  // Placed again when the window (a phone's keyboard) or a list's own size changes (a line under a box)
  const [, placeAgain] = useReducer((count: number) => count + 1, 0)
  useEffect(() => {
    const sizes = new ResizeObserver(placeAgain)
    for (const el of [box.current, side.current]) if (el) sizes.observe(el)
    window.addEventListener('resize', placeAgain)
    return () => {
      sizes.disconnect()
      window.removeEventListener('resize', placeAgain)
    }
  }, [open, inPlace])
  useBack(() => (inPlace ? setInPlace(null) : onClose()), true, box)
  useLayoutEffect(() => {
    const el = box.current
    if (!el) return
    placeMenu(el, x, y, alignRight, above)
    const zoom = currentZoom()
    // The side list: right of the menu (left when there's no room), its first line level with the open line
    const list = side.current
    const line = open === null ? null : el.querySelector<HTMLElement>(`[data-line="${open}"]`)
    const first = list?.querySelector<HTMLElement>('button')
    if (!list || !line || !first) return
    list.style.left = list.style.top = '0'
    const menu = el.getBoundingClientRect()
    const size = list.getBoundingClientRect()
    const top = line.getBoundingClientRect().top - (first.getBoundingClientRect().top - size.top)
    const sideLeft = menu.right + GAP + size.width <= window.innerWidth - EDGE ? menu.right + GAP : menu.left - GAP - size.width
    list.style.left = `${Math.max(EDGE, sideLeft) / zoom}px`
    list.style.top = `${Math.max(EDGE, Math.min(top, window.innerHeight - size.height - EDGE)) / zoom}px`
  })

  // Hovering a line: a side list opens at once; another line takes over only after SWITCH_AFTER,
  // so crossing lines on the way to the open list doesn't close it
  function hover(index: number) {
    if (!hasMouse()) return
    clearTimeout(switchTimer.current)
    const wanted = items[index].submenu && !items[index].disabled ? index : null
    if (wanted === open) return
    if (side.current?.querySelector('input')?.value) return // typing in the open list: the mouse passing by doesn't close it
    if (open === null) setOpen(wanted)
    else switchTimer.current = window.setTimeout(() => setOpen(wanted), SWITCH_AFTER)
  }
  function choose(item: MenuItem) {
    if (item.submenu && !(item.onClick && hasMouse())) {
      clearTimeout(switchTimer.current)
      if (hasMouse()) setOpen(items.indexOf(item))
      else setInPlace(item.submenu)
      return
    }
    if (!item.stayOpen) onClose()
    item.onClick?.()
  }

  const shown = inPlace ? inPlace.items : items
  const shownHeader = inPlace ? { title: inPlace.title } : header
  const sideList = open !== null && !inPlace ? items[open]?.submenu : undefined
  // One menu's lines; main: the menu itself (its lines can open a side list)
  const lines = (list: MenuItem[], main: boolean) =>
    list.map((item, index) => (
      // Labels can repeat (two Board groups with the same name): the place makes it unique
      <Fragment key={`${index}:${item.label}`}>
        {(item.divider || item.danger) && index > 0 && <div className="context-menu-divider" />}
        {item.section && <div className="context-menu-section" title={item.section}>{item.section}</div>}
        {item.info ? (
          <div className="context-menu-info" title={item.hint ?? item.label}>
            {item.icon && <item.icon size={15} className="menu-icon" />}
            <span>{item.label}</span>
          </div>
        ) : <button
          className={[item.danger && 'danger', main && open === index && 'open'].filter(Boolean).join(' ')}
          data-line={main ? index : undefined}
          disabled={item.disabled}
          title={item.hint}
          style={item.indent ? { paddingLeft: 10 + item.indent * 16 } : undefined}
          onMouseDown={item.keepFocus ? (e) => e.preventDefault() : undefined}
          onMouseEnter={main || item.onPreview ? () => {
            if (main) hover(index)
            item.onPreview?.(true)
          } : undefined}
          onMouseLeave={item.onPreview ? () => item.onPreview?.(false) : undefined}
          onClick={() => choose(item)}
        >
          {item.icon && <item.icon size={15} className="menu-icon" />}
          {item.iconNode && <span className="menu-icon menu-own-icon">{item.iconNode}</span>}
          {item.swatch && <span className="menu-swatch" style={{ background: item.swatch }} />}
          {item.label}
          {item.detail && <span className={item.detailRight ? 'menu-detail menu-detail-right' : 'menu-detail'}>{item.detail}</span>}
          {item.checked && <Check size={14} className="menu-check" />}
          {item.submenu && <ChevronRight size={14} className="menu-check" />}
        </button>}
      </Fragment>
    ))

  const footer = (render: (close: () => void) => ReactNode) => (
    <>
      <div className="context-menu-divider" />
      {render(onClose)}
    </>
  )

  return (
    <div
      className="menu-backdrop"
      onMouseDown={onClose}
      onContextMenu={(e) => {
        e.preventDefault()
        onClose()
      }}
    >
      <div className={above ? 'context-menu above' : 'context-menu'} ref={box} onMouseDown={(e) => e.stopPropagation()}>
        {shownHeader && (
          <>
            <div className="context-menu-header">
              <span className="context-menu-title" title={shownHeader.title}>{shownHeader.title}</span>
              {shownHeader.subtitle && <span className="context-menu-subtitle" title={shownHeader.subtitle}>{shownHeader.subtitle}</span>}
            </div>
            <div className="context-menu-divider" />
          </>
        )}
        {lines(shown, !inPlace)}
        {inPlace?.footer && footer(inPlace.footer)}
      </div>
      {sideList && (
        <div className="context-menu" ref={side} onMouseDown={(e) => e.stopPropagation()} onMouseEnter={() => clearTimeout(switchTimer.current)}>
          {lines(sideList.items, false)}
          {sideList.footer && footer(sideList.footer)}
        </div>
      )}
    </div>
  )
}

export default ContextMenu
