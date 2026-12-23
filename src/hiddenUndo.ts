// The browser's own Undo (Ctrl+Z, a box's right-click menu) goes to the last thing typed anywhere on
// the page: with Settings open, or from the PIN's box, that's the note behind, which lost text
// without anyone seeing it. So a text's Undo and Redo go on only while typing in it, or when it's in
// view and nothing else is being typed in. The main window only (main.tsx): the others have no notes.

const typesIn = (el: Element | null) => el instanceof HTMLElement && (el.isContentEditable || el.matches('input, textarea'))

// Is the middle of its part inside the window what shows there? Not under a window, a picture…
function inView(el: Element) {
  const box = el.getBoundingClientRect()
  const x = (Math.max(box.left, 0) + Math.min(box.right, innerWidth)) / 2
  const y = (Math.max(box.top, 0) + Math.min(box.bottom, innerHeight)) / 2
  const shown = document.elementFromPoint(x, y)
  return !!shown && el.contains(shown)
}

export function blockHiddenUndo() {
  window.addEventListener('beforeinput', (event) => {
    if (event.inputType !== 'historyUndo' && event.inputType !== 'historyRedo') return
    const text = event.target
    const focused = document.activeElement
    if (!(text instanceof Element) || text.contains(focused)) return
    if (!typesIn(focused) && inView(text)) return
    event.preventDefault()
    event.stopImmediatePropagation()
  }, true)
}
