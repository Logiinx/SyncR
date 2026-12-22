import { useSyncExternalStore } from 'react'
import { invoke } from '@tauri-apps/api/core'
import { listen } from '@tauri-apps/api/event'
import { syncSoon } from './autoSync'
import { createCard } from './db'
import { t } from './i18n'
import { read, write } from './localState'
import { isPcApp } from './platform'
import { textDoc } from './textDoc'

// The quick card (PC, Ctrl+Alt+N anywhere in Windows), the main window's side: its switch
// (Settings → App), and saving what its box sends (quickCard.tsx: that page can't open the
// notes). The shortcut and the box's window are in Rust (quick_card.rs).
// Kept on this device, never synced. On by default.

export interface QuickCardSettings {
  on: boolean
}

const KEY = 'syncr.quickCard'

let current: QuickCardSettings = { on: read<Partial<QuickCardSettings>>(KEY, {}).on !== false }
let locked = false
const listeners = new Set<() => void>()

export function saveQuickCard(change: Partial<QuickCardSettings>) {
  current = { ...current, ...change }
  write(KEY, current)
  listeners.forEach((listener) => listener())
  send()
}

function subscribe(listener: () => void) {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

export function useQuickCard() {
  return useSyncExternalStore(subscribe, () => current)
}

function send() {
  if (!isPcApp()) return
  invoke('quick_card_config', { config: { on: current.on, locked: locked ? t('SyncR is locked') : null } }).catch(console.error)
}

// The PIN's screen shows (main.tsx): the shortcut only says so, until startQuickCard
export function lockQuickCard() {
  locked = true
  if (current.on) send()
}

// Main window only (main.tsx), once the notes are open. It listens before the shortcut works.
export async function startQuickCard() {
  if (!isPcApp()) return
  await listen<{ id: string; text: string }>('quick-card-save', ({ payload }) => void save(payload.id, payload.text))
  locked = false
  if (current.on) send()
}

// The box keeps the text until this answers. The id comes with it: sent twice, still one card.
async function save(id: string, text: string) {
  let ok = true
  try {
    await createCard({ id, content: textDoc(text), text, priority: false })
    syncSoon()
  } catch (error) {
    console.error('Quick card not saved', error)
    ok = false
  }
  invoke('quick_card_saved', { id, ok }).catch(console.error)
}
