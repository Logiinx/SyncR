import type { CSSProperties, ReactNode } from 'react'
import { percentText, t } from './i18n'
import { Fan, Mouse, X } from 'lucide-react'
import { CornerClose } from './CardBar'
import CardTop, { CardIcon } from './CardTop'
import { lineTime } from './dates'
import { CLOSE_SIDES, DragRow } from './MailDrag'
import { PURIFIER_NAME } from './airPurifier'
import type { LowAlert } from './mouseBattery'
import type { FilterAlert } from './filterAlert'

// The low-level warnings in the desktop pop-up, between the reminders and the emails: the mouse
// battery's (mouseBattery.ts decides when) and the air purifier filter's (filterAlert.ts). The same
// card as the others (CardTop.tsx), in red (like the taskbar's red number): the percent, when, which
// device. A click on the text opens its settings; the ✕ in its corner (shown while the mouse is on it) or
// dragging it aside closes it (user 2026-12-16; it was a bar with one Done). It can fade like an
// email (ReminderPopup.tsx).
function LowCard({ icon, at, device, title, text, fading, onOpen, onDone }: {
  icon: ReactNode
  at: number
  device: string
  title: string // the text's tooltip
  text: string
  fading: boolean
  onOpen: () => void
  onDone: () => void
}) {
  return (
    <DragRow className="drag-card" sides={CLOSE_SIDES} unread={false} leaves={() => true} onDrag={() => onDone()}>
      <div className={`reminder-alert bar-card${fading ? ' fading' : ''}`} style={{ '--card-edge': 'var(--text-red)' } as CSSProperties}>
        <button className="reminder-alert-body" onClick={onOpen} title={title}>
          <CardTop picture={<CardIcon>{icon}</CardIcon>} name={<span className="battery-percent">{text}</span>} time={lineTime(at)}>
            <span className="card-text">{device}</span>
          </CardTop>
        </button>
        <CornerClose button={{ label: t('Close'), icon: <X size={15} />, onClick: onDone }} />
      </div>
    </DragRow>
  )
}

// Also their lines while SyncR is locked (LockedCards.tsx)
export const lowText = ({ evening, percent }: LowAlert) =>
  evening
    ? t('Charge the mouse tonight: {percent} left', { percent: percentText(percent) })
    : t('Mouse battery low: {percent}', { percent: percentText(percent) })
export const filterText = ({ percent }: FilterAlert) => t('Purifier filter low: {percent} · time to replace it', { percent: percentText(percent) })

type CardProps = { fading: boolean; onOpen: () => void; onDone: () => void }

export function BatteryCard({ alert, ...rest }: CardProps & { alert: LowAlert }) {
  return (
    <LowCard
      icon={<Mouse size={18} />}
      at={alert.at}
      device={t('Teevolution Terra Pro')}
      title={t('Mouse battery')}
      text={lowText(alert)}
      {...rest}
    />
  )
}

export function FilterCard({ alert, ...rest }: CardProps & { alert: FilterAlert }) {
  return (
    <LowCard
      icon={<Fan size={18} />}
      at={alert.at}
      device={PURIFIER_NAME}
      title={t('Air purifier')}
      text={filterText(alert)}
      {...rest}
    />
  )
}
