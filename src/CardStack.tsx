import type { ReactElement } from 'react'
import { plural } from './i18n'

// Several notifications of one kind as one card (mockup notifications.html, look E; user, 2026-12-31):
// the newest as the card, the older ones as one-line rows in a gray box at its bottom, under "1 older"
// and a button for all of them, the newest too (emails: Mark all read). Used from 1: the card's frame.
// All in one list, the box only drawn around the rows (index.css, .older): one that turns from card to
// row or back stays the same element, so a reply being typed isn't lost when a newer one comes. Each
// item gives its row the class `older` (olderClass).
export const olderClass = (at: number) => (at === 0 ? 'drag-card' : 'drag-card older') // i18n-ok

export default function CardStack({ items, label, onAll }: {
  items: ReactElement[] // newest first, each with its key
  label: string
  onAll: () => void
}) {
  const [newest, ...older] = items
  return (
    <div className="card-stack">
      {[
        newest,
        older.length > 0 && (
          <div key="older-head" className="older older-head">
            <span>{plural(older.length, '{n} older|one', '{n} older')}</span>
            <button onClick={onAll}>{label}</button>
          </div>
        ),
        ...older,
      ]}
    </div>
  )
}
