import { useEffect, useState } from 'react'
import { t } from './i18n'
import { getCurrentWindow } from '@tauri-apps/api/window'
import { listen } from '@tauri-apps/api/event'
import { finalSync } from './autoSync'
import { loadBackground, startedHidden } from './desktop'
import { endTransfers } from './phoneFiles'
import { isPcApp } from './platform'
import { takeQuietStart } from './trayRestart'

// The last sync (max 5 s), and files with the phone stopped cleanly (max 3 s)
const beforeClosing = async () => void (await Promise.all([finalSync(), endTransfers()]))

let shownAtStart = false // once: a crash while SyncR is in the tray (CrashScreen) must not bring the window up

// Minimize / maximize / close, drawn by us because the Windows title bar is hidden.
// Icons: 10×10, same line weight, drawn fully inside the box so nothing gets clipped.
// Only in the desktop app; the browser/phone version shows nothing.
// buttonsOnly: over the app (LockCover.tsx), whose own ones already show the window and handle closing.
function WindowControls({ buttonsOnly }: { buttonsOnly?: boolean }) {
  const [maximized, setMaximized] = useState(false)

  useEffect(() => {
    if (!isPcApp()) return
    const win = getCurrentWindow()
    const refresh = () => win.isMaximized().then(setMaximized)
    refresh()
    const stopResize = win.onResized(refresh)
    if (buttonsOnly) return () => void stopResize.then((unlisten) => unlisten())
    // The window starts hidden and was already moved to its saved place (lib.rs):
    // show it now that the app has drawn its first screen, so it appears in one go.
    // Started by Windows at sign-in ("Start with Windows") with "Start hidden"
    // on: stay hidden, only the tray icon shows.
    if (!shownAtStart && !takeQuietStart()) startedHidden().then((byWindows) => {
      if (!(byWindows && loadBackground().startHidden)) win.show().then(() => win.setFocus())
    })
    shownAtStart = true
    // Every way of closing (✕, Alt+F4, taskbar):
    // - "Close to the tray" on: hide instead; SyncR keeps running (sync, reminders).
    //   Quit is in the tray icon's menu.
    // - otherwise: last sync first (max 5 s). Tauri keeps the window open until this
    //   finishes, then closes it, and the app ends (lib.rs).
    const stopClose = win.onCloseRequested((event) => {
      if (loadBackground().closeToTray) {
        event.preventDefault()
        window.dispatchEvent(new Event('closed-to-tray')) // a trailer playing stops (TrailerPlayer.tsx)
        return win.hide()
      }
      return beforeClosing()
    })
    // The tray menu's Quit (lib.rs): gone from the screen at once, the same last sync, then closed
    const stopQuit = listen('tray-quit', async () => {
      await win.hide()
      await beforeClosing()
      await win.destroy()
    })
    return () => {
      stopResize.then((unlisten) => unlisten())
      stopClose.then((unlisten) => unlisten())
      stopQuit.then((unlisten) => unlisten())
    }
  }, [buttonsOnly])

  if (!isPcApp()) return null
  const win = getCurrentWindow()

  return (
    <div className="window-controls">
      <button onClick={() => win.minimize()} title={t('Minimize')}>
        <svg viewBox="0 0 10 10">
          <path d="M0 5h10" />
        </svg>
      </button>
      <button onClick={() => win.toggleMaximize()} title={maximized ? t('Restore') : t('Maximize')}>
        {maximized ? (
          <svg viewBox="0 0 10 10">
            <rect x="0.625" y="2.625" width="6.75" height="6.75" rx="1" />
            <path d="M2.625 2.625V1.625a1 1 0 0 1 1-1h4.75a1 1 0 0 1 1 1v4.75a1 1 0 0 1-1 1H7.375" />
          </svg>
        ) : (
          <svg viewBox="0 0 10 10">
            <rect x="0.625" y="0.625" width="8.75" height="8.75" rx="1" />
          </svg>
        )}
      </button>
      <button className="close" onClick={() => win.close()} title={t('Close')}>
        <svg viewBox="0 0 10 10">
          <path d="M0.75 0.75l8.5 8.5M9.25 0.75l-8.5 8.5" />
        </svg>
      </button>
    </div>
  )
}

export default WindowControls
