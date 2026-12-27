import { Fragment, useEffect, useState } from 'react'
import { Globe, Monitor, Smartphone } from 'lucide-react'
import { syncByUser, type SyncStatus } from './autoSync'
import { hasPassphrase } from './crypto'
import { ageText, lineTime } from './dates'
import { deviceLabel, deviceName } from './device'
import { otherDevices, type Device } from './devices'
import Dialog from './Dialog'
import { t } from './i18n'
import { ErrorLine } from './ErrorBox'
import { SettingRow } from './SettingsCard'
import { Cloud, Padlock, Ring } from './syncCloud'
import { askPassphrase, connectDropbox, disconnectQuestion, useSync } from './useSync'

// Settings → Sync (user, 2026-12-23, mockup sync-page.html B): a small picture, this device –
// Dropbox – the other devices, each with its last sync. The cloud's color and word say how sync is
// doing, the first line is this device's link to Dropbox. Under it one row saying what happens next,
// with one button for the useful thing (blue when sync waits for you), then the account.

type Line = '' | 'blue' | 'red' | 'cut' | 'waiting' | 'gone' // '': plain; cut, waiting: dashes

// What the picture shows for each state
const looks = (): Record<SyncStatus | 'locked' | 'none', { word: string; color: string; line: Line }> => ({
  synced: { word: t('Synced'), color: 'tone-ok', line: '' },
  syncing: { word: t('Syncing…|short'), color: 'busy', line: 'blue' },
  off: { word: t('Syncing…|short'), color: 'busy', line: 'blue' }, // about to start (autoSync.ts)
  pending: { word: t('Waiting|sync'), color: 'busy', line: 'waiting' },
  offline: { word: t('Offline'), color: 'tone-off', line: 'cut' },
  error: { word: t('Error|sync'), color: 'tone-bad', line: 'red' },
  locked: { word: t('Locked|sync'), color: 'tone-warn', line: 'cut' },
  none: { word: t('Not connected'), color: 'none', line: 'cut' },
})

export default function SyncSection() {
  const { account, connected, unlocked, locked, status, errorMessage, lastSuccessAt, signInError } = useSync()
  const others = useOtherDevices(connected && unlocked, lastSuccessAt)
  const [asking, setAsking] = useState(false)
  const newPassphrase = useNoPassphraseYet(locked)
  // "2 min ago" keeps counting
  const [, setTick] = useState(0)
  useEffect(() => {
    const timer = window.setInterval(() => setTick((n) => n + 1), 30_000)
    return () => window.clearInterval(timer)
  }, [])

  if (connected && unlocked === null) return null // the key is being read: a moment
  const state = !connected ? 'none' : locked ? 'locked' : status
  const { word, color, line } = looks()[state]
  const working = connected && !locked
  const busy = state === 'syncing' || state === 'off'
  const stuck = state === 'offline' || state === 'error' || state === 'locked'
  const ownTime = !connected
    ? t('Not synced')
    : !lastSuccessAt
      ? t('Not synced yet')
      : stuck
        ? lineTime(lastSuccessAt)
        : (ageText(lastSuccessAt) ?? lineTime(lastSuccessAt))
  const several = working && others !== null && others.length > 1

  return (
    <>
      <div className={`sync-picture${several ? ' several' : ''}`}>
        <Place icon={<DeviceIcon device={deviceName()} size={30} />} name={thisDevice()} detail={ownTime} />
        <i className={line} />
        <Place
          icon={
            <svg viewBox="0 0 24 24" width={34} height={34} aria-hidden="true">
              <Cloud />
              {state === 'locked' && <Padlock />}
              {busy && <Ring />}
            </svg>
          }
          name={word}
          detail="Dropbox"
          className={color}
        />
        <i className={!working ? 'gone' : others?.length ? '' : 'cut'} />
        {several ? (
          <div className="sync-devices">
            {others.map((other) => (
              <Fragment key={other.id}>
                <DeviceIcon device={other.device} size={22} />
                <span>
                  {deviceLabel(other.device)}
                  <small>{lineTime(other.syncedAt)}</small>
                </span>
              </Fragment>
            ))}
          </div>
        ) : working && others?.length ? (
          <Place
            icon={<DeviceIcon device={others[0].device} size={30} />}
            name={deviceLabel(others[0].device)}
            detail={lineTime(others[0].syncedAt)}
          />
        ) : (
          <Place
            icon={<DeviceIcon device={deviceName() === 'phone' ? 'PC' : 'phone'} size={30} />}
            name={t('Other devices')}
            detail={!working ? '' : others ? t('None yet|devices') : stuck ? '' : t('Checking…')}
            className="none"
          />
        )}
      </div>
      {!connected ? (
        <SettingRow
          label={t('Connect Dropbox')}
          desc={
            <>
              {signInError && <ErrorLine>{t('Dropbox sign-in failed: {error}', { error: signInError })}</ErrorLine>}
              {t('Your notes on all your devices, encrypted.')}
            </>
          }
        >
          <button className="setting-button primary" onClick={connectDropbox}>
            {t('Connect…')}
          </button>
        </SettingRow>
      ) : locked ? (
        <SettingRow
          label={newPassphrase ? t('Create a passphrase') : t('Passphrase needed')}
          desc={newPassphrase ? t('Your notes are encrypted with it before they go to Dropbox.') : t('The one you created on your other device.')}
        >
          <button className="setting-button primary" onClick={askPassphrase}>
            {newPassphrase ? t('Create…') : t('Enter it…')}
          </button>
        </SettingRow>
      ) : (
        <SettingRow
          label={t('Sync')}
          desc={
            state === 'error' ? (
              <>
                <ErrorLine>{errorMessage}</ErrorLine>
                {t('Tries again every minute.')}
              </>
            ) : state === 'offline' ? (
              t('Changes will sync when you’re back online.')
            ) : state === 'pending' ? (
              waitingText()
            ) : (
              t('Runs by itself after each change.')
            )
          }
        >
          {/* Not `disabled`: that would drop the focus on each click, and Escape would do nothing */}
          <button className="setting-button" aria-disabled={busy} onClick={() => !busy && void syncByUser()}>
            {t('Sync now|settings')}
          </button>
        </SettingRow>
      )}
      {connected && (
        <SettingRow label={t('Dropbox account')} desc={account || t('Connected')}>
          <button className="setting-button" onClick={() => setAsking(true)}>
            {t('Disconnect…')}
          </button>
        </SettingRow>
      )}
      {asking && <Dialog request={disconnectQuestion()} onClose={() => setAsking(false)} />}
    </>
  )
}

function Place({ icon, name, detail, className }: { icon: React.ReactNode; name: string; detail: string; className?: string }) {
  return (
    <div className={`sync-place${className ? ` ${className}` : ''}`}>
      {icon}
      {name}
      <small>{detail}</small>
    </div>
  )
}

function DeviceIcon({ device, size }: { device: string; size: number }) {
  const Icon = device === 'PC' ? Monitor : device === 'phone' ? Smartphone : Globe
  return <Icon size={size} />
}

function thisDevice() {
  const kind = deviceName()
  return kind === 'PC' ? t('This PC') : kind === 'phone' ? t('This phone') : t('This browser')
}

function waitingText() {
  const kind = deviceName()
  if (kind === 'PC') return t('Changes on this PC are waiting to be sent.')
  return kind === 'phone' ? t('Changes on this phone are waiting to be sent.') : t('Changes in this browser are waiting to be sent.')
}

// The other devices, read again after each sync (another device noting its time starts one). Null
// until the first answer; without internet, the last ones known. Kept while the app runs, so the
// page opens on them.
let known: Device[] | null = null

function useOtherDevices(ready: boolean | null, lastSuccessAt: number | null) {
  const [devices, setDevices] = useState(known)
  useEffect(() => {
    if (ready === false) {
      known = null // maybe another account next
      setDevices(null)
    }
    if (!ready) return
    let current = true
    otherDevices().then(
      (found) => {
        if (!current) return
        known = found
        setDevices(found)
      },
      () => {}, // offline: the picture says so
    )
    return () => {
      current = false
    }
  }, [ready, lastSuccessAt])
  return devices
}

// The first device: no passphrase in Dropbox yet, so there's one to create
function useNoPassphraseYet(locked: boolean) {
  const [none, setNone] = useState(false)
  useEffect(() => {
    if (!locked) return
    let current = true
    hasPassphrase().then((exists) => current && setNone(!exists), () => {})
    return () => {
      current = false
    }
  }, [locked])
  return none
}
