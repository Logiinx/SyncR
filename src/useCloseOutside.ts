import { useEffect, type RefObject } from 'react'

// A box opened from a button (the color box of the toolbar and of the Board's cards): a click
// elsewhere or Escape closes it. A click on its button doesn't: the button does that itself.
export function useCloseOutside(open: boolean, box: RefObject<HTMLElement | null>, button: string, close: () => void) {
  useEffect(() => {
    if (!open) return
    const onDown = (e: PointerEvent) => {
      const target = e.target as HTMLElement
      if (!box.current?.contains(target) && !target.closest(button)) close()
    }
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && close()
    document.addEventListener('pointerdown', onDown)
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('pointerdown', onDown)
      document.removeEventListener('keydown', onKey)
    }
  }) // every time, so `close` is never an old one
}
