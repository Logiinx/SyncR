import { type ReactNode } from 'react'
import { X } from 'lucide-react'
import { t } from './i18n'

// How long the message stays
export const UNDO_MS = 5000

// "Card deleted · Undo": the message at the bottom for a few seconds, after something you can take
// back (Board, Video tab). No onUndo: just the message (e.g. what Ctrl+Z brought back).
// children: more under its line (Add videos' skipped links); onClose: a ✕, for one that stays until closed.
export default function UndoMessage({ label, onUndo, onClose, children, className }: {
  label: string
  onUndo?: () => void
  onClose?: () => void
  children?: ReactNode
  className?: string
}) {
  return (
    <div className={['undo-message', children ? 'undo-message-long' : '', className].filter(Boolean).join(' ')}>
      {label}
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
