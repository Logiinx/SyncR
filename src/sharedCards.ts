import { invoke } from '@tauri-apps/api/core'
import { listen } from '@tauri-apps/api/event'
import { createCard } from './db'
import { isAndroidApp } from './platform'
import { textDoc } from './textDoc'

// "Add to Board" in Android's Share menu, the page's side: the shared texts wait in small
// encrypted files (SharedCards.kt), as only this page can write in the database. Each becomes a
// Board card, and its file goes only once the card is saved. The file's id is the card's: taken
// twice (SyncR closed in between), still one card.

export interface SharedCard {
  id: string
  text: string
  title: string | null // a browser gives the page's, next to its address
}

const oneLine = (text: string) => text.trim().replace(/\s+/g, ' ')

// The card's words: the title on the first line, unless the text already has it
export function sharedText({ text, title }: Pick<SharedCard, 'text' | 'title'>) {
  const words = text.trim()
  const name = oneLine(title ?? '')
  if (!name || oneLine(words).toLowerCase().includes(name.toLowerCase())) return words
  return `${name}\n${words}`
}

async function takeWaiting() {
  for (const card of await invoke<SharedCard[]>('phone_shared_cards')) {
    // One that fails keeps its file (tried again next time) and doesn't hold up the others
    try {
      const text = sharedText(card)
      await createCard({ id: card.id, content: textDoc(text), text, priority: false })
      await invoke('phone_shared_card_saved', { id: card.id })
    } catch (error) {
      console.error('Shared text not made a card', error)
    }
  }
}

// One at a time: asked for again meanwhile, it looks once more after
let last: Promise<void> = Promise.resolve()
export function takeSharedCards() {
  last = last.then(takeWaiting).catch((error) => console.error('Shared texts not read', error))
  return last
}

// Once the notes are open (main.tsx): at start, back on screen, and when one is shared while
// SyncR runs (in split screen it never leaves the screen)
export async function startSharedCards() {
  if (!isAndroidApp()) return
  document.addEventListener('visibilitychange', () => document.visibilityState === 'visible' && void takeSharedCards())
  void takeSharedCards()
  await listen('shared-card', () => void takeSharedCards())
}
