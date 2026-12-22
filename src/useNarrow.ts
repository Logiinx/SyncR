import { useEffect, useState } from 'react'

const NARROW = '(max-width: 699px)'
const TOUCH = '(pointer: coarse)'

export const isNarrowScreen = () => matchMedia(NARROW).matches
export const isTouchScreen = () => matchMedia(TOUCH).matches

// Only one side panel (notes list, Board) at a time: on a phone-sized screen, where they slide over
// the note, and on an unfolded phone, where they sit beside it but two would squeeze it
const ONE_PANEL = `${NARROW}, ${TOUCH}`
export const onePanelOnly = () => matchMedia(ONE_PANEL).matches

// Folding a phone (a touch screen that turns phone-sized) calls onFold
export function onPhoneFolded(onFold: () => void) {
  const list = matchMedia(NARROW)
  const change = () => {
    if (list.matches && isTouchScreen()) onFold()
  }
  list.addEventListener('change', change)
  return () => list.removeEventListener('change', change)
}

// True on a phone-sized screen (same breakpoint as the CSS), updated when the window is resized
export const useNarrow = () => useMedia(NARROW)
export const useTouchScreen = () => useMedia(TOUCH)
export const useOnePanel = () => useMedia(ONE_PANEL)

function useMedia(query: string) {
  const [matches, setMatches] = useState(() => matchMedia(query).matches)
  useEffect(() => {
    const list = matchMedia(query)
    const update = () => setMatches(list.matches)
    list.addEventListener('change', update)
    return () => list.removeEventListener('change', update)
  }, [query])
  return matches
}
