import { type ReactNode } from 'react'
import { Check, CircleAlert, Cloud, Info, X } from 'lucide-react'
import { t } from './i18n'
import type { MessageKind } from './notice'
import Spinner from './Spinner'

// How long the message stays
export const UNDO_MS = 5000

// The icon a short message starts with (user, 2026-12-31, mockup notifications.html, 4B)
export function MessageIcon({ kind }: { kind: MessageKind }) {
  if (kind === 'busy') return <Spinner size={16} />
  const Icon = { done: Check, synced: Cloud, info: Info, error: CircleAlert }[kind]
  return <Icon size={16} className={`message-icon ${kind}`} />
}

// "✓ Card deleted · Undo": the message at the bottom for a few seconds, after something you can take
// back (Board, Video, Reminders tabs). No onUndo: just the message (e.g. what Ctrl+Z brought back).
// The one under the cloud button is the same box (SyncButton.tsx).
// kind: its icon; error = something that didn't work (ErrorBox is for what lasts).
// children: more under its line (Add videos' skipped links); onClose: a ✕, for one that stays until closed.
export default function UndoMessage({ label, kind = 'done', onUndo, onClose, children, className }: {
  label: ReactNode
  kind?: MessageKind
  onUndo?: () => void
  onClose?: () => void
  children?: ReactNode
  className?: string
}) {
  return (
    <div className={['undo-message', children ? 'undo-message-long' : '', className].filter(Boolean).join(' ')} role={kind === 'error' ? 'alert' : undefined}>
      <MessageIcon kind={kind} />
      <span className="undo-message-text">{label}</span>
      {onUndo && <button onClick={onUndo}>{t('Undo')}</button>}
      {onClose && (
        <button className="undo-message-close" onClick={onClose} title={t('Close')}>
          <X size={14} />
        </button>
      )}
      {children}
    </div>
  )
}
