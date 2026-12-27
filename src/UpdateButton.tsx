import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { TriangleAlert } from 'lucide-react'
import { percentText, t } from './i18n'
import { finalSync } from './autoSync'
import { loadBackground } from './desktop'
import { checkEvery, noteFound, noteSignal } from './updateSignal'
import { checkWebUpdate, registerServiceWorker } from './pwa'
import { checkAppUpdate, findUpdate, hasAppUpdater, installUpdate, mayInstall, type FoundUpdate } from './updater'
import UpdateChip, { AppLogo, DONE_MS, UpdateBox } from './UpdateChip'
import { updateRelease, UpdateNews, WhatsNewDialog } from './WhatsNew'
import { isNewer } from './releaseNotes'
import { isAndroidApp, isPcApp } from './platform'

// Asks the button to check for a new version now (the update icon in the sidebar). Resolves once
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

// What "Check for updates" found, while there's no update to show
type Notice = { kind: 'checking' } | { kind: 'downloading' } | { kind: 'latest' } | { kind: 'failed'; error: string }

const SEEN_KEY = 'syncr.updateSeen' // the version whose box was closed: it doesn't open by itself again

// Shows an "Update" button in the title bar (UpdateChip.tsx) when a new version of SyncR is
// available: its box opens by itself, then waits as an icon.
// PC and Android apps: downloads and installs it (with the download's progress). The phone's web version: reloads into the new one. Also shows the result of "Check for updates" for a few
// seconds, in the same place.
function UpdateButton() {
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
  const [notice, setNotice] = useState<Notice | null>(null)
  const [reading, setReading] = useState(false) // the failed check's box is open
  const [notesOpen, setNotesOpen] = useState(false)
  // The phone, the first time: Android must let SyncR install apps (a switch in its settings)
  const [askPermission, setAskPermission] = useState(false)
  const [asked, setAsked] = useState(0) // goes up to open the box again (Arrival)

  useEffect(() => {
    // At start, then as often as chosen: SyncR can stay in the tray for days (the phone looks each
    // time it comes back, pwa.ts). A newer one than the button's takes its place, but not while installing.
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
      setNotice({ kind: 'checking' })
      try {
        if (hasAppUpdater()) {
          lastLook = Date.now() // the quiet check counts from here too
          const found = await checkAppUpdate()
          if (found) {
            setUpdate((current) => (current && busy.current ? current : found))
            setNotice(null)
            setAsked((n) => n + 1)
            return
          }
        } else if (await checkWebUpdate()) {
          // The button to reload appears once it's downloaded
          setNotice({ kind: 'downloading' })
          return
        }
        setNotice({ kind: 'latest' })
      } catch (error) {
        setNotice({ kind: 'failed', error: errorText(error) })
      } finally {
        done?.()
      }
    }
    window.addEventListener('check-for-updates', onCheck)
    return () => window.removeEventListener('check-for-updates', onCheck)
  }, [])

  // Results disappear after a few seconds (not "Checking…", which the result replaces, nor an error being read)
  useEffect(() => {
    if (!notice || notice.kind === 'checking' || reading) return
    const timer = window.setTimeout(() => setNotice(null), DONE_MS)
    return () => window.clearTimeout(timer)
  }, [notice, reading])

  if (applyWebUpdate) {
    if (installing) return <UpdateChip look="working" label={t('Reloading…')} />
    const onReload = async () => {
      setInstalling(true)
      await finalSync() // max 5 s, then reload anyway
      applyWebUpdate()
    }
    return (
      <UpdateChip
        look="ready"
        label={t('Update')}
        arrival={{ version: 'web' }}
        box={(close) => (
          <UpdateBox
            icon={<AppLogo />}
            title={'SyncR'}
            text={t('A new version is ready')}
            button={t('Reload')}
            note={t('SyncR reloads to use it')}
            onClick={() => void onReload()}
            onClose={close}
          />
        )}
      />
    )
  }

  if (update) {
    const onInstall = async () => {
      setInstallError(null)
      try {
        if (!(await mayInstall())) {
          setAskPermission(true)
          setAsked((n) => n + 1) // pressed in "What's new": its box says what to do
          return
        }
        setAskPermission(false)
        setInstalling(true)
        setProgress(undefined)
        await installUpdate(update, setProgress)
        // Only on the phone: Android asked first and the user said no. The button comes back.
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

    // First the last sync, then the download, then the installer
    const share = typeof progress === 'number' && progress < 1 ? progress : undefined
    const percent = share === undefined ? '' : percentText(Math.round(share * 100))
    const status = progress === undefined ? t('Syncing before the update…') : progress === 1 ? t('Installing…') : `${t('Downloading…')} ${percent}`.trim()
    const release = updateRelease(update.version, update.body ?? '')

    return (
      <>
        <UpdateChip
          look={installing ? 'working' : installError ? 'failed' : 'ready'}
          label={installing ? percent || t('Updating…') : installError ? t('Update failed') : t('Update')}
          title={installing ? status : undefined}
          share={installing ? share : undefined}
          arrival={{ key: SEEN_KEY, version: update.version, asked }}
          box={(close) => (
            <UpdateBox
              icon={<AppLogo />}
              title={`SyncR ${update.version}`}
              text={installing ? status : installError ? t('The update failed') : t('You have {version}', { version: __APP_VERSION__ })}
              failed={!installing && !!installError}
              share={installing ? share : undefined}
              button={installing ? undefined : installError ? t('Try again') : askPermission ? t('Open settings') : t('Update now')}
              note={installError ? undefined : askPermission ? t('Allow SyncR to install updates, then come back.') : t('SyncR closes, updates, then reopens')}
              onClick={() => void (askPermission && !installError ? onAllow() : onInstall())}
              onClose={close}
            >
              {installing ? null : installError ? <p>{installError}</p> : release.body.length > 0 && (
                <UpdateNews
                  release={release}
                  onAll={() => {
                    close()
                    setNotesOpen(true)
                  }}
                />
              )}
            </UpdateBox>
          )}
        />
        {/* On the page itself: in the title bar, its text couldn't be selected */}
        {notesOpen && createPortal(
          <WhatsNewDialog
            releases={[release]}
            version={update.version}
            onUpdate={() => {
              setNotesOpen(false)
              void onInstall()
            }}
            onClose={() => setNotesOpen(false)}
          />,
          document.body,
        )}
      </>
    )
  }

  if (!notice) return null
  if (notice.kind === 'checking') return <UpdateChip look="working" label={t('Checking…')} title={t('Checking for updates…')} />
  if (notice.kind === 'downloading') return <UpdateChip look="working" label={t('Downloading…')} title={t('Downloading the new version…')} />
  if (notice.kind === 'latest') return <UpdateChip look="done" label={t('Up to date')} title={t('SyncR is up to date (v{version}).', { version: __APP_VERSION__ })} />
  return (
    <UpdateChip
      look="failed"
      label={t('Check failed')}
      onOpen={setReading}
      box={(close) => (
        <UpdateBox
          icon={<TriangleAlert className="update-card-alert" size={24} />}
          title={t('Couldn’t check for updates')}
          text={notice.error}
          button={t('Try again')}
          onClick={() => void checkForUpdates()}
          onClose={close}
        />
      )}
    />
  )
}

export default UpdateButton
