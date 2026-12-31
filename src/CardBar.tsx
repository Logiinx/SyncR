import type { ReactNode } from 'react'

// A notification's buttons across its bottom (mockup notifications.html, "Mine"; user, 2026-12-31),
// the same on every kind and under an email being read (MailReader.tsx): boxes with an icon and a
// word, together as wide as the card, the main one soft blue (`primary`), the others gray, a call's
// Decline soft red (`danger`). The last one can be a narrow icon at the right end (`end`): the email's
// trash (red under the mouse) or the Queue card's ✕ (the others have theirs in the corner: CornerClose). A narrow icon can also start them (`end: 'back'`: the
// Postpone choices' way back), or be a plain action at the end (`end: 'icon'`: a key price alert's
// Wrong key, its words in the tooltip).
export interface BarButton {
  label: string
  icon?: ReactNode
  after?: ReactNode
  title?: string
  onClick: () => void
  primary?: boolean
  danger?: boolean
  end?: 'delete' | 'close' | 'back' | 'icon'
}

export default function CardBar({ buttons }: { buttons: BarButton[] }) {
  return (
    <div className="card-bar">
      {buttons.map((button) =>
        button.end ? (
          <button
            key={button.label}
            className={`card-bar-end${button.end === 'delete' ? ' card-bar-delete' : ''}`}
            onClick={button.onClick}
            title={button.title ?? button.label}
            aria-label={button.label}
          >
            {button.icon}
          </button>
        ) : (
          <button
            key={button.label}
            className={button.primary ? 'primary' : button.danger ? 'danger' : undefined}
            onClick={button.onClick}
            title={button.title}
          >
            {button.icon}
            {button.label}
            {button.after}
          </button>
        ),
      )}
    </div>
  )
}

// The ✕ that closes a card: small, in its top-right corner, shown while the mouse is on the card, in the
// time's place (user, 2026-12-31, mockup notifications.html; on a Large video card, on its picture). Not
// on an email or a reminder: one of their buttons already does it.
export function CornerClose({ button }: { button: BarButton }) {
  return (
    <button className="card-corner-close" onClick={button.onClick} title={button.title ?? button.label} aria-label={button.label}>
      {button.icon}
    </button>
  )
}

// The same buttons as icons at the end of a one-line row (older emails and videos in the pop-up,
// below the newest one's card), colored like the bar's, the words as tooltips
export function LineButtons({ buttons }: { buttons: BarButton[] }) {
  return buttons.map((button) => (
    <button
      key={button.label}
      className={`card-line-button${button.primary ? ' primary' : ''}${button.end === 'delete' ? ' delete' : ''}`}
      onClick={button.onClick}
      title={button.label}
      aria-label={button.label}
    >
      {button.icon}
    </button>
  ))
}
