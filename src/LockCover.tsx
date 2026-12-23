import { useLayoutEffect, useRef } from 'react'
import { unlocked, useCovered } from './appLock'
import LockScreen from './LockScreen'

// The lock screen over the running app (appLock.ts). In a React root and a box of its own beside
// the app's (main.tsx), so a crash of the app can't take it away. The app stays as it is behind it,
// but hidden and out of reach (index.css .app-locked, inert).
export default function LockCover() {
  const covered = useCovered()
  const ref = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    if (!covered) return
    const page = document.documentElement
    const focused = document.activeElement
    const own = ref.current?.closest('.lock-cover')
    const behind = [...document.body.children].filter((el): el is HTMLElement => el instanceof HTMLElement && el !== own && !el.inert)
    page.classList.add('app-locked')
    for (const el of behind) el.inert = true
    return () => {
      page.classList.remove('app-locked')
      for (const el of behind) el.inert = false
      // Back where you were typing
      if (focused instanceof HTMLElement && focused.isConnected) focused.focus({ preventScroll: true })
    }
  }, [covered])
  if (!covered) return null
  return (
    <div ref={ref}>
      <LockScreen running onUnlocked={unlocked} />
    </div>
  )
}
