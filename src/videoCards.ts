import { useSyncExternalStore } from 'react'
import { read, write } from './localState'

// What the Video tab's hover cards show (Video settings → Hover cards, this PC): one checkbox per
// piece, all on at first. A kind of card with all its pieces off doesn't show at all.
export const VIDEO_PIECES = ['videoMoments', 'videoDetails', 'videoStats'] as const // i18n-ok
export const LIST_PIECES = ['listCounts', 'listTime', 'listLatest'] as const // i18n-ok
export type CardPiece = (typeof VIDEO_PIECES)[number] | (typeof LIST_PIECES)[number]

const KEY = 'syncr.video.cardPiecesOff'
let off: readonly CardPiece[] = read<CardPiece[]>(KEY, [])
const listeners = new Set<() => void>()

// How long the mouse rests on a row before its card opens (user, 2026-12-25), this PC. 0 = "At once":
// still a blink, so crossing the list doesn't open every card on the way.
export const CARD_DELAYS = [0, 300, 600]
const DELAY_KEY = 'syncr.video.cardDelay'
let delay = read<number>(DELAY_KEY, 300)

// Changed in the other window (the pop-up's Large cards follow Views and likes)
window.addEventListener('storage', (e) => {
  if (e.key !== KEY && e.key !== DELAY_KEY) return
  off = read<CardPiece[]>(KEY, [])
  delay = read<number>(DELAY_KEY, 300)
  for (const listener of listeners) listener()
})

export function setCardPiece(piece: CardPiece, on: boolean) {
  off = on ? off.filter((other) => other !== piece) : [...off.filter((other) => other !== piece), piece]
  write(KEY, off)
  for (const listener of listeners) listener()
}

export function setCardDelay(ms: number) {
  delay = ms
  write(DELAY_KEY, delay)
  for (const listener of listeners) listener()
}

function subscribe(listener: () => void) {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

export const useCardDelay = () => useSyncExternalStore(subscribe, () => delay)
export const cardWait = (ms: number) => Math.max(80, ms)

// Which pieces are on, followed live
export function useCardPieces() {
  const now = useSyncExternalStore(subscribe, () => off)
  return (piece: CardPiece) => !now.includes(piece)
}
