// Calls `then` when another window took the focus from this one (the quick card's box and the
// widgets' menu close then). Not for a flicker: while a window is being shown, Windows takes the
// keyboard from its page and gives it back ~4 ms later (measured), which closed the box as it opened.
// So it looks again a moment later. Returns what stops it.
const FLICKER_MS = 50

export function onFocusLost(then: () => void) {
  let timer = 0
  const blur = () => {
    window.clearTimeout(timer)
    timer = window.setTimeout(() => {
      if (!document.hasFocus()) then()
    }, FLICKER_MS)
  }
  addEventListener('blur', blur)
  return () => {
    window.clearTimeout(timer)
    removeEventListener('blur', blur)
  }
}
