import { type ReactNode } from 'react'
import { CircleAlert } from 'lucide-react'
import Spinner from './Spinner'

// Something that doesn't work until it's fixed or passes (an account signed out, a list that
// didn't load): a quiet gray box, only its icon red. What happened, why under it (dim), and a
// button when one click helps. One look everywhere (user, 2026-12-27, mockup error-messages.html).
// Something that passes by itself goes in the message at the bottom instead (UndoMessage, `error`);
// something wrong in a field, under that field (FieldError); inside a row or card, ErrorLine.
export default function ErrorBox({ title, detail, tooltip, action }: {
  title: ReactNode
  detail?: ReactNode
  tooltip?: string // the site's own words
  action?: { label: string; onClick: () => void; busy?: boolean }
}) {
  return (
    <div className="error-box" role="alert" title={tooltip || undefined}>
      <CircleAlert size={17} />
      <div className="error-box-text">
        {title}
        {detail && <div className="error-box-detail">{detail}</div>}
      </div>
      {action && (
        <button className="setting-button" disabled={action.busy} onClick={action.onClick}>
          {action.busy && <Spinner size={13} />}
          {action.label}
        </button>
      )}
    </div>
  )
}

// What's wrong with a field (wrong PIN, a link that isn't a channel): the field's edge turns red
// (its `aria-invalid`, index.css), and this goes right under it
export function FieldError({ children }: { children: ReactNode }) {
  return (
    <p className="field-error" role="alert">
      <CircleAlert size={14} />
      <span>{children}</span>
    </p>
  )
}

// One small red line inside a row or a card, right next to what failed (a Settings row, a phone
// card, an attached file), where a box would be bigger than the row (mockup 4A)
export function ErrorLine({ children }: { children: ReactNode }) {
  return (
    <span className="error-line">
      <CircleAlert size={13} />
      <span>{children}</span>
    </span>
  )
}
