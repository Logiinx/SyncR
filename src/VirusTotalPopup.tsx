import type { CSSProperties } from 'react'
import { X } from 'lucide-react'
import CardBar, { CornerClose } from './CardBar'
import FileTitle from './FileTitle'
import { t } from './i18n'
import { CLOSE_SIDES, DragRow } from './MailDrag'
import { formatDue } from './reminders'
import { checkedBy, outcome, TONE_COLORS, uploadingText, verdict } from './virustotalAnswer'
import { cancelVirusTotalUpload, closeVirusTotalCard, openVirusTotalCard, virusTotalFadeKey, type VirusTotalCard } from './virustotalCards'
import VirusTotalLogo from './VirusTotalLogo'
import VirusTotalShield from './VirusTotalShield'

// VirusTotal's cards in the desktop pop-up, after the low-level warnings (virustotalCards.ts; mockup
// virustotal-files.html, 2A). The file is the title. A result: the answer in its color with its shield,
// what was found in red, and the corner ✕. An upload whose window was closed: how far it is, and Cancel.
// A click brings the window back; dragged aside, an upload goes on.
export const VirusTotalCards = ({ cards, fading }: { cards: VirusTotalCard[]; fading: Set<string> }) =>
  cards.map((card) => <OneCard key={card.id} card={card} fading={fading.has(virusTotalFadeKey(card.id))} />)

function OneCard({ card, fading }: { card: VirusTotalCard; fading: boolean }) {
  const result = outcome(card.view)
  const more = moreText(card)
  const uploading = card.view.at === 'uploading' ? card.view : null
  return (
    <DragRow className="drag-card" sides={CLOSE_SIDES} unread={false} leaves={() => true} onDrag={() => closeVirusTotalCard(card.id)}>
      <div className={`reminder-alert bar-card${uploading ? ' virustotal-upload' : ' corner-card'}${fading ? ' fading' : ''}`} style={{ '--card-edge': result ? TONE_COLORS[result.tone] : 'var(--link)' } as CSSProperties}>
        <button className="reminder-alert-body" onClick={() => openVirusTotalCard(card.id)} title={uploading ? t('Show its window') : t('Show the result')}>
          <span className="reminder-alert-due">
            {/* i18n-ok: its name */}
            <VirusTotalLogo size={12} /> {formatDue(card.at)} · VirusTotal
          </span>
          <span className="reminder-alert-text"><FileTitle name={card.name} /></span>
          {result && (
            <span className="virustotal-answer" style={{ color: TONE_COLORS[result.tone] }}>
              <VirusTotalShield tone={result.tone} size={15} /> <span>{result.title}</span>
            </span>
          )}
          {result?.threat && <span className="virustotal-threat">{result.threat}</span>}
          {more && <span className="reminder-alert-note">{more}</span>}
          {uploading && (
            <>
              <span className="reminder-alert-note virustotal-part">{uploadingText(uploading.part)}</span>
              <span className="phone-send-bar">
                <i style={{ width: `${uploading.part * 100}%` }} />
              </span>
            </>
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

// The dim line under the answer
function moreText({ view }: VirusTotalCard) {
  if (view.at === 'answer' && view.answer.kind === 'known' && verdict(view.answer) === 'clean') return checkedBy(view.answer)
  return view.at === 'problem' && view.problem.why === 'slow' ? t('Try again later') : null
}
