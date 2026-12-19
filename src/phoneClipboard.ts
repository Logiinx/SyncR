import { useEffect, useState } from 'react'
import { invoke } from '@tauri-apps/api/core'
import { listen } from '@tauri-apps/api/event'
import { t } from './i18n'
import { read, write } from './localState'
import { currentPairing, onPairingChange } from './phoneLink'
import { isPcApp } from './platform'

// Copied text sent to and from the phone (phase 5, release 1), the PC's page. Rust does the work
// (phone_clipboard.rs): Ctrl+Alt+C, the tray entry and the 📋 icon of the 📱 list send what's
// copied; a text from the phone goes in the clipboard, a link opens in the browser. Each outcome
// comes here and shows as a short line in the pop-up corner for 2 s, no buttons (mockup
// phone-send.html 3B option 1): with the phone's cards, in their own window if they have one.
// Kept in localStorage so the pop-up windows, which have their own page, see it (like the
// "Added to queue" card, queuedNote.ts). One at a time, the latest. Also the outcome of files sent
// from Explorer's Send to while SyncR isn't in front (phoneFiles.ts): `what` "files", its words
// made there.

type Outcome = {
  what: 'sent' | 'not-sent' | 'copied' | 'not-copied' | 'link' | 'link-failed' | 'files'
  reason: 'empty' | 'too-long' | 'not-connected' | 'no-answer' | null // not-sent only
}
export interface ClipNote extends Outcome {
  name: string // the phone's
  at: number // ms; also the line's key, so a newer one starts its own fade
  text?: string // "files" only
  failed?: boolean
}
const KEY = 'syncr.phoneClipNote'
const CHANGED = 'phone-clip-note-change' // i18n-ok
export const CLIP_FADE_SECONDS = 2
const FADE_PREFIX = 'clip:' // i18n-ok
export const clipFadeKey = (at: number) => FADE_PREFIX + at
// The line's time from its fade key, or null for another card's key
export const clipAtOf = (key: string) => (key.startsWith(FADE_PREFIX) ? Number(key.slice(FADE_PREFIX.length)) : null)

const loadClipNote = () => read<ClipNote | null>(KEY, null)

function saveClipNote(note: ClipNote | null) {
  write(KEY, note)
  window.dispatchEvent(new Event(CHANGED)) // this window; others get "storage"
}

// Faded: only the line it was about (a newer one stays)
export function closeClipNote(at: number) {
  if (loadClipNote()?.at === at) saveClipNote(null)
}

export function useClipNote() {
  const [note, setNote] = useState(loadClipNote)
  useEffect(() => {
    const refresh = () => setNote(loadClipNote())
    const onStorage = (e: StorageEvent) => e.key === KEY && refresh()
    window.addEventListener(CHANGED, refresh)
    window.addEventListener('storage', onStorage)
    return () => {
      window.removeEventListener(CHANGED, refresh)
      window.removeEventListener('storage', onStorage)
    }
  }, [])
  return note
}

// The line's words; failed = shown in red
export function clipNoteText({ what, reason, name, text, failed }: ClipNote): { text: string; failed: boolean } {
  switch (what) {
    case 'files':
      return { text: text ?? '', failed: failed ?? false }
    case 'sent':
      return { text: t('Sent to {name}', { name }), failed: false }
    case 'copied':
      return { text: t('Text from {name} copied', { name }), failed: false }
    case 'link':
      return { text: t('Link from {name} opened', { name }), failed: false }
    case 'link-failed':
      return { text: t("Link from {name} couldn't open", { name }), failed: true }
    case 'not-copied':
      return { text: t("Text from {name} couldn't be copied", { name }), failed: true }
  }
  const why =
    reason === 'empty' ? t('Not sent: no text copied')
    : reason === 'too-long' ? t('Not sent: the text is too long')
    : reason === 'not-connected' ? t("Not sent: {name} isn't connected", { name })
    : t("Not sent: {name} didn't answer", { name })
  return { text: why, failed: true }
}

// Files sent from Explorer (phoneFiles.ts)
export const showFilesNote = (text: string, failed: boolean) =>
  saveClipNote({ what: 'files', reason: null, name: currentPairing()?.name ?? '', at: Date.now(), text, failed })

// The 📋 icon in the 📱 list
export const sendClipboardToPhone = () => void invoke('phone_clipboard_send').catch((error) => console.error('Phone clipboard:', error))

// Once the pairing is read (main.tsx, after startPhoneLink). Ctrl+Alt+C exists only while a phone
// is paired, so the keys go back to other apps otherwise.
export async function startPhoneClipboard() {
  if (!isPcApp()) return
  saveClipNote(null) // a line left from a crash
  await listen<Outcome>('phone-clipboard', ({ payload }) =>
    saveClipNote({ what: payload.what, reason: payload.reason ?? null, name: currentPairing()?.name ?? '', at: Date.now() }),
  )
  let on = false
  const follow = () => {
    const paired = currentPairing() !== null
    if (paired === on) return
    on = paired
    void invoke('phone_clipboard_shortcut', { on }).catch((error) => console.error('Phone clipboard shortcut:', error))
  }
  onPairingChange(follow)
  follow()
}
