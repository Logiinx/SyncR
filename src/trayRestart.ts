import { getCurrentWindow } from '@tauri-apps/api/window'
import { isPcApp } from './platform'

// SyncR crashed while hidden in the tray (CrashMessage.tsx): nobody sees the message and reminders
// have stopped, so it restarts by itself, and stays hidden (user, 2026-12-23). Not when it did so
// in the last hour: a crash that comes back would restart it without end.

const LAST_KEY = 'syncr.trayRestartedAt' // sessionStorage: gone once SyncR is closed
const QUIET_KEY = 'syncr.staysHidden'
const AGAIN_AFTER_MS = 60 * 60_000
// A crash at start comes before the window is shown (WindowControls): not taken for the tray
const LOOK_AFTER_MS = 1000

export function restartIfInTray(restart: () => void) {
  if (!isPcApp()) return
  const timer = window.setTimeout(async () => {
    try {
      if (await getCurrentWindow().isVisible()) return
      if (Date.now() - Number(sessionStorage.getItem(LAST_KEY) ?? 0) < AGAIN_AFTER_MS) return
      sessionStorage.setItem(LAST_KEY, String(Date.now()))
      sessionStorage.setItem(QUIET_KEY, '1')
      restart()
    } catch (error) {
      console.error(error) // not known, or can't be remembered: the message stays
    }
  }, LOOK_AFTER_MS)
  return () => window.clearTimeout(timer)
}

// Whether this start follows such a restart: the window isn't brought up. Asked once.
export function takeQuietStart() {
  try {
    const quiet = sessionStorage.getItem(QUIET_KEY) !== null
    sessionStorage.removeItem(QUIET_KEY)
    return quiet
  } catch {
    return false
  }
}
