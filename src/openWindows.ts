import { useEffect, useSyncExternalStore } from 'react'

// How many windows (Window.tsx) and image viewers are open over the page. What opens by itself on the
// page waits for them (the update's box): under a window it would go unseen, and Back would close it first.
let count = 0
const listeners = new Set<() => void>()

function change(by: number) {
  count += by
  listeners.forEach((listener) => listener())
}

function subscribe(listener: () => void) {
  listeners.add(listener)
  return () => void listeners.delete(listener)
}

// While `open`, it counts as a window over the page
export function useCoversPage(open = true) {
  useEffect(() => {
    if (!open) return
    change(1)
    return () => change(-1)
  }, [open])
}

export const usePageCovered = () => useSyncExternalStore(subscribe, () => count > 0)
