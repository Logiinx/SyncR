import type { ReactNode } from 'react'

// A notification's top, the same on every kind (mockup notifications.html, look E; user, 2026-12-31):
// its picture on the left, the name with the time on its right, the small line under it (an email's
// address, a phone app's name), then its text (`children`, mostly .card-text): with a small line, at the
// left edge under the picture (user, 2026-12-31), else in that line's place. The colored line on the
// card's left is the card's own (index.css, .reminder-alert). The time makes way for the corner ✕ while
// the mouse is on the card (CornerClose in CardBar.tsx).
export default function CardTop({ picture, name, title, cut, time, from, children }: {
  picture: ReactNode // round for people and apps, a CardIcon for the rest, or a video's picture
  name: ReactNode
  title?: string // the name's tooltip
  cut?: boolean // the name on one line, cut with … (a sender's); else it takes the lines it needs
  time?: ReactNode
  from?: ReactNode
  children?: ReactNode
}) {
  return (
    <>
      <span className="card-top">
        {picture}
        <span className="card-words">
          <span className="card-name-line">
            <span className={cut ? 'card-name cut' : 'card-name'} title={title}>{name}</span>
            {time && <span className="card-time">{time}</span>}
          </span>
          {from ? <span className="card-from">{from}</span> : children}
        </span>
      </span>
      {from && children && <span className="card-below">{children}</span>}
    </>
  )
}

// The picture of a card about no one: its icon (18 px) in a square of the card's color
export const CardIcon = ({ children, title }: { children: ReactNode; title?: string }) => (
  <span className="card-icon" title={title}>{children}</span>
)
