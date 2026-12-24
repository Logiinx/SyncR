import { useSyncExternalStore } from 'react'
import { invoke } from '@tauri-apps/api/core'
import type { Editor } from '@tiptap/react'
import { isAndroidApp } from './platform'
import { isTouchScreen } from './useNarrow'

// Is the phone's keyboard open? It makes the page shorter (interactive-widget=resizes-content in
// index.html, MainActivity.kt in the Android app). But so does a split screen: what counts is a page
// shorter than it was at the same width before a text field got the cursor. A floating keyboard
// takes no room, so it doesn't count.

// Where the open note's toolbar goes meanwhile: under everything, the panels too (App.tsx, Toolbar.tsx)
export const KEYBOARD_BAR = 'keyboard-bar'

const KEYBOARD_MIN = 120 // px: less isn't a keyboard (the row of icons shown with a real one)

const heights = new Map<number, number>() // the page's height without a keyboard, per width (folded, unfolded)
let open = false

const inField = () => !!document.activeElement?.matches('input, textarea, [contenteditable="true"]')

function measure() {
  const known = heights.get(innerWidth)
  if (known === undefined || !inField() || innerHeight > known) heights.set(innerWidth, innerHeight)
  open = isTouchScreen() && inField() && innerHeight < heights.get(innerWidth)! - KEYBOARD_MIN
}

// Closing the keyboard takes the cursor out too (user, 2026-12-23): left there, Android opens the
// keyboard again each time you come back to SyncR. Not when it closes because you're leaving: hence
// the wait, as the keyboard may go before the page knows. Text selected: kept, or it would be lost.
// Nor when it was made floating, which looks the same here: Android tells (not to the web version).
const LEAVING = 300 // ms
let closing = 0

function leaves() {
  if (open || document.hidden || !document.hasFocus() || !inField()) return false
  const field = document.activeElement as HTMLElement
  return !field.isContentEditable || !!getSelection()?.isCollapsed
}

async function takeCursorOut() {
  if (!leaves()) return
  if (isAndroidApp()) {
    const floating = await invoke<{ shown: boolean }>('phone_keyboard_shown').then(({ shown }) => shown, () => false)
    if (floating || !leaves()) return
  }
  ;(document.activeElement as HTMLElement).blur()
}

const watchers = new Set<() => void>()
measure()
let width = innerWidth
// Not measured when a field gets the cursor: the last field's keyboard can still be there
addEventListener('resize', () => {
  const was = open && width === innerWidth // another width: folded or turned, not closed
  width = innerWidth
  measure()
  if (open || was) clearTimeout(closing)
  if (was && !open) closing = window.setTimeout(takeCursorOut, LEAVING)
  for (const tell of watchers) tell()
})
document.addEventListener('visibilitychange', () => clearTimeout(closing))

export const keyboardOpen = () => open

function subscribe(tell: () => void) {
  // The cursor often leaves the note and comes right back (a menu's line): only what it ends on counts
  let frame = 0
  const soon = () => {
    cancelAnimationFrame(frame)
    frame = requestAnimationFrame(tell)
  }
  watchers.add(tell)
  document.addEventListener('focusin', soon)
  document.addEventListener('focusout', soon)
  return () => {
    cancelAnimationFrame(frame)
    watchers.delete(tell)
    document.removeEventListener('focusin', soon)
    document.removeEventListener('focusout', soon)
  }
}

// True while the keyboard is open for this editor's text
export function useTypingIn(editor: Editor) {
  return useSyncExternalStore(subscribe, () => open && !editor.isDestroyed && editor.view.dom.contains(document.activeElement))
}
