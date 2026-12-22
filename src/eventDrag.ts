import type { PointerEvent as ReactPointerEvent } from 'react'
import { currentZoom } from './appearance'
import type { CalendarEvent } from './db'
import { edgeScroll } from './edgeScroll'
import { canMoveTo, onDay } from './moveTime'

// Reminders' month grid, with a mouse: press an event and drag it to another day (mockup
// drag-event.html, A). A copy follows the mouse, the event itself stays, faded, and the day under
// the mouse lights up (MonthGrid's data-day), unless the event can't go there. Escape: it goes back.
// Marks are attributes set directly (data-dragged, data-drop): React doesn't redraw on each move,
// and doesn't wipe them when it does (every 30 s, or after a refresh).

const START = 5 // px before it's a drag: a click still opens the event
const LANDING_MS = 500 // at most: the copy stays on its new day until the event shows there

export function dragEvent(press: ReactPointerEvent<HTMLElement>, event: CalendarEvent, onMove: (start: number) => void) {
  if (press.button !== 0 || press.pointerType !== 'mouse') return
  const source = press.currentTarget
  const page = source.closest<HTMLElement>('.page')
  const box = source.getBoundingClientRect()
  const pressed = { x: press.clientX, y: press.clientY }
  const mouse = { ...pressed }
  let copy: HTMLElement | null = null
  let frame = 0
  let day: HTMLElement | null = null // the lit one
  let start = 0 // the event's start on it

  function lift() {
    copy = source.cloneNode(true) as HTMLElement
    copy.classList.add('calendar-dragged')
    copy.style.fontSize = getComputedStyle(source).fontSize // relative to the page's, which it leaves
    copy.style.width = `${box.width / currentZoom()}px`
    document.body.append(copy)
    source.setAttribute('data-dragged', '')
    document.documentElement.classList.add('dragging-event')
  }

  function light(next: HTMLElement | null) {
    if (next === day) return
    day?.removeAttribute('data-drop')
    next?.setAttribute('data-drop', '')
    day = next
  }

  function place() {
    // On whole screen pixels: the text stays sharp
    const at = (value: number) => `${Math.round(value * devicePixelRatio) / devicePixelRatio / currentZoom()}px`
    copy!.style.left = at(mouse.x - (pressed.x - box.left))
    copy!.style.top = at(mouse.y - (pressed.y - box.top))
    const cell = document.elementFromPoint(mouse.x, mouse.y)?.closest<HTMLElement>('.calendar-day') ?? null
    const own = cell !== null && cell === source.closest('.calendar-day')
    start = cell?.dataset.day ? onDay(event.start, Number(cell.dataset.day)) : 0
    const possible = start > 0 && canMoveTo(start, event, Date.now())
    light(possible && !own ? cell : null)
    document.documentElement.classList.toggle('no-drop', cell !== null && !possible && !own)
  }

  function tick() {
    if (!source.isConnected) return end() // moved or deleted meanwhile (a refresh)
    if (page) edgeScroll(page, mouse.y)
    place()
    frame = requestAnimationFrame(tick)
  }

  function move(e: PointerEvent) {
    mouse.x = e.clientX
    mouse.y = e.clientY
    if (!(e.buttons & 1)) return end() // let go where the page couldn't see it
    if (copy || Math.hypot(mouse.x - pressed.x, mouse.y - pressed.y) < START) return
    lift()
    tick()
  }

  const onKey = (e: KeyboardEvent) => {
    if (e.key !== 'Escape' || !copy) return
    e.stopPropagation()
    end()
  }

  function end(e?: PointerEvent) {
    cancelAnimationFrame(frame)
    window.removeEventListener('pointermove', move)
    window.removeEventListener('pointerup', end)
    window.removeEventListener('pointercancel', end)
    window.removeEventListener('keydown', onKey, true)
    if (!copy) return
    const dropped = e?.type === 'pointerup'
    if (dropped) {
      // Exactly where it's let go
      mouse.x = e.clientX
      mouse.y = e.clientY
      place()
      swallowClick()
    } else window.addEventListener('pointerup', swallowClick, { once: true }) // Escape: the button is still down
    document.documentElement.classList.remove('dragging-event', 'no-drop')
    const lifted = copy
    const landing = day
    const clear = () => {
      lifted.remove()
      source.removeAttribute('data-dragged')
      landing?.removeAttribute('data-drop')
    }
    if (!dropped || !landing) return clear()
    onMove(start)
    const since = performance.now()
    const settle = () => (source.isConnected && performance.now() - since < LANDING_MS ? requestAnimationFrame(settle) : clear())
    settle()
  }

  window.addEventListener('pointermove', move)
  window.addEventListener('pointerup', end)
  window.addEventListener('pointercancel', end)
  window.addEventListener('keydown', onKey, true)
}

// The click that ends a drag mustn't also open the event, or add one on the day under it
function swallowClick() {
  const swallow = (e: Event) => e.stopPropagation()
  window.addEventListener('click', swallow, { capture: true, once: true })
  window.setTimeout(() => window.removeEventListener('click', swallow, true), 0)
}
