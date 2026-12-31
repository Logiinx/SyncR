// A menu still unfolding (0.24 s) can already be pressed. What the unfolding hides (its clip-path,
// index.css) isn't there for the mouse: a quick press on a line went to what's behind the menu,
// which closed it. Now such a press ends the unfolding and goes to the line under the mouse.
// Every menu that unfolds: right-click and "▾" menus, colors, slash menu, pop-ups of the strips.

const UNFOLDINGS = ['menu-in', 'popup-up-in'] // i18n-ok
const DOUBLE_CLICK = { ms: 500, px: 4 }

// Started once per page, before anything else listens to presses
export function startMenuPresses() {
  let menu: Element | null = null // the menu pressed while it unfolded, until the button is let go
  let pressed: Element | null = null // what's under the mouse in it
  let last = { time: -Infinity, x: 0, y: 0, button: -1 }

  // The same event, sent to what's really under the mouse
  function resend<E extends MouseEvent>(e: E, to: Element) {
    e.stopImmediatePropagation()
    return to.dispatchEvent(new (e.constructor as new (type: string, init: E) => E)(e.type, e))
  }

  window.addEventListener('pointerdown', (e) => {
    if (!e.isTrusted) return // the one sent again
    menu = pressed = null
    // The second click of a double-click was meant for what the first one hit, not for the menu it opened
    const twice = e.button === last.button && e.timeStamp - last.time < DOUBLE_CLICK.ms && Math.hypot(e.clientX - last.x, e.clientY - last.y) < DOUBLE_CLICK.px
    last = { time: e.timeStamp, x: e.clientX, y: e.clientY, button: e.button }
    if (twice) return
    menu = unfoldingAt(e)
    const under = menu && document.elementFromPoint(e.clientX, e.clientY)
    if (!under || !menu?.contains(under)) return // something over the menu (an Undo message): the press is its own
    pressed = under
    if (!resend(e, pressed)) e.preventDefault()
  }, true)

  window.addEventListener('mousedown', (e) => {
    if (!e.isTrusted || !pressed || menu?.contains(e.target as Node)) return
    e.preventDefault() // what's behind keeps its cursor and selection
    if (resend(e, pressed)) pressed.closest<HTMLElement>('input, textarea, button, [tabindex]')?.focus({ preventScroll: true })
  }, true)

  // Pressed on one thing and let go on another, a click goes to what holds both: here, that's what's
  // behind the menu. Sent to what holds the line pressed and the one under the mouse now.
  window.addEventListener('click', (e) => {
    if (!e.isTrusted || !pressed || menu?.contains(e.target as Node)) return
    const released = document.elementFromPoint(e.clientX, e.clientY)
    let to: Element | null = pressed
    while (to && !to.contains(released)) to = to.parentElement
    pressed = null
    if (to) resend(e, to)
  }, true)

  // The click comes right after: a later one is another press
  const over = () => setTimeout(() => (menu = pressed = null))
  window.addEventListener('pointerup', over, true)
  window.addEventListener('pointercancel', over, true)
}

// The menu unfolding whose place holds the mouse, though what's there was still hidden: unfolded at
// once. Not one that closes (inert): put back in the page to fold up, its opening starts again under that.
function unfoldingAt(e: MouseEvent) {
  for (const animation of document.getAnimations()) {
    if (!(animation instanceof CSSAnimation) || !UNFOLDINGS.includes(animation.animationName)) continue
    const el = (animation.effect as KeyframeEffect | null)?.target
    if (!el || el.closest('[inert]') || el.contains(e.target as Node)) continue
    const { left, right, top, bottom } = el.getBoundingClientRect()
    if (e.clientX < left || e.clientX >= right || e.clientY < top || e.clientY >= bottom) continue
    animation.finish()
    return el
  }
  return null
}
