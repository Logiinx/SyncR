import type { CSSProperties } from 'react'
import { Download, ExternalLink, FolderOpen, X } from 'lucide-react'
import { t } from './i18n'
import { ErrorLine } from './ErrorBox'
import { lineTime } from './dates'
import CardBar, { CornerClose, type BarButton } from './CardBar'
import CardTop, { CardIcon } from './CardTop'
import { CLOSE_SIDES, DragRow } from './MailDrag'
import { closeReceived, openReceived, receivedFadeKey, receivedLine, receivedTitle, showReceived, type Received } from './phoneReceived'

// Files from the phone as cards in the PC pop-up, after the phone's notifications (phoneReceived.ts;
// mockups phone-send.html 2B, notifications.html). The notifications' top (CardTop.tsx): a download
// icon (red when it failed), the name + when, "From <phone>", then how far it is (with a bar) or where
// it went. Coming in: Cancel, a button with its word (a corner ✕ only closes a card).
// Done: Open · Show in folder. Ended: ✕ in the corner (CornerClose), and it can be dragged aside like
// the other pop-up cards; not while coming in: that would cancel it.
export function ReceivedCards({ cards, fading }: { cards: Received[]; fading: Set<string> }) {
  return cards.map((card) => <ReceivedCard key={card.id} card={card} fading={fading.has(receivedFadeKey(card.id))} />)
}

const NO_SIDES = { right: 'none', left: 'none' } as const

function ReceivedCard({ card, fading }: { card: Received; fading: boolean }) {
  const failed = card.state === 'failed'
  const color = failed ? 'var(--error)' : 'var(--link)'
  const style = { '--card-edge': color, '--account': color } as CSSProperties
  const line = receivedLine(card)
  const share = card.total > 0 ? Math.min(1, card.done / card.total) : 0
  const receiving = card.state === 'receiving'
  const close: BarButton = { label: receiving ? t('Cancel') : t('Close'), icon: <X size={15} />, onClick: () => closeReceived(card) }
  const bar: BarButton[] =
    card.state === 'received'
      ? [
          { label: t('Open'), icon: <ExternalLink size={15} />, primary: true, onClick: () => openReceived(card) },
          { label: t('Show in folder'), icon: <FolderOpen size={15} />, onClick: () => showReceived(card) },
        ]
      : [close]
  return (
    <DragRow className="drag-card" sides={receiving ? NO_SIDES : CLOSE_SIDES} unread={false} leaves={() => true} onDrag={() => closeReceived(card)}>
      <div className={`reminder-alert bar-card${fading ? ' fading' : ''}`} style={style}>
        <div className="reminder-alert-body">
          <CardTop
            picture={<CardIcon><Download size={18} /></CardIcon>}
            name={receivedTitle(card)}
            title={card.items.join('\n') || undefined}
            cut
            time={lineTime(card.at)}
            from={<span className="mail-alert-account">{t('From {name}', { name: card.phone })}</span>}
          >
            <span className={receiving ? 'card-text one-line' : 'card-text'} title={card.missed > 0 ? `${line}\n${card.folder}` : card.state === 'received' ? card.folder : line}>
              {failed || card.missed > 0 ? <ErrorLine>{line}</ErrorLine> : line}
            </span>
            {receiving && (
              <span className="phone-send-bar">
                <i style={{ width: `${share * 100}%` }} />
              </span>
            )}
          </CardTop>
        </div>
        {!failed && <CardBar buttons={bar} />}
        {!receiving && <CornerClose button={close} />}
        {card.problem && <div className="phone-card-problem"><ErrorLine>{t('Couldn’t open it: moved or deleted?')}</ErrorLine></div>}
      </div>
    </DragRow>
  )
}
