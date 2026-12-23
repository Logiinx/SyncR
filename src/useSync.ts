import { useEffect, useState, useSyncExternalStore } from 'react'
import { getStatus, subscribe } from './autoSync'
import { getKey } from './crypto'
import type { DialogRequest } from './Dialog'
import { connect, connectedName, isConnected } from './dropbox'
import { leaveSync } from './devices'
import { t } from './i18n'

// How sync is doing, for what shows it: the cloud button (SyncButton.tsx) and Settings → Sync.

// Why the last Dropbox sign-in failed (null: it didn't), until the next try
let signInError: string | null = null
const signInListeners = new Set<() => void>()

export function setSignInError(error: string | null) {
  signInError = error
  signInListeners.forEach((listener) => listener())
}

function onSignInError(listener: () => void) {
  signInListeners.add(listener)
  return () => void signInListeners.delete(listener)
}

// Leaves the app for Dropbox's sign-in page (Android app: a sheet over it)
export function connectDropbox() {
  setSignInError(null)
  connect().catch((e) => setSignInError(String(e)))
}

// Opens the passphrase window (the cloud button's)
export const askPassphrase = () => void window.dispatchEvent(new Event('ask-passphrase'))

let lastUnlocked: boolean | null = null // known since the app started: Settings opens on the right state

// account: its email ('' = not known), null when not connected. unlocked: the passphrase was
// entered on this device (null: not read yet).
export function useSync() {
  const [account, setAccount] = useState(readAccount)
  const [unlocked, setUnlocked] = useState(lastUnlocked)
  useEffect(() => {
    const refreshAccount = () => setAccount(readAccount())
    const refreshKey = () =>
      getKey().then((key) => {
        lastUnlocked = key !== undefined
        setUnlocked(lastUnlocked)
      })
    window.addEventListener('dropbox-change', refreshAccount)
    window.addEventListener('sync-key-change', refreshKey)
    refreshKey()
    return () => {
      window.removeEventListener('dropbox-change', refreshAccount)
      window.removeEventListener('sync-key-change', refreshKey)
    }
  }, [])
  const connected = account !== null
  return {
    ...useSyncExternalStore(subscribe, getStatus),
    signInError: useSyncExternalStore(onSignInError, () => signInError),
    account,
    connected,
    unlocked,
    locked: connected && unlocked === false,
  }
}

const readAccount = () => (isConnected() ? (connectedName() ?? '') : null)

// The question before disconnecting: the passphrase will be needed again (user, 2026-12-23)
export const disconnectQuestion = (): DialogRequest => ({
  title: t('Disconnect Dropbox?'),
  message: t('Your notes stay on this device but stop syncing. To connect again, you’ll need your passphrase.'),
  confirmLabel: t('Disconnect'),
  danger: true,
  onConfirm: () => void leaveSync(),
})
