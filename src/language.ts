import { invoke } from '@tauri-apps/api/core'
import { liveQuery } from 'dexie'
import { useLiveQuery } from 'dexie-react-hooks'
import { isLocked, onLockChange } from './appLock'
import { changed, db } from './db'
import { setLanguageChoice, subscribe, t, validChoice, type LanguageChoice } from './i18n'
import { isPcApp } from './platform'
import { currentPairing, onPairingChange } from './phoneLink'
import { onPinLockChange, pinLockOn } from './secrets'
import { onShortcutsChange, shortcutText } from './shortcuts'

// The language picked in Settings: synced, so every device follows it. "device" lets each one
// follow its own system language. Nothing saved yet: same as "device".
const SETTING = 'language' // lower case: Dropbox lists file names in lower case

const loadChoice = async () => validChoice((await db.settings.get(SETTING))?.value)

export const useLanguageChoice = () => useLiveQuery(loadChoice, [])

export async function saveLanguageChoice(next: LanguageChoice) {
  setLanguageChoice(next) // right away, not when the database has answered
  const change = { value: next, updatedAt: Date.now() }
  if (!(await db.settings.update(SETTING, change))) await db.settings.put({ name: SETTING, ...change })
  changed()
}

// Once the database is open: follows the saved choice, also when sync brings one from another
// device or the other window changes it.
export function followLanguageChoice() {
  liveQuery(() => db.settings.get(SETTING)).subscribe((row) => {
    if (row) setLanguageChoice(validChoice(row.value))
  })
}

// The tray menu is drawn by Windows, not by the page, so it gets its words sent over: at start
// (before the PIN lock, the language is known by then) and when the language changes. "Send
// clipboard to phone" only while a phone is paired (phoneClipboard.ts), "Lock now" only with the PIN
// lock on, gray while locked (appLock.ts), with its keys: sent again when that changes.
export function startTrayTexts() {
  if (!isPcApp()) return
  const send = () => {
    const phone = currentPairing() ? t('Send clipboard to phone') : null
    const lock = pinLockOn() ? { text: t('Lock now'), keys: shortcutText('lock'), on: !isLocked() } : null
    invoke('set_tray_texts', { open: t('Open SyncR'), quit: t('Quit SyncR'), send: phone, lock }).catch(console.error)
  }
  void send()
  subscribe(() => void send())
  onPairingChange(() => void send())
  onPinLockChange(send)
  onLockChange(send)
  onShortcutsChange(send)
}
