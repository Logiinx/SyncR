import { useSyncExternalStore } from 'react'
import { invoke } from '@tauri-apps/api/core'
import { listen } from '@tauri-apps/api/event'
import { getSecret, PHONE_LINK_SECRET, setSecret } from './secrets'
import { isAndroidApp, isPcApp } from './platform'

// The PC <-> phone link (Android app, phase 2), the page's side; the network parts are in Rust
// (phone_service.rs, phone_link.rs). One phone with one PC: a new pairing replaces the old one.
// The pairing (its key and the other side's name; on the phone also the PC's address) is kept per
// device as a secret (secrets.ts: encrypted, behind the PIN lock), never synced. Settings → Phone
// (PC) / PC (phone) pairs and forgets (PhoneSettings.tsx). Not in the phone's web version: a page
// can't open such a link.

export type Pairing = {
  key: string // base64, 32 bytes
  name: string // the other side: the phone's model on the PC, the PC's Windows name on the phone
  address?: string // phone only: where the PC answered ("192.168.1.20:47613")
}

const listeners = new Set<() => void>()
let current = read()

function read(): Pairing | null {
  const stored = getSecret(PHONE_LINK_SECRET)
  if (!stored) return null
  try {
    return JSON.parse(stored) as Pairing
  } catch {
    return null
  }
}

function changed() {
  current = read()
  for (const listener of listeners) listener()
}

function subscribe(listener: () => void) {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

export const usePairing = () => useSyncExternalStore(subscribe, () => current)

// Both apps only (Settings shows the section only there)
export const linkAvailable = () => isPcApp() || isAndroidApp()

export async function savePairing(pairing: Pairing) {
  await setSecret(PHONE_LINK_SECRET, JSON.stringify(pairing))
  changed()
}

// Forget: the pairing goes; on the PC the port closes too
export async function forgetPairing() {
  if (isPcApp()) await invoke('phone_link_key', { key: null }).catch((error) => console.error('Phone link could not stop', error))
  await setSecret(PHONE_LINK_SECRET, null)
  changed()
}

// Once the app shows (after the PIN lock: the pairing is behind it; main.tsx). On the PC the key
// goes to Rust, which opens the port for the phone, and a pairing done in Settings is saved here
// even if Settings closes meanwhile.
export function startPhoneLink() {
  changed() // read again: it may have waited for the unlock
  if (!isPcApp()) return
  void listen<{ key: string; name: string }>('phone-paired', ({ payload }) => void savePairing({ key: payload.key, name: payload.name }))
  if (current) void invoke('phone_link_key', { key: current.key }).catch((error) => console.error('Phone link could not start', error))
}
