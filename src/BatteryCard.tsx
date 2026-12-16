import type { CSSProperties } from 'react'
import { percentText, t } from './i18n'
import { Mouse, X } from 'lucide-react'
import { CornerClose } from './CardBar'
import { CLOSE_SIDES, DragRow } from './MailDrag'
import { formatDue } from './reminders'
import type { LowAlert } from './mouseBattery'

// The mouse battery's low warning in the desktop pop-up (mouseBattery.ts decides when), between
// the reminders and the emails. The same card as an email's: a red line (like the taskbar's red
// number), when + which mouse, the percent. A click on the text opens the Mouse battery window;
// the ✕ in its corner (shown while the mouse is on it) or dragging it aside closes it (user
// 2026-12-16; it was a bar with one Done). It can fade like an email (ReminderPopup.tsx).
export function BatteryCard({ alert, fading, onOpen, onDone }: {
  alert: LowAlert
  fading: boolean
  onOpen: () => void
  onDone: () => void
}) {
  return (
    <DragRow className="drag-card" sides={CLOSE_SIDES} unread={false} leaves={() => true} onDrag={() => onDone()}>
      <div className={`reminder-alert bar-card corner-card${fading ? ' fading' : ''}`} style={{ '--card-edge': 'var(--text-red)' } as CSSProperties}>
        <button className="reminder-alert-body" onClick={onOpen} title={t('Mouse battery')}>
          <span className="reminder-alert-due">
            <Mouse size={12} /> {formatDue(alert.at)} · {t('Teevolution Terra Pro')}
          </span>
          <span className="reminder-alert-text battery-percent">{t('Mouse battery low: {percent}', { percent: percentText(alert.percent) })}</span>
        </button>
        <CornerClose button={{ label: t('Close'), icon: <X size={15} />, onClick: onDone }} />
      </div>
    </DragRow>
  )
}
