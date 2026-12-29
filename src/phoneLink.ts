import { useSyncExternalStore } from 'react'
import { invoke } from './invoke'
import { listen } from '@tauri-apps/api/event'
import { getSecret, PHONE_LINK_SECRET, setSecret } from './secrets'
import { isAndroidApp, isPcApp } from './platform'
import { read as readLocal, write as writeLocal } from './localState'
import { t } from './i18n'
import { startPhoneNotices } from './phoneNotices'

// The PC <-> phone link (Android app, phase 2), the page's side; the network parts are in Rust
// (phone_service.rs, phone_link.rs). One phone with one PC: a new pairing replaces the old one.
// The pairing (its key and the other side's name; on the phone also the PC's address) is kept per
// device, never synced: on the PC as a secret (secrets.ts: encrypted, behind the PIN lock), on the
// phone by Android (PairingStore.kt, encrypted by the Keystore), where the background parts can
// read it without the page. Settings → Phone (PC) / PC (phone) pairs and forgets
// (PhoneSettings.tsx). Not in the phone's web version: a page can't open such a link.
// Once paired, the phone connects to the PC by itself (link_keeper.rs: retries, a new address,
// forgotten on the PC) while the app shows, and also in the background or closed once the user
// allowed notification access (LinkReader.kt keeps it). The link runs in Rust
// (link_session.rs), which tells the page when it's up or lost. Status, Ping and Forget show in
// Settings only.

export type Pairing = {
  key: string // base64, 32 bytes
  name: string // the other side: the phone's model on the PC, the PC's Windows name on the phone
  address?: string // the other side's last address: on the phone where the PC answered ("192.168.1.20:47613"), on the PC where the phone connected from ("192.168.1.30", knocked at after a restart)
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

// Saves it (null removes it); false if it didn't get to the disk. On the phone through the
// link's keeper, which then connects with it.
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
// Outside React (the phone clipboard, the tray menu): the pairing now, and a call on each change
export const currentPairing = () => current
export const onPairingChange = subscribe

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

export const currentLink = () => link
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
}

// The page's copy changes first: a "phone-address" arriving while the disk write runs then adds
// to the new pairing, not the old one (whose write would land last and bring the old key back).
// False if it didn't get to the disk: on the PC the link still works until SyncR closes; on the
// phone the keeper didn't take it, so the page goes back to the pairing before.
export async function savePairing(pairing: Pairing) {
  const before = current
  changed(pairing)
  const saved = await store(pairing)
  if (!saved && isAndroidApp()) {
    if (current === pairing) changed(before)
    return false
  }
  setLink({ forgottenBy: null })
  return saved
}

// Forget (Settings): the other side is told if connected and forgets too; then the pairing goes,
// on the PC the port closes too
export async function forgetPairing() {
  await invoke('link_forget').catch((error) => console.error('Phone link could not tell the other side', error))
  await forgotten()
}

async function forgotten() {
  window.clearInterval(seenTimer)
  if (isPcApp()) await invoke('phone_link_key', { key: null }).catch((error) => console.error('Phone link could not stop', error))
  await store(null)
  writeLocal(LAST_SEEN, null)
  link = { connected: false, lastSeen: null, forgottenBy: null }
  changed(null)
}

// The other side forgot: this side forgets too, and Settings says so (on the phone the keeper
// has removed the stored pairing already)
async function forgottenThere() {
  const name = current?.name ?? null
  await forgotten()
  setLink({ forgottenBy: name })
}

// Ping: the other side's answer time in ms. Errors: "not-connected", "no-answer".
export const ping = () => invoke<number>('link_ping')

const PORT_RETRY_MS = 30_000

// The PC's side: Rust opens the port for the phone. Taken (another SyncR on this PC, or one still
// closing): tried again until it's free, else the phone couldn't connect before a restart
function openPort() {
  if (!current) return
  void invoke('phone_link_key', { key: current.key, phone: current.address ?? null }).catch((error) => {
    console.error('Phone link could not start', error)
    if (error === 'port') setTimeout(openPort, PORT_RETRY_MS)
  })
}

// Once the app shows (after the PIN lock: the pairing is behind it; main.tsx). On the PC the key
// goes to Rust, which opens the port for the phone, and a pairing done in Settings is saved here
// even if Settings closes meanwhile. The phone wants the link while it shows: the keeper
// connects, and ends it in the background.
export async function startPhoneLink() {
  if (!linkAvailable()) return
  changed(await load()) // only now: on the PC it may have waited for the unlock
  await listen<boolean>('link-status', ({ payload }) => setConnected(payload))
  void listen('link-pinged', () =>
    window.dispatchEvent(new CustomEvent('sync-notice', { detail: t('Ping from {name}', { name: current?.name ?? '' }) })),
  )
  await listen('link-forgotten', () => void forgottenThere())
  void invoke<boolean>('link_connected').then((connected) => connected && setConnected(true))
  if (isPcApp()) {
    await startPhoneNotices() // the apps it may send, before the link starts
    void listen<{ key: string; name: string }>('phone-paired', async ({ payload }) => {
      if (await savePairing({ key: payload.key, name: payload.name })) return
      const message = t('Paired for now, but Windows couldn’t store the pairing: pair the phone again after the next start.')
      window.dispatchEvent(new CustomEvent('sync-notice', { detail: message })) // SyncButton
    })
    // The phone connected from a new address: kept, so the PC can knock there after a restart
    await listen<string>('phone-address', ({ payload }) => {
      if (current && current.address !== payload) void savePairing({ ...current, address: payload })
    })
    openPort()
    return
  }
  // The PC found at another address (the keeper saved it)
  await listen<string>('link-moved', ({ payload }) => changed(fromText(payload)))
  const want = () => void invoke('link_wanted', { wanted: document.visibilityState === 'visible' }).catch((error) => console.error('Phone link:', error))
  document.addEventListener('visibilitychange', want)
  want()
}
