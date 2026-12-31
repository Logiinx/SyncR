import { useEffect, useRef, type RefObject } from 'react'
import { onBackgroundChange, type ScreenFor } from './desktop'
import { isPcApp } from './platform'
import { placeCards, placePopup } from './popupWindow'

// Keeps a pop-up's window around its cards (placeCards in popupWindow.ts): as soon as they grow, a bit
// ahead of them, so it's asked once per movement; back to their height once they're still. Also when the
// screen or corner is changed in Settings (main window, same storage). One at a time (asynchronous).
const AHEAD = 300 // px
const STILL_MS = 120

// own: the window's exact size instead, while there's one (an email being read, the frame to drag);
// placed: called once it has it. Returns a function to fit it again (own changed).
export function usePopupFit(of: ScreenFor, stackRef: RefObject<HTMLElement | null>, own?: () => Size | null, placed?: () => void) {
  const latest = useRef({ own, placed })
  latest.current = { own, placed }
  const fitRef = useRef(() => {})
  useEffect(() => {
    const stack = stackRef.current
    if (!stack || !isPcApp()) return
    let queue = Promise.resolve()
    let shown = 0 // how high the part with the cards is
    let timer = 0
    const cards = () => Math.ceil(stack.getBoundingClientRect().height)
    const ask = (height: number) => {
      shown = height
      queue = queue
        .then(async () => {
          const size = latest.current.own?.()
          if (size) {
            await fitWhole(of, size)
            latest.current.placed?.()
            return
          }
          await fitCards(of, height)
        })
        .catch((error) => console.error(error))
    }
    const follow = () => {
      if (latest.current.own?.()) return
      if (cards() > shown) ask(cards() + AHEAD)
      window.clearTimeout(timer)
      timer = window.setTimeout(() => cards() !== shown && ask(cards()), STILL_MS)
    }
    const again = () => ask(cards())
    fitRef.current = again
    again() // before the first card is there: the window is already tall
    const observer = new ResizeObserver(follow)
    observer.observe(stack)
    const stop = onBackgroundChange(again)
    return () => {
      window.clearTimeout(timer)
      observer.disconnect()
      stop()
    }
  }, [of]) // eslint-disable-line react-hooks/exhaustive-deps
  return fitRef
}

export type Size = { width: number; height: number }

// Where the page draws the cards in the window (index.css, .popup-page #root)
function draw(anchor: string, pad: number) {
  document.documentElement.dataset.anchor = anchor
  document.documentElement.style.setProperty('--popup-pad', `${pad}px`)
}

export async function fitCards(of: ScreenFor, height: number) {
  const { anchor, pad } = await placeCards(of, height)
  draw(anchor, pad)
}

export async function fitWhole(of: ScreenFor, size: Size) {
  await placePopup(of, size)
  draw('top', 0) // i18n-ok
}
