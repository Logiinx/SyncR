import { useEffect, useState } from 'react'
import { invoke } from '@tauri-apps/api/core'
import { t } from './i18n'
import { SettingRow } from './SettingsCard'

// Settings → App on the phone (Android app): the fingerprint lock. Kept and drawn by Android
// (AppLock.kt), which asks for the fingerprint once before turning it on or off.

interface LockState {
  on: boolean
  supported: boolean // Android 11 or newer
  screenLock: boolean // the phone has a PIN, pattern or password (a fingerprint needs one)
}

export function PhoneLockSettings() {
  const [lock, setLock] = useState<LockState | null>(null)

  // Read again when coming back: a screen lock may have been set up in Android's settings meanwhile
  useEffect(() => {
    const read = () => {
      if (document.visibilityState === 'visible') invoke<LockState>('phone_lock_state').then(setLock, console.error)
    }
    read()
    document.addEventListener('visibilitychange', read)
    return () => document.removeEventListener('visibilitychange', read)
  }, [])

  // Cancelled: the answer says it's unchanged, so the switch stays as it was
  const turn = (on: boolean) => invoke<LockState>('phone_lock_set', { on }).then(setLock, console.error)

  return (
    <>
      <h4 className="settings-card-sub">{t('Privacy')}</h4>
      <SettingRow
        label={t('Lock with your fingerprint')}
        desc={t('Asks for it when you open SyncR.')}
        about={
          <>
            {lock && !lock.supported && `${t('Needs Android 11 or newer.')} `}
            {lock?.supported && !lock.screenLock && `${t('Set up a screen lock on the phone first.')} `}
            {t('At start, and when you come back after more than a minute. The phone’s PIN works too. Sync, Share, the tiles and the link with the PC go on while it’s locked.')}
          </>
        }
      >
        <input
          type="checkbox"
          checked={lock?.on ?? false}
          disabled={!lock || (!lock.on && !(lock.supported && lock.screenLock))}
          onChange={(e) => void turn(e.target.checked)}
        />
      </SettingRow>
    </>
  )
}
