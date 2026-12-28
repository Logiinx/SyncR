import type { CSSProperties } from 'react'
import { X } from 'lucide-react'
import CardBar, { CornerClose } from './CardBar'
import { percentText, t } from './i18n'
import { CLOSE_SIDES, DragRow } from './MailDrag'
import { formatDue } from './reminders'
import { checkedBy, problemText, threatText, verdict, verdictTitle } from './virustotalAnswer'
import { cancelVirusTotalUpload, closeVirusTotalCard, openVirusTotalCard, virusTotalFadeKey, type VirusTotalCard } from './virustotalCards'
import VirusTotalLogo from './VirusTotalLogo'

// VirusTotal's cards in the desktop pop-up, after the low-level warnings (virustotalCards.ts; mockup
// virustotal-ready.html: 1A, and round 2's 1A and 2A). The result: the answer first, what was found in
// red, the file's name under it, and the corner ✕. An upload whose window was closed: how far it is,
// and Cancel. A click brings the window back; dragged aside, an upload goes on.
export const VirusTotalCards = ({ cards, fading }: { cards: VirusTotalCard[]; fading: Set<string> }) =>
  cards.map((card) => <OneCard key={card.id} card={card} fading={fading.has(virusTotalFadeKey(card.id))} />)

function OneCard({ card, fading }: { card: VirusTotalCard; fading: boolean }) {
  const { edge, title, threat, more } = words(card)
  const uploading = card.view.at === 'uploading' ? card.view : null
  return (
    <DragRow className="drag-card" sides={CLOSE_SIDES} unread={false} leaves={() => true} onDrag={() => closeVirusTotalCard(card.id)}>
      <div className={`reminder-alert bar-card${uploading ? ' virustotal-upload' : ' corner-card'}${fading ? ' fading' : ''}`} style={{ '--card-edge': edge } as CSSProperties}>
        <button className="reminder-alert-body" onClick={() => openVirusTotalCard(card.id)} title={uploading ? t('Show its window') : t('Show the result')}>
          <span className="reminder-alert-due">
            {/* i18n-ok: its name */}
            <VirusTotalLogo size={12} /> {formatDue(card.at)} · VirusTotal
          </span>
          <span className="reminder-alert-text">{title}</span>
          {threat && <span className="virustotal-threat">{threat}</span>}
          {uploading ? (
            <>
              <span className="reminder-alert-note virustotal-part">{t('Still going on · {percent}', { percent: percentText(Math.floor(uploading.part * 100)) })}</span>
              <span className="phone-send-bar">
                <i style={{ width: `${uploading.part * 100}%` }} />
              </span>
            </>
          ) : (
            <span className="reminder-alert-note"><bdi>{card.name}</bdi>{more && ` · ${more}`}</span>
          )}
        </button>
        {uploading ? (
          <CardBar buttons={[{ label: t('Cancel'), icon: <X size={15} />, onClick: () => cancelVirusTotalUpload(card.id) }]} />
        ) : (
          <CornerClose button={{ label: t('Close'), icon: <X size={15} />, onClick: () => closeVirusTotalCard(card.id) }} />
        )}
      </div>
    </DragRow>
  )
}

function words({ name, view }: VirusTotalCard): { edge: string; title: string; threat?: string | null; more?: string } {
  if (view.at === 'answer' && view.answer.kind === 'known') {
    const { answer } = view
    const edge = { bad: 'var(--text-red)', clean: 'var(--text-green)', none: 'var(--warn)' }[verdict(answer)]
    return { edge, title: verdictTitle(answer), threat: threatText(answer), more: verdict(answer) === 'clean' ? checkedBy(answer) : undefined }
  }
  if (view.at === 'problem') {
    return { edge: 'var(--warn)', title: problemText(view.problem).title, more: view.problem.why === 'slow' ? t('try again later') : undefined }
  }
  return { edge: 'var(--link)', title: t('Uploading {name}', { name }) }
}
