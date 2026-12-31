import { currentZoom } from './appearance'

export const MENU_EDGE = 8 // px kept free between a menu and the window's edge

// Where a menu may be, screen pixels: the whole window; in the PC's pop-up only the open email, the rest
// of its window isn't there (popup_window.rs)
const room = () =>
  document.querySelector('.mail-grown')?.getBoundingClientRect() ?? { left: 0, top: 0, right: window.innerWidth, bottom: window.innerHeight }

// A menu at x / y, screen pixels (mouse position): kept inside the window from its real size, and
// converted to the zoomed page (app scaling). alignRight / above: x / y is where it ends instead.
// Used by ContextMenu and TableMenu.
export function placeMenu(el: HTMLElement, x: number, y: number, alignRight = false, above = false) {
  const zoom = currentZoom()
  el.style.left = el.style.top = '0'
  const { width, height } = el.getBoundingClientRect()
  const left = alignRight ? x - width : x
  const top = above ? y - height : y
  const inside = room()
  el.style.left = `${Math.max(inside.left + MENU_EDGE, Math.min(left, inside.right - width - MENU_EDGE)) / zoom}px`
  el.style.top = `${Math.max(inside.top + MENU_EDGE, Math.min(top, inside.bottom - height - MENU_EDGE)) / zoom}px`
}

// A box by another one (screen pixels too), `gap` away: under it, else above it, else beside it.
// Under or above, their edges line up on the side of the screen the other one is on.
export function placeBy(el: HTMLElement, by: { left: number; top: number; right: number; bottom: number }, gap: number): 'below' | 'above' | 'beside' {
  const { width, height } = el.getBoundingClientRect()
  const right = by.left + by.right > window.innerWidth
  if (by.bottom + gap + height <= window.innerHeight - MENU_EDGE) {
    placeMenu(el, right ? by.right : by.left, by.bottom + gap, right)
    return 'below'
  }
  if (by.top - gap - height >= MENU_EDGE) {
    placeMenu(el, right ? by.right : by.left, by.top - gap, right, true)
    return 'above'
  }
  const roomRight = by.right + gap + width <= window.innerWidth - MENU_EDGE
  placeMenu(el, roomRight ? by.right + gap : by.left - gap, by.top, !roomRight)
  return 'beside'
}
