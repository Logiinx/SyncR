import { useLayoutEffect, useRef, type RefObject } from 'react'
import { animationsOn, asCopy, EASE_OPEN, itemFrames, itemIn, TIMING, upright } from './animations'

// In the PC's pop-ups a card opens and closes in place (user, 2026-12-31, mockup notifications.html,
// "Unfold"): one that arrives grows from nothing, the others making room; one that goes folds, and they
// close the gap; one that changes height (a card that becomes a row, a file that has arrived) grows or
// shrinks to it. The window stays still meanwhile (placeCards in popupWindow.ts).
const ITEMS = '.reminder-popup > *, .card-stack > *'
const folding = new WeakSet<Element>() // gone from React, put back while they fold
const moves = new WeakMap<Element, { move: Animation; to: number }>() // the last movement of each, and the height it ends at

const itemsOf = (root: Element) => [...root.querySelectorAll<HTMLElement>(ITEMS)].filter((el) => !folding.has(el))

// `still`: when it changes, everything changed at once (an email opened to read, SyncR locked): no movement
export function useUnfold(ref: RefObject<HTMLElement | null>, still: string) {
  const last = useRef<{ items: { el: HTMLElement; parent: Element | null }[]; still: string } | null>(null)
  // As they are on screen before this change (React hasn't touched the page yet)
  const before = new Map(ref.current && animationsOn() ? itemsOf(ref.current).map((el) => [el, drawn(el)] as const) : [])
  useLayoutEffect(() => {
    const root = ref.current
    const items = root ? itemsOf(root).map((el) => ({ el, parent: el.parentElement })) : []
    const prev = last.current
    last.current = root ? { items, still } : null
    if (root && prev && prev.still !== still) root.querySelectorAll(ITEMS).forEach((el) => folding.has(el) && el.remove())
    if (!prev || !root || prev.still !== still || !animationsOn()) return
    const known = new Set(prev.items.map(({ el }) => el))
    for (const { el, parent } of items) {
      if (!known.has(el)) {
        // A new card of several is one thing: not each of its rows too
        if (parent && !(parent.matches('.card-stack') && !known.has(parent as HTMLElement))) arrive(el, parent)
      } else if (!el.matches('.card-stack')) resize(el, before.get(el)) // a stack follows what's in it
    }
    const order = prev.items
    const inIt = (list: typeof order, parent: Element) => list.filter((one) => one.parent === parent)
    order.forEach(({ el, parent }, i) => {
      if (el.isConnected || !parent?.isConnected) return
      // The first of a list closed (the newest email): above the one that takes its place, which moves up
      // as it folds, both as long, so the others don't move. Not when a newer one took it: it's below that.
      const was = inIt(order, parent)
      const now = inIt(items, parent)
      if (was[0].el === el && now.length && now.length < was.length) return fold(el, parent, now[0].el, before.get(el)?.frame, TIMING.unfold)
      const next = order.slice(i + 1).find((other) => other.parent === parent && other.el.isConnected && other.el.parentElement === parent)
      fold(el, parent, next?.el ?? null, before.get(el)?.frame)
    })
  })
}

// Its height and what's around it, in the middle of a movement too
function drawn(el: HTMLElement) {
  return { size: el.offsetHeight, frame: { ...upright(el), height: getComputedStyle(el).height, overflow: 'hidden' } }
}

function arrive(el: HTMLElement, parent: Element) {
  const to = el.offsetHeight
  const move = itemIn(el, parent, TIMING.unfold)
  if (move) moves.set(el, { move, to })
}

function resize(el: HTMLElement, from: ReturnType<typeof drawn> | undefined) {
  if (!from) return
  const last = moves.get(el)
  if (last?.move.playState === 'running') {
    // Moving already: does it still end at the right height? (at its end for a moment, to measure)
    const at = last.move.currentTime
    last.move.currentTime = TIMING.unfold
    if (Math.abs(el.offsetHeight - last.to) < 1) return void (last.move.currentTime = at)
    last.move.cancel()
  } else if (Math.abs(el.offsetHeight - from.size) < 1) return
  const to = el.offsetHeight
  moves.set(el, { move: el.animate([from.frame, { ...upright(el), overflow: 'hidden' }], { duration: TIMING.unfold, easing: EASE_OPEN }), to })
}

function fold(el: HTMLElement, parent: Element, next: Node | null, from?: Keyframe, duration = TIMING.refold) {
  moves.get(el)?.move.cancel()
  folding.add(el)
  asCopy(el)
  parent.insertBefore(el, next)
  const [gone, there] = itemFrames(el, parent)
  el.animate([from ?? there, gone], { duration, easing: EASE_OPEN, fill: 'forwards' }).finished.finally(() => el.remove())
}
