import { useEffect, useLayoutEffect, useRef, type RefObject } from 'react'
import { onBackgroundChange, type ScreenFor } from './desktop'
import { isPcApp } from './platform'
import { placeCards, placePopup } from './popupWindow'

// Keeps the part of a pop-up's window that exists around its cards (placeCards in popupWindow.ts): as soon
// as they grow, a bit ahead of them, so it's asked once per movement; back to their height once they're
// still. Also when the screen or corner is changed in Settings (main window, same storage). One at a time
// (asynchronous).
const AHEAD = 300 // px
const STILL_MS = 120

// own: another part instead, while there's one: an email being read; `whole`: the window itself gets that
// size (the frame to drag). Returns a function to fit it again (own changed), done once Windows has.
export function usePopupFit(of: ScreenFor, stackRef: RefObject<HTMLElement | null>, own?: () => (Size & { whole?: boolean }) | null) {
  const latest = useRef(own)
  latest.current = own
  const fitRef = useRef(() => Promise.resolve())
  // Nothing drawn until the window has its size, or Windows shows the first cards in the wrong place for a
  // moment (index.css, data-placing)
  useLayoutEffect(() => {
    if (isPcApp()) document.documentElement.dataset.placing = ''
  }, [])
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
        .then(() => {
          const part = latest.current?.()
          return part?.whole ? fitWhole(of, part) : fitCards(of, part ?? { height })
        })
        .catch((error) => console.error(error))
        .finally(() => delete document.documentElement.dataset.placing)
      return queue
    }
    const follow = () => {
      if (latest.current?.()) return
      if (cards() > shown) void ask(cards() + AHEAD)
      window.clearTimeout(timer)
      timer = window.setTimeout(() => cards() !== shown && ask(cards()), STILL_MS)
    }
    const again = () => ask(cards())
    fitRef.current = again
    void again() // before the first card is there: the window is already tall
    const observer = new ResizeObserver(follow)
    observer.observe(stack)
    const stop = onBackgroundChange(() => void again())
    return () => {
      window.clearTimeout(timer)
      observer.disconnect()
      stop()
    }
  }, [of]) // eslint-disable-line react-hooks/exhaustive-deps
  return fitRef
}

export type Size = { width: number; height: number }

// Where the page draws the cards in the window (index.css, .popup-page #root). room: the window's real size, as
// 100vw and 100vh are rounded up (2 px too much at 175%): the cards' right and bottom edges were cut off.
function draw(room: Size, anchor: string, pad: number, side = 'left', cards?: number) {
  const { dataset, style } = document.documentElement
  dataset.anchor = anchor
  dataset.side = side
  style.setProperty('--popup-pad', `${pad}px`)
  style.setProperty('--popup-cards', cards ? `${cards}px` : '100%')
  style.setProperty('--window-w', `${room.width}px`)
  style.setProperty('--window-h', `${room.height}px`)
}

async function fitCards(of: ScreenFor, part: { width?: number; height: number }) {
  const { room, anchor, pad, side, cards, windowWidth } = await placeCards(of, part)
  draw(room, anchor, pad, side, cards)
  // Windows is done before the page knows its new width (the cards are on its right side)
  for (let i = 0; i < 50 && Math.abs(window.innerWidth - windowWidth) > 1; i++) await new Promise((resolve) => setTimeout(resolve, 10))
}

export async function fitWhole(of: ScreenFor, size: Size) {
  draw(await placePopup(of, size), 'top', 0) // i18n-ok
}
