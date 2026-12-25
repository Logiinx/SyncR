import { useSyncExternalStore } from 'react'
import { invoke } from '@tauri-apps/api/core'
import { listen } from '@tauri-apps/api/event'
import { loadBackground, onBackgroundChange } from './desktop'
import { t } from './i18n'
import { read, write } from './localState'
import { isPcApp } from './platform'
import { onPinLockChange, pinLockOn } from './secrets'

// Locking SyncR while it runs (PC, with the PIN lock on; mockup lock-running.html): "Lock now" in
// the tray menu, or Ctrl+Alt+L anywhere in Windows (app_lock.rs), or by itself: away for a while, or
// Windows locks, both off unless chosen in Settings. A cover asks for the PIN over the app
// (LockCover.tsx), which goes on behind it: sync, reminders, mail. So it stops someone at the PC;
// the key stays in memory (at start, the lock screen shows before anything is opened).

// The cover, or the lock screen at start. Kept in this device's storage for the pop-ups' windows, which
// then show no words (LockedCards.tsx); the main window sets it right at each start.
const LOCKED_KEY = 'syncr.locked'
let locked = read(LOCKED_KEY, false)
let covered = false
const listeners = new Set<() => void>()

export const isLocked = () => locked

export function onLockChange(listener: () => void) {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

window.addEventListener('storage', (event) => {
  if (event.key !== LOCKED_KEY) return
  locked = read(LOCKED_KEY, false)
  listeners.forEach((listener) => listener())
})

export const useLocked = () => useSyncExternalStore(onLockChange, isLocked)
export const useCovered = () => useSyncExternalStore(onLockChange, () => covered)
export const usePinLock = () => useSyncExternalStore(onPinLockChange, pinLockOn)

// badge: the words it says for a moment (the shortcut may be pressed over any app)
function change(now: boolean, badge: string | null = null) {
  locked = now
  write(LOCKED_KEY, locked)
  listeners.forEach((listener) => listener())
  invoke('app_locked', { locked, badge }).catch(console.error)
}

// byItself: nobody asked, so nothing to say
export function lockNow(byItself = false) {
  if (!isPcApp() || !pinLockOn() || (byItself && locked)) return
  if (!locked) covered = true
  change(true, byItself ? null : t('SyncR is locked'))
}

export function unlocked() {
  covered = false
  change(false)
}

// What the app behind the cover must not get: its shortcuts, a paste, a dropped file (the browser's
// Undo: hiddenUndo.ts)
const BLOCKED = ['keydown', 'keyup', 'keypress', 'copy', 'cut', 'paste', 'dragenter', 'dragover', 'drop'] // i18n-ok

function block(event: Event) {
  if (!covered) return
  event.stopImmediatePropagation() // typing in the PIN's box still works: that's the browser's own part
  if (!(event instanceof DragEvent)) return
  event.preventDefault() // else WebView2 opens a dropped file in place of SyncR
  if (event.dataTransfer) event.dataTransfer.dropEffect = 'none'
}

// Main window only (main.tsx), before the app shows: its key listeners come after this one.
// atStart: the lock screen shows first.
export function startAppLock(atStart: boolean) {
  if (!isPcApp()) return
  for (const name of BLOCKED) window.addEventListener(name, block, true)
  change(atStart)
  void listen<boolean>('lock-now', ({ payload }) => lockNow(payload))
  // The shortcut's keys are taken only while the PIN lock is on
  const follow = () => {
    const { lockAway, lockWithWindows } = loadBackground()
    invoke('lock_config', { on: pinLockOn(), away: lockAway, withWindows: lockWithWindows }).catch(console.error)
  }
  onPinLockChange(() => {
    // Locked just as the PIN lock was being turned off: no PIN would open the cover anymore
    if (covered && !pinLockOn()) unlocked()
    follow()
  })
  onBackgroundChange(follow)
  follow()
}
