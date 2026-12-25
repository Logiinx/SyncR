import { useEffect, useRef, useState } from 'react'
import { percentText, t } from './i18n'
import { richText } from './richText'
import { Check, CircleArrowDown, TriangleAlert } from 'lucide-react'
import { finalSync } from './autoSync'
import { loadBackground } from './desktop'
import { checkEvery, noteFound, noteSignal } from './updateSignal'
import { checkWebUpdate, registerServiceWorker } from './pwa'
import { checkAppUpdate, findUpdate, hasAppUpdater, installUpdate, mayInstall, type FoundUpdate } from './updater'
import Spinner from './Spinner'
import { updateRelease, WhatsNewDialog } from './WhatsNew'
import { isNewer } from './releaseNotes'
import { isAndroidApp, isPcApp } from './platform'

// Asks the bar to check for a new version now (the update icon in the sidebar). Resolves once
// the check is done (the icon spins until then).
export function checkForUpdates(): Promise<void> {
  return new Promise((done) => window.dispatchEvent(new CustomEvent('check-for-updates', { detail: done })))
}

// The PC's quiet check while it keeps running: every minute, is the chosen time (Settings →
// Window; 6 hours while instant updates work, updateSignal.ts) up since the last
// look? Read each time, so a new choice counts at once, and a PC waking from sleep looks right away.
const TICK_MS = 60_000
const EARLY_MS = 5_000 // a timer can fire a little early: don't wait a whole extra minute for it
const MIN_GAP_MS = 60_000 // at most one look a minute, whatever the notes
// After a note: look now, then again in case GitHub's "latest" file wasn't updated yet
const AFTER_SIGNAL_MS = [0, 60_000, 180_000]
// The Android app: every 3 hours while open, and each time it comes back (at most once a minute)
const PHONE_EVERY_MS = 3 * 60 * 60_000
let lastLook = 0

function lookDue() {
  const every = isPcApp() ? checkEvery(loadBackground().updateCheck) * 60_000 : PHONE_EVERY_MS
  return every > 0 && Date.now() - lastLook >= every - EARLY_MS
}

const errorText = (error: unknown) => (error instanceof Error ? error.message : String(error))

// Shows a slim bar at the top when a new version of SyncR is available.
// PC and Android apps: downloads and installs it (with the download's progress). The phone's web version: reloads into the new one. Also shows the result of "Check for updates" for a few
// seconds, as a small gray line.
function UpdateBanner() {
  const [update, setUpdate] = useState<FoundUpdate | null>(null)
  const [applyWebUpdate, setApplyWebUpdate] = useState<(() => void) | null>(null)
  const [installing, setInstalling] = useState(false)
  const busy = useRef(false) // the same, for the checks running in the background
  useEffect(() => {
    busy.current = installing
  }, [installing])
  // The downloaded part (0 to 1); null = downloading, size unknown; undefined = not yet
  const [progress, setProgress] = useState<number | null | undefined>(undefined)
  const [installError, setInstallError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [notesOpen, setNotesOpen] = useState(false)
  // The phone, the first time: Android must let SyncR install apps (a switch in its settings)
  const [askPermission, setAskPermission] = useState(false)

  useEffect(() => {
    // At start, then as often as chosen: SyncR can stay in the tray for days (the phone looks each
    // time it comes back, pwa.ts). A newer one than the bar's takes its place, but not while installing.
    let lastFound = ''
    const look = (atStart = false) => {
      lastLook = Date.now()
      void findUpdate().then((found) => {
        if (!found) return
        lastFound = found.version
        if (!atStart && isPcApp()) noteFound(found.version)
        setUpdate((current) => (current && (busy.current || !isNewer(found.version, current.version)) ? current : found))
      })
    }
    look(true)
    const timer = hasAppUpdater() ? window.setInterval(() => lookDue() && look(), TICK_MS) : undefined
    const onBack = () => {
      if (isAndroidApp() && document.visibilityState === 'visible' && Date.now() - lastLook >= MIN_GAP_MS) look()
    }
    document.addEventListener('visibilitychange', onBack)
    // Instant updates: a note from the release (instantMail.ts)
    let signalTimers: number[] = []
    const onSignal = (event: Event) => {
      const announced = (event as CustomEvent<string>).detail
      noteSignal(announced)
      signalTimers.forEach((id) => window.clearTimeout(id))
      // The first try waits for the minute since the last look (a flood of notes can't do more)
      const first = Math.max(0, lastLook + MIN_GAP_MS - Date.now())
      signalTimers = AFTER_SIGNAL_MS.map((after) => window.setTimeout(() => (!lastFound || isNewer(announced, lastFound)) && look(), first + after))
    }
    window.addEventListener('update-signal', onSignal)
    // A function in state must be wrapped, or React would call it
    registerServiceWorker((apply) => setApplyWebUpdate(() => apply))
    return () => {
      window.clearInterval(timer)
      document.removeEventListener('visibilitychange', onBack)
      signalTimers.forEach((id) => window.clearTimeout(id))
      window.removeEventListener('update-signal', onSignal)
    }
  }, [])

  // "Check for updates"
  useEffect(() => {
    const onCheck = async (event: Event) => {
      const done = (event as CustomEvent<() => void>).detail
      setNotice(t('Checking for updates…'))
      try {
        if (hasAppUpdater()) {
          lastLook = Date.now() // the quiet check counts from here too
          const found = await checkAppUpdate()
          if (found) {
            setUpdate((current) => (current && busy.current ? current : found))
            setNotice(null)
            return
          }
        } else if (await checkWebUpdate()) {
          // The bar with "Reload" appears once it's downloaded
          setNotice(t('Downloading the new version…'))
          return
        }
        setNotice(t('SyncR is up to date (v{version}).', { version: __APP_VERSION__ }))
      } catch (error) {
        setNotice(t('Couldn’t check for updates: {error}', { error: errorText(error) }))
      } finally {
        done?.()
      }
    }
    window.addEventListener('check-for-updates', onCheck)
    return () => window.removeEventListener('check-for-updates', onCheck)
  }, [])

  // Notices disappear after a few seconds (not "Checking…", which the result replaces)
  useEffect(() => {
    if (!notice || notice === t('Checking for updates…')) return
    const timer = window.setTimeout(() => setNotice(null), 5000)
    return () => window.clearTimeout(timer)
  }, [notice])

  if (applyWebUpdate) {
    return (
      <div className="update-banner">
        {installing ? <Spinner /> : <CircleArrowDown size={16} className="update-icon" />}
        <span className="update-text">{installing ? t('Reloading…') : t('A new version of SyncR is ready.')}</span>
        {!installing && (
          <button
            className="update-button"
            onClick={async () => {
              setInstalling(true)
              await finalSync() // max 5 s, then reload anyway
              applyWebUpdate()
            }}
          >
            {t('Reload')}
          </button>
        )}
      </div>
    )
  }

  if (update) {
    const onInstall = async () => {
      setInstallError(null)
      try {
        if (!(await mayInstall())) {
          setAskPermission(true)
          return
        }
        setAskPermission(false)
        setInstalling(true)
        setProgress(undefined)
        await installUpdate(update, setProgress)
        // Only on the phone: Android asked first and the user said no. The bar stays.
        setInstalling(false)
      } catch (error) {
        console.error('Update failed:', error)
        setInstallError(errorText(error))
        setInstalling(false)
      }
    }

    // Android's switch, then on with the update once the user comes back with it on
    const onAllow = async () => {
      try {
        if (await mayInstall(true)) await onInstall()
      } catch (error) {
        setInstallError(errorText(error))
      }
    }

    // While installing: first the last sync, then the download, then the installer
    const version = `SyncR ${update.version}`
    const status =
      progress === undefined
        ? t('Syncing before the update…')
        : progress === 1
          ? isAndroidApp()
            ? t('Installing… SyncR closes, then reopens.') // Android closes it at once, no window of its own
            : t('Installing {version}…', { version })
          : t('Downloading {version}…', { version })

    return (
      <div className={installError ? 'update-banner failed' : 'update-banner'}>
        {installing ? (
          <Spinner />
        ) : installError ? (
          <TriangleAlert size={16} className="update-icon" />
        ) : (
          <CircleArrowDown size={16} className="update-icon" />
        )}
        <span className="update-text">
          {installing ? (
            <>
              {status}
              {typeof progress === 'number' && progress < 1 && (
                <span className="update-dim"> {percentText(Math.round(progress * 100))}</span>
              )}
            </>
          ) : installError ? (
            t('Update failed: {error}', { error: installError })
          ) : askPermission ? (
            t('Allow SyncR to install updates, then come back.')
          ) : (
            <>
              {richText(t('**{version}** is ready.', { version }))}
              {update.body?.trim() && (
                <>
                  <span className="update-dim"> · </span>
                  <button className="text-link" onClick={() => setNotesOpen(true)}>
                    {t('What’s new')}
                  </button>
                </>
              )}
            </>
          )}
        </span>
        {!installing && (
          <button className="update-button" onClick={askPermission && !installError ? onAllow : onInstall}>
            {installError ? t('Try again') : askPermission ? t('Open settings') : t('Update now')}
          </button>
        )}
        {installing && typeof progress === 'number' && (
          <div className="update-progress" style={{ width: `${progress * 100}%` }} />
        )}
        {notesOpen && (
          <WhatsNewDialog
            releases={[updateRelease(update.version, update.body ?? '')]}
            version={update.version}
            onUpdate={() => {
              setNotesOpen(false)
              onInstall()
            }}
            onClose={() => setNotesOpen(false)}
          />
        )}
      </div>
    )
  }

  if (notice) {
    return (
      <div className="update-notice">
        {notice === t('Checking for updates…') || notice === t('Downloading the new version…') ? (
          <Spinner size={13} />
        ) : notice.startsWith(t('Couldn’t check for updates: {error}', { error: '' })) ? (
          <TriangleAlert size={13} className="update-notice-error" />
        ) : (
          <Check size={13} className="update-notice-ok" />
        )}
        {notice}
      </div>
    )
  }
  return null
}

export default UpdateBanner
