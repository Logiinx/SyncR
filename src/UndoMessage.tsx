import { type ReactNode } from 'react'
import { CircleAlert, X } from 'lucide-react'
import { t } from './i18n'

// How long the message stays
export const UNDO_MS = 5000

// "Card deleted · Undo": the message at the bottom for a few seconds, after something you can take
// back (Board, Video tab). No onUndo: just the message (e.g. what Ctrl+Z brought back).
// error: something that didn't work, with the red icon (ErrorBox is for what lasts).
// children: more under its line (Add videos' skipped links); onClose: a ✕, for one that stays until closed.
export default function UndoMessage({ label, error, onUndo, onClose, children, className }: {
  label: ReactNode
  error?: boolean
  onUndo?: () => void
  onClose?: () => void
  children?: ReactNode
  className?: string
}) {
  return (
    <div className={['undo-message', children ? 'undo-message-long' : '', error ? 'undo-message-error' : '', className].filter(Boolean).join(' ')} role={error ? 'alert' : undefined}>
      {error ? <span className="undo-message-line"><CircleAlert size={16} /> {label}</span> : label}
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
