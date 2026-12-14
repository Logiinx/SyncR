import { isTauri } from '@tauri-apps/api/core'

// Where SyncR runs. isTauri() alone is true in both apps: the PC app (Windows) and the Android app.
// Neither: a web page (the phone's PWA, or the dev server).
export const isAndroidApp = () => isTauri() && typeof navigator !== 'undefined' && /Android/i.test(navigator.userAgent)

// The PC app: the tray, Mail, Video, widgets, the PC updater, the PIN lock
export const isPcApp = () => isTauri() && !isAndroidApp()

// The Video tab: the PC app only (and the browser while developing). Elsewhere its data isn't even synced.
export const hasVideo = () => isPcApp() || import.meta.env.DEV

// Both apps seal the local database (sealing.ts) and keep the sign-ins and keys encrypted by the
// system (secrets.ts): Windows on the PC, Android's Keystore on the phone. A web page can't.
export const sealsLocalData = () => isTauri()
