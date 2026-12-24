import { check } from '@tauri-apps/plugin-updater'
import { relaunch } from '@tauri-apps/plugin-process'
import { invoke } from '@tauri-apps/api/core'
import { finalSync } from './autoSync'
import { savePendingEdits } from './db'
import { t } from './i18n'
import { endTransfers } from './phoneFiles'
import { isAndroidApp, isPcApp } from './platform'

// A newer version found by either app. install: downloads it (onProgress gets the downloaded
// part, 0 to 1, or null if the size is unknown), then installs and restarts. It only returns on
// the phone, when Android asked first ("Update this app?") and the user said no.
export type FoundUpdate = {
  version: string
  body?: string
  install: (onProgress: (done: number | null) => void) => Promise<void>
}

// The apps update themselves; the phone's web version reloads instead (pwa.ts)
export const hasAppUpdater = () => isPcApp() || isAndroidApp()

// Asks GitHub Releases if a newer version exists. Throws if the check fails (e.g. offline).
// Returns null if there's nothing new.
export async function checkAppUpdate(): Promise<FoundUpdate | null> {
  if (isAndroidApp()) return checkAndroidUpdate()
  if (!isPcApp()) return null
  const update = await check()
  if (!update) return null
  return {
    version: update.version,
    body: update.body,
    install: async (onProgress) => {
      let total = 0
      let received = 0
      await update.downloadAndInstall((event) => {
        if (event.event === 'Started') total = event.data.contentLength ?? 0
        if (event.event === 'Progress') received += event.data.chunkLength
        onProgress(event.event === 'Finished' ? 1 : total ? Math.min(1, received / total) : null)
      })
      await relaunch()
    },
  }
}

// Same, but quietly: used at startup, where a failed check doesn't need a message.
export async function findUpdate(): Promise<FoundUpdate | null> {
  try {
    return await checkAppUpdate()
  } catch (error) {
    console.warn('Update check failed:', error)
    return null
  }
}

// Last sync first (max 5 s), and files with the phone stopped: the update closes the app.
export async function installUpdate(update: FoundUpdate, onProgress: (done: number | null) => void) {
  await Promise.all([finalSync(), endTransfers()])
  await update.install(onProgress)
}

// ---------- The Android app ----------

// GitHub's own page about the newest release (not a draft): it lets a web page read it. The test
// app reads a fake one from the PC's dev server (test-update/, never committed), which the
// phone reaches through the USB cable like the sign-ins (signIn.ts).
const RELEASE_URL = __TEST_BUILD__
  ? 'http://localhost:5173/test-update/latest.json' // i18n-ok
  : 'https://api.github.com/repos/Logiinx/SyncR/releases/latest' // i18n-ok

type Release = { tag_name: string; body?: string; assets?: { name: string; browser_download_url: string }[] }

// "1.10.0" is newer than "1.9.2"
export function isNewer(version: string, than: string) {
  const parts = (text: string) => text.replace(/^v/, '').split('.').map((part) => parseInt(part, 10) || 0)
  const [a, b] = [parts(version), parts(than)]
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    if ((a[i] ?? 0) !== (b[i] ?? 0)) return (a[i] ?? 0) > (b[i] ?? 0)
  }
  return false
}

async function checkAndroidUpdate(): Promise<FoundUpdate | null> {
  const response = await fetch(RELEASE_URL, { cache: 'no-store' })
  if (!response.ok) throw new Error(t('GitHub answered {status}', { status: response.status }))
  const release = (await response.json()) as Release
  const version = release.tag_name.replace(/^v/, '')
  // A release without the phone's file (only the PC's) brings nothing to the phone
  const apk = release.assets?.find((asset) => asset.name.endsWith('.apk'))
  if (!apk || !isNewer(version, __APP_VERSION__)) return null
  return { version, body: release.body, install: (onProgress) => installApk(apk.browser_download_url, onProgress) }
}

// May SyncR install apps ("Install unknown apps", once)? open: shows Android's switch for SyncR
// and answers when the user comes back. Always yes on the PC.
export async function mayInstall(open = false): Promise<boolean> {
  if (!isAndroidApp()) return true
  const answer = await invoke<{ allowed: boolean }>('update_permission', { open })
  return answer.allowed
}

// The download runs in Android (UpdaterPlugin.kt): its progress is read 4 times a second (a
// failed read is skipped: the bar waits for the next one; the download itself says if it failed).
// Then what was typed meanwhile is synced, and saved until the end: Android closes SyncR to
// install without telling it, a second or two later.
async function installApk(url: string, onProgress: (done: number | null) => void) {
  let finished = false
  const timer = window.setInterval(() => {
    invoke<{ received: number; total: number }>('update_progress').then(
      ({ received, total }) => !finished && onProgress(total ? Math.min(0.99, received / total) : null),
      () => {},
    )
  }, 250)
  try {
    await invoke('download_update', { url })
    finished = true
    onProgress(1)
    await finalSync()
    const saving = window.setInterval(() => void savePendingEdits().catch(console.error), 150)
    await invoke('install_update').finally(() => window.clearInterval(saving))
  } catch (error) {
    throw new Error(apkErrorText(String(error)))
  } finally {
    finished = true
    window.clearInterval(timer)
  }
}

// UpdaterPlugin.kt's error codes, as text
function apkErrorText(code: string) {
  const status = /download-failed (\d+)/.exec(code)
  if (status) return t('The download failed ({status})', { status: status[1] })
  if (code.includes('download-cut')) return t('The download was cut off')
  if (code.includes('not-an-update')) return t('The download isn’t a newer SyncR')
  if (code.includes('no-connection')) return t('Couldn’t reach GitHub')
  if (code.includes('no-installer')) return t('Android couldn’t open the installer')
  return code
}
