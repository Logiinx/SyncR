import { useSyncExternalStore } from 'react'
import { invoke } from '@tauri-apps/api/core'
import { listen } from '@tauri-apps/api/event'
import { t } from './i18n'
import { isPcApp } from './platform'
import { onPinLockChange, pinLockOn } from './secrets'

// Locking SyncR while it runs (PC, with the PIN lock on; mockup lock-running.html): "Lock now" in
// the tray menu, or Ctrl+Alt+L anywhere in Windows (app_lock.rs). A cover asks for the PIN over
// the app (LockCover.tsx), which goes on behind it: sync, reminders, mail. So it stops someone at
// the PC; the key stays in memory (at start, the lock screen shows before anything is opened).

let locked = false // the cover, or the lock screen at start
let covered = false
const listeners = new Set<() => void>()

export const isLocked = () => locked

export function onLockChange(listener: () => void) {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

export const useCovered = () => useSyncExternalStore(onLockChange, () => covered)
export const usePinLock = () => useSyncExternalStore(onPinLockChange, pinLockOn)

// badge: the words it says for a moment (the shortcut may be pressed over any app)
function change(now: boolean, badge: string | null = null) {
  locked = now
  listeners.forEach((listener) => listener())
  invoke('app_locked', { locked, badge }).catch(console.error)
}

export function lockNow() {
  if (!isPcApp() || !pinLockOn()) return
  if (!locked) covered = true
  change(true, t('SyncR is locked'))
}

export function unlocked() {
  covered = false
  change(false)
}

// What the app behind the cover must not get: its shortcuts, a paste, a dropped file
const BLOCKED = ['keydown', 'keyup', 'keypress', 'copy', 'cut', 'paste', 'dragenter', 'dragover', 'drop'] // i18n-ok

function block(event: Event) {
  if (!covered) return
  event.stopImmediatePropagation() // typing in the PIN's box still works: that's the browser's own part
  if (!(event instanceof DragEvent)) return
  event.preventDefault() // else WebView2 opens a dropped file in place of SyncR
  if (event.dataTransfer) event.dataTransfer.dropEffect = 'none'
}

// The browser's own Undo (Ctrl+Z, a box's right-click menu) goes to the last thing typed on the
// page: from the PIN's box, that's the note behind
function blockUndo(event: Event) {
  if (!covered || (event.target instanceof Element && event.target.closest('.lock-cover'))) return
  event.preventDefault()
  event.stopImmediatePropagation()
}

// Main window only (main.tsx), before the app shows: its key listeners come after this one.
// atStart: the lock screen shows first.
export function startAppLock(atStart: boolean) {
  if (!isPcApp()) return
  for (const name of BLOCKED) window.addEventListener(name, block, true)
  window.addEventListener('beforeinput', blockUndo, true)
  change(atStart)
  void listen('lock-now', lockNow)
  // The shortcut's keys are taken only while the PIN lock is on
  const follow = () => void invoke('lock_shortcut', { on: pinLockOn() }).catch(console.error)
  onPinLockChange(follow)
  follow()
}
