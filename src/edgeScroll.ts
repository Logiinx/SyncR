export const EDGE = 30 // px from the box's top or bottom edge where it scrolls
const SCROLL_STEP = 8 // px per frame

// While dragging, called on each frame: the box scrolls when the mouse is near its top or bottom edge
export function edgeScroll(box: HTMLElement, pointerY: number, top = box.getBoundingClientRect().top) {
  const { bottom } = box.getBoundingClientRect()
  if (pointerY < top + EDGE) box.scrollTop -= SCROLL_STEP
  else if (pointerY > bottom - EDGE) box.scrollTop += SCROLL_STEP
}
