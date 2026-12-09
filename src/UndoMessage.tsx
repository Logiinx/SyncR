import { t } from './i18n'

// How long the message stays
export const UNDO_MS = 5000

// "Card deleted · Undo": the message at the bottom for a few seconds, after something you can take
// back (Board, Video tab). No onUndo: just the message (e.g. what Ctrl+Z brought back).
export default function UndoMessage({ label, onUndo, className }: { label: string; onUndo?: () => void; className?: string }) {
  return (
    <div className={['undo-message', className].filter(Boolean).join(' ')}>
      {label}
      {onUndo && <button onClick={onUndo}>{t('Undo')}</button>}
    </div>
  )
}
