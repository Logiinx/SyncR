import { useSyncExternalStore } from 'react'
import { invoke } from '@tauri-apps/api/core'
import { listen } from '@tauri-apps/api/event'

// The phone's notifications on the PC (phase 3), the page's side: the list lives in Rust
// (phone_notifications.rs, memory only, empty while the link is down), which says when it
// changed. PC only. Until step 3's 📱 list, Settings → Phone shows a plain temporary list
// (PhoneSettings.tsx), which also marks the ones that would pop up.

export type PhoneNotice = {
  key: string
  app: string // the app's package name
  title: string
  lines: string[]
  time: number // the time it shows (ms, the phone's clock)
  posted: number
  picture: string | null // a contact's photo (base64 PNG)
  silent: boolean
}

export type PhoneApp = { app: string; name: string; icon: string | null } // icon: base64 PNG
export type PhoneAppRow = { app: string; name: string; last: number | null } // last: ms ago

export type PhoneNotices = {
  notices: PhoneNotice[] // newest first
  apps: Record<string, PhoneApp>
  popped: string[] // keys that would have popped up (temporary list only), newest first
  appList: PhoneAppRow[] | null // the phone's apps, once asked
}

const listeners = new Set<() => void>()
let state: PhoneNotices = { notices: [], apps: {}, popped: [], appList: null }

function set(change: Partial<PhoneNotices>) {
  state = { ...state, ...change }
  for (const listener of listeners) listener()
}

function subscribe(listener: () => void) {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

export const usePhoneNotices = () => useSyncExternalStore(subscribe, () => state)

async function refresh() {
  const shown = await invoke<{ notices: PhoneNotice[]; apps: PhoneApp[] }>('phone_notices').catch((error) => {
    console.error('Phone notifications could not be read', error)
    return null
  })
  if (!shown) return
  const apps = { ...state.apps }
  for (const app of shown.apps) apps[app.app] = app
  set({ notices: shown.notices, apps })
}

// Dismissed on the PC: gone here and on the phone
export function dismissPhoneNotice(key: string) {
  set({ notices: state.notices.filter((notice) => notice.key !== key) })
  void invoke('phone_notices_dismiss', { keys: [key] }).catch((error) => console.error('Phone notification not dismissed', error))
}

// Asks the phone for its app list (arrives in `appList`); false if not connected
export const askPhoneApps = () => invoke<boolean>('phone_apps').catch(() => false)

// At start, on the PC (phoneLink.ts)
export async function startPhoneNotices() {
  await listen('phone-notices', () => void refresh())
  await listen<string>('phone-notice-new', ({ payload }) => set({ popped: [payload, ...state.popped.filter((key) => key !== payload)].slice(0, 50) }))
  await listen<PhoneAppRow[]>('phone-apps', ({ payload }) => set({ appList: payload }))
  await refresh()
}
