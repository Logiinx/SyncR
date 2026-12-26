import { useSyncExternalStore } from 'react'
import { invoke } from '@tauri-apps/api/core'
import { isPcApp } from './platform'

// The admin helper (PC, hardware_helper.rs): a small program with the admin rights SyncR doesn't
// have. Hardware (CPU temperature and power), Performance overlay (a game's frames) and Window Layout
// (windows of apps run as administrator) use it. Its place is Settings → App; those pages show its
// state too (AdminHelperSettings.tsx).

// ok · unsupported (not a Ryzen: not offered) · noPawnio · noHelper (not set up) · notRunning ·
// outdated (set up by an older SyncR) · failed (Hardware only: this reading)
export type HelperState = 'ok' | 'unsupported' | 'noPawnio' | 'noHelper' | 'notRunning' | 'outdated' | 'failed'

interface Helper {
  state: HelperState | null // null: not asked yet
  asking: boolean // an admin prompt is open
  failed: boolean // the last set-up didn't work (a failed removal: Remove stays)
}

let current: Helper = { state: null, asking: false, failed: false }
const watchers = new Set<() => void>()
const quiet = new Set<() => void>() // told too, but nothing is asked for them (HelperUpdateButton.tsx)
let timer = 0
const CHECK_MS = 2000 // only while Settings shows it

function update(change: Partial<Helper>) {
  if (Object.entries(change).every(([key, value]) => current[key as keyof Helper] === value)) return
  current = { ...current, ...change }
  watchers.forEach((tell) => tell())
  quiet.forEach((tell) => tell())
}

const look = () => invoke<HelperState>('hardware_helper_state').catch(() => null)

async function check() {
  const state = await look()
  if (state && !current.asking) update(state === 'ok' ? { state, failed: false } : { state })
}

function watch(tell: () => void) {
  watchers.add(tell)
  if (watchers.size === 1 && isPcApp()) {
    void check()
    timer = window.setInterval(() => void check(), CHECK_MS)
  }
  return () => {
    watchers.delete(tell)
    if (!watchers.size) clearInterval(timer)
  }
}

export const useAdminHelper = () => useSyncExternalStore(watch, () => current)

function listen(tell: () => void) {
  quiet.add(tell)
  return () => {
    quiet.delete(tell)
  }
}

// The same, as last known: no look every 2 s
export const useKnownAdminHelper = () => useSyncExternalStore(listen, () => current)

// When SyncR starts: whether the helper was set up by an older SyncR. Two answers in a row must say
// so, as a busy helper can look outdated for a moment; stopped: Windows may still be starting it.
const LOOK_AGAIN_MS = [3000, 12_000, 45_000, 3000]
export async function helperOutdated() {
  let before: HelperState | null = null
  for (let turn = 0; ; turn++) {
    const state = await look()
    if (state === 'outdated' && before === 'outdated') {
      if (!current.asking) update({ state })
      return true
    }
    if ((state && state !== 'outdated' && state !== 'notRunning') || turn === LOOK_AGAIN_MS.length) return false
    before = state
    await new Promise((done) => setTimeout(done, LOOK_AGAIN_MS[turn]))
  }
}

// One admin prompt each: set up (also updates and starts it), or remove
export async function askAdmin(setUp: boolean) {
  update({ asking: true, failed: false })
  const result = await (setUp ? setUpHelper() : invoke<string>('hardware_helper_remove').catch(() => 'failed'))
  // Its new state comes with the result: no moment that still says "Update needed"
  const state = (await look()) ?? current.state
  update({ asking: false, state, failed: setUp && result === 'failed' && state !== 'ok' })
}

// ifMissing: only if it isn't set up yet. Answers "ok", "declined" (the user said No), "failed", or
// a HelperState that prevents it.
export function setUpHelper(ifMissing = false) {
  return invoke<string>('hardware_helper_setup', { ifMissing }).catch(() => 'failed')
}
