import { useSyncExternalStore } from 'react'
import { invoke } from '@tauri-apps/api/core'
import { listen } from '@tauri-apps/api/event'
import { getSecret, PHONE_LINK_SECRET, setSecret } from './secrets'
import { isAndroidApp, isPcApp } from './platform'
import { read as readLocal, write as writeLocal } from './localState'
import { t } from './i18n'

// The PC <-> phone link (Android app, phase 2), the page's side; the network parts are in Rust
// (phone_service.rs, phone_link.rs). One phone with one PC: a new pairing replaces the old one.
// The pairing (its key and the other side's name; on the phone also the PC's address) is kept per
// device, never synced: on the PC as a secret (secrets.ts: encrypted, behind the PIN lock), on the
// phone by Android (PairingStore.kt, encrypted by the Keystore), where the background parts can
// read it without the page. Settings → Phone (PC) / PC (phone) pairs and forgets
// (PhoneSettings.tsx). Not in the phone's web version: a page can't open such a link.
// Once paired, the phone connects to the PC (on coming back to the app, then every 30 s while
// not connected; never in the background) and the link runs in Rust (link_session.rs), which
// tells the page when it's up or lost. Status, Ping and Forget show in Settings only.

export type Pairing = {
  key: string // base64, 32 bytes
  name: string // the other side: the phone's model on the PC, the PC's Windows name on the phone
  address?: string // phone only: where the PC answered ("192.168.1.20:47613")
}

const listeners = new Set<() => void>()
let current: Pairing | null = null // read at start (startPhoneLink)

function fromText(text: string | null): Pairing | null {
  if (!text) return null
  try {
    return JSON.parse(text) as Pairing
  } catch {
    return null
  }
}

// The stored pairing. On the phone it was a secret before (until v2.0, unreleased): moved to
// Android once, then the secret goes.
async function load() {
  const secret = getSecret(PHONE_LINK_SECRET)
  if (!isAndroidApp()) return fromText(secret)
  const stored = await invoke<string | null>('phone_pairing').catch((error) => {
    console.error('Phone link: pairing could not be read', error)
    return null
  })
  if (secret === null) return fromText(stored)
  if (stored === null && !(await store(fromText(secret)))) return fromText(secret) // tried again next start
  await setSecret(PHONE_LINK_SECRET, null)
  return fromText(stored ?? secret)
}

// Saves it (null removes it); false if it didn't get to the disk
async function store(pairing: Pairing | null) {
  const text = pairing && JSON.stringify(pairing)
  if (!isAndroidApp()) return setSecret(PHONE_LINK_SECRET, text)
  return invoke('phone_save_pairing', { pairing: text }).then(
    () => true,
    (error) => {
      console.error('Phone link: pairing could not be saved', error)
      return false
    },
  )
}

function changed(pairing: Pairing | null) {
  current = pairing
  for (const listener of listeners) listener()
}

function subscribe(listener: () => void) {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

export const usePairing = () => useSyncExternalStore(subscribe, () => current)

// Both apps only (Settings shows the section only there)
export const linkAvailable = () => isPcApp() || isAndroidApp()

// --- The link's state -----------------------------------------------------------------------

export type LinkState = {
  connected: boolean
  lastSeen: number | null // last time connected, kept after a restart (per device)
  forgottenBy: string | null // the other side forgot the pairing (its name), until a new one
}

const LAST_SEEN = 'syncr.link-last-seen'
let link: LinkState = { connected: false, lastSeen: readLocal<number | null>(LAST_SEEN, null), forgottenBy: null }
let seenTimer: number | undefined

function setLink(change: Partial<LinkState>) {
  link = { ...link, ...change }
  for (const listener of listeners) listener()
}

export const useLink = () => useSyncExternalStore(subscribe, () => link)

function seen() {
  writeLocal(LAST_SEEN, Date.now())
  setLink({ lastSeen: Date.now() })
}

// Up or lost (Rust's events, or the answer to pc_connect): the last-seen time follows, also
// once a minute while connected (the app may close without a "lost")
function setConnected(connected: boolean) {
  if (connected === link.connected) return
  seen()
  setLink({ connected })
  window.clearInterval(seenTimer)
  if (connected) seenTimer = window.setInterval(seen, 60_000)
  else if (isAndroidApp()) tryLater()
}

export async function savePairing(pairing: Pairing) {
  await store(pairing)
  changed(pairing)
  setLink({ forgottenBy: null })
  void connect()
}

// Forget (Settings): the other side is told if connected and forgets too; then the pairing goes,
// on the PC the port closes too
export async function forgetPairing() {
  await invoke('link_forget').catch((error) => console.error('Phone link could not tell the other side', error))
  await forgotten()
}

async function forgotten() {
  window.clearInterval(seenTimer)
  window.clearTimeout(retryTimer)
  if (isPcApp()) await invoke('phone_link_key', { key: null }).catch((error) => console.error('Phone link could not stop', error))
  await store(null)
  writeLocal(LAST_SEEN, null)
  link = { connected: false, lastSeen: null, forgottenBy: null }
  changed(null)
}

// The other side forgot: this side forgets too, and Settings says so
async function forgottenThere() {
  const name = current?.name ?? null
  await forgotten()
  setLink({ forgottenBy: name })
}

// Ping: the other side's answer time in ms. Errors: "not-connected", "no-answer".
export const ping = () => invoke<number>('link_ping')

// --- The phone connecting -------------------------------------------------------------------

let trying = false
let refused = 0
let retryTimer: number | undefined

function tryLater(wait = 30_000) {
  window.clearTimeout(retryTimer)
  retryTimer = window.setTimeout(() => void connect(), wait)
}

// The phone only, in the front, paired, not connected yet. "refused" (the PC answered but doesn't
// know this key) twice in a row = forgotten on the PC (once could be a broken connection).
// "unreachable": the PC may have another address on the Wi-Fi: the PCs found are tried with the
// key (only ours accepts it), and the new address is kept.
async function connect() {
  const pairing = current
  if (!isAndroidApp() || !pairing?.address || link.connected || trying) return
  if (document.visibilityState !== 'visible') return
  trying = true
  window.clearTimeout(retryTimer)
  try {
    await invoke('pc_connect', { address: pairing.address, key: pairing.key })
    refused = 0
    if (stillWanted(pairing)) setConnected(true)
  } catch (error) {
    if (error === 'refused') {
      refused += 1
      if (refused >= 2) {
        refused = 0
        await forgottenThere()
        return
      }
      return tryLater(3000)
    }
    refused = 0
    if (!(await elsewhere(pairing))) tryLater()
  } finally {
    trying = false
  }
}

async function elsewhere(pairing: Pairing) {
  const pcs = await invoke<{ address: string; name: string }[]>('pc_find').catch(() => [])
  for (const pc of pcs) {
    if (pc.address === pairing.address) continue
    try {
      await invoke('pc_connect', { address: pc.address, key: pairing.key })
    } catch {
      continue
    }
    if (!stillWanted(pairing)) return true
    const moved = { ...pairing, address: pc.address, name: pc.name }
    await store(moved)
    changed(moved)
    setConnected(true)
    return true
  }
  return false
}

// Connected, but meanwhile forgotten or gone to the background: the link ends
function stillWanted(pairing: Pairing) {
  if (current?.key === pairing.key && document.visibilityState === 'visible') return true
  void invoke('link_end')
  return false
}

// Once the app shows (after the PIN lock: the pairing is behind it; main.tsx). On the PC the key
// goes to Rust, which opens the port for the phone, and a pairing done in Settings is saved here
// even if Settings closes meanwhile. The phone connects, and ends the link in the background.
export async function startPhoneLink() {
  if (!linkAvailable()) return
  changed(await load()) // only now: on the PC it may have waited for the unlock
  void listen<boolean>('link-status', ({ payload }) => setConnected(payload))
  void listen('link-pinged', () =>
    window.dispatchEvent(new CustomEvent('sync-notice', { detail: t('Ping from {name}', { name: current?.name ?? '' }) })),
  )
  void listen('link-forgotten', () => void forgottenThere())
  void invoke<boolean>('link_connected').then((connected) => connected && setConnected(true))
  if (isPcApp()) {
    void listen<{ key: string; name: string }>('phone-paired', ({ payload }) => void savePairing({ key: payload.key, name: payload.name }))
    if (current) void invoke('phone_link_key', { key: current.key }).catch((error) => console.error('Phone link could not start', error))
    return
  }
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') return void connect()
    window.clearTimeout(retryTimer)
    void invoke('link_end')
  })
  void connect()
}
