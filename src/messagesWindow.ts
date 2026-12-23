import { invoke } from '@tauri-apps/api/core'
import { isLocked } from './appLock'
import { t } from './i18n'
import { currentZoom } from './appearance'

// Google Messages for Web in a SyncR window of its own (PC only; messages_window.rs; phase 4 step 5,
// mockup phone-messages.html 4B): the ↗ buttons of the 📱 list's Google Messages chats. Its bar is
// the video window's bar page in its plain mode (public/video-bar.html), with the main window's colors.

// Google Messages' app id on Android
export const GOOGLE_MESSAGES = 'com.google.android.apps.messaging' // i18n-ok

const BAR_HEIGHT = 36 // as the video window's bar (videoPlayer.ts)

export async function openGoogleMessages() {
  if (isLocked()) return // hidden while SyncR is locked (messages_window.rs)
  const css = getComputedStyle(document.documentElement)
  const colors = Object.fromEntries(['--bg', '--border', '--hover', '--text', '--text-dim'].map((name) => [name, css.getPropertyValue(name).trim()]))
  const zoom = currentZoom()
  const bar = {
    plain: true,
    title: 'Google Messages', // i18n-ok: the app's name, the same in French
    zoom,
    colors,
    labels: { minimize: t('Minimize'), maximize: t('Maximize'), restore: t('Restore'), close: t('Close') },
  }
  try {
    await invoke('open_messages_window', {
      bar: encodeURIComponent(JSON.stringify(bar)),
      barHeight: BAR_HEIGHT * zoom,
      bg: colors['--bg'],
      zoom,
    })
  } catch (e) {
    console.warn('Google Messages window:', e)
  }
}
