import type { CSSProperties } from 'react'
import { Download, ExternalLink, FolderOpen, X } from 'lucide-react'
import { t } from './i18n'
import { ErrorLine } from './ErrorBox'
import { formatDue } from './reminders'
import CardBar, { CornerClose, type BarButton } from './CardBar'
import { CLOSE_SIDES, DragRow } from './MailDrag'
import { closeReceived, openReceived, receivedFadeKey, receivedLine, receivedTitle, showReceived, type Received } from './phoneReceived'

// Files from the phone as cards in the PC pop-up, after the phone's notifications (phoneReceived.ts;
// mockup phone-send.html 2B). The phone cards' look: a round download icon in the strip's color
// (red when it failed), the name + when, "From <phone>" under it, then how far it is (with a bar)
// or where it went. Coming in: a bar with ✕ (cancels). Done: Open · Show in folder · ✕. Failed:
// only ✕, in the corner (CornerClose). Ended, it can be dragged aside like the other pop-up cards
// (Close, like its ✕); not while coming in: that would cancel it.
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
  const close: BarButton = {
    label: card.state === 'receiving' ? t('Cancel') : t('Close'),
    icon: <X size={15} />,
    end: 'close',
    onClick: () => closeReceived(card),
  }
  const bar: BarButton[] =
    card.state === 'received'
      ? [
          { label: t('Open'), icon: <ExternalLink size={15} />, primary: true, onClick: () => openReceived(card) },
          { label: t('Show in folder'), icon: <FolderOpen size={15} />, onClick: () => showReceived(card) },
          close,
        ]
      : [close]
  return (
    <DragRow className="drag-card" sides={card.state === 'receiving' ? NO_SIDES : CLOSE_SIDES} unread={false} leaves={() => true} onDrag={() => closeReceived(card)}>
      <div className={`reminder-alert bar-card phone-card received-card${failed ? ' corner-card' : ''}${fading ? ' fading' : ''}`} style={style}>
        <div className="reminder-alert-body">
          <span className="mail-card-top">
            <span className="mail-letter">
              <Download size={16} />
            </span>
            <span className="mail-card-who">
              <span className="mail-card-line">
                <span className="mail-card-from" title={card.items.join('\n') || undefined}>
                  {receivedTitle(card)}
                </span>
                <span className="mail-card-time">{formatDue(card.at)}</span>
              </span>
              <span className="mail-card-account">
                <span className="mail-alert-account">{t('From {name}', { name: card.phone })}</span>
              </span>
            </span>
          </span>
          <span className={`received-line${failed || card.missed > 0 ? ' failed' : ''}`} title={card.missed > 0 ? `${line}\n${card.folder}` : card.state === 'received' ? card.folder : line}>
            {failed || card.missed > 0 ? <ErrorLine>{line}</ErrorLine> : line}
          </span>
          {card.state === 'receiving' && (
            <span className="phone-send-bar">
              <i style={{ width: `${share * 100}%` }} />
            </span>
          )}
        </div>
        {failed ? <CornerClose button={close} /> : <CardBar buttons={bar} />}
        {card.problem && <div className="phone-card-problem"><ErrorLine>{t('Couldn’t open it: moved or deleted?')}</ErrorLine></div>}
      </div>
    </DragRow>
  )
}
