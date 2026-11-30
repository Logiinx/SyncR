import { isTauri } from '@tauri-apps/api/core'

// Where SyncR runs. isTauri() alone is true in both apps: the PC app (Windows) and the Android app.
// Neither: a web page (the phone's PWA, or the dev server).
export const isAndroidApp = () => isTauri() && typeof navigator !== 'undefined' && /Android/i.test(navigator.userAgent)

// The PC app: the tray, Mail, Video, widgets, the PC updater, Windows encryption
export const isPcApp = () => isTauri() && !isAndroidApp()
