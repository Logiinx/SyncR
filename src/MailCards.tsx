import { useRef, type CSSProperties } from 'react'
import { plural, t } from './i18n'
import { Check, Mail, Trash2 } from 'lucide-react'
import { loadAccounts } from './gmail'
import type { MailAction, MailAlert } from './mailAlerts'
import { DragRow, type DragAction } from './MailDrag'
import { useMailCode } from './mailCode'
import { CodeIcon, CodeLine } from './MailCodeLine'
import { COPIED_MS } from './useCopy'
import { lineTime } from './dates'
import { formatDue } from './reminders'
import Spinner from './Spinner'
import CardBar, { LineButtons, type BarButton } from './CardBar'
import { SpecialIcon } from './tabIcons'

// New emails in the desktop pop-up, below the reminders (mockup H, mail-popup-cards.html): a
// line in the account's color, the sender's first letter in a circle of that color, sender +
// when, the account (dot + address), the subject (bold until opened), 2 lines of the text. A
// click on the text opens the mail to read in the pop-up (MailReader.tsx). A flat bar of
// buttons at the bottom (MailBar). A spinner before the time while a clicked mail is still
// loading. Dragged left or right: the actions chosen in Settings → Alerts (MailDrag.tsx); each
// one takes the card away, like its buttons. Only the newest email gets a card; the older ones
// are one-line rows below it (MailRow). A sign-in code in the email: its Copy line above the buttons
// (MailCodeLine.tsx), an icon on a row; once copied, the email counts as read and its card goes.

// What a drag does to an email in the pop-up (card or row)
const dragAction = (alert: MailAlert, action: DragAction): MailAction =>
  action === 'archive' ? 'mail-archive' : action === 'trash' ? 'mail-delete' : alert.opened ? 'mail-unread' : 'mail-read'

function MailCard({ alert, fading, loading, single, onAction, onCopied, onRead }: {
  alert: MailAlert
  fading: boolean // fading out by itself (ReminderPopup.tsx)
  single: boolean // the only email: up to 4 lines of its text instead of 2 (mockup G)
  loading: boolean
  onAction: (action: MailAction) => void
  onCopied: () => void // its code was copied
  onRead: () => void
}) {
  const color = accountColor(alert.account) ?? 'var(--link)'
  const code = useMailCode(alert)
  return (
    <DragRow
      className="drag-card"
      unread={!alert.opened}
      leaves={() => true}
      onDrag={(action) => onAction(dragAction(alert, action))}
    >
      <div
        className={`reminder-alert bar-card mail-card${alert.opened ? ' opened' : ''}${single ? ' single' : ''}${fading ? ' fading' : ''}`}
        style={{ '--card-edge': color, '--account': color } as CSSProperties}
      >
        <button className="reminder-alert-body" onClick={onRead} title={t('Read')}>
          <span className="mail-card-top">
            <span className="mail-letter">{firstLetter(alert.from)}</span>
            <span className="mail-card-who">
              <span className="mail-card-line">
                <span className="mail-card-from">{alert.from}</span>
                <span className="mail-card-time">
                  {loading && <Spinner size={12} />}
                  {formatDue(alert.date)}
                </span>
              </span>
              <span className="mail-card-account">
                <span className="mail-dot" />
                <span className="mail-alert-account">{alert.account}</span>
              </span>
            </span>
          </span>
          <span className="mail-card-subject">{alert.subject}</span>
          {alert.snippet && <span className="reminder-alert-note">{alert.snippet}</span>}
        </button>
        {code && <CodeLine code={code} onCopied={onCopied} />}
        <MailBar opened={alert.opened} onAction={onAction} />
      </div>
    </DragRow>
  )
}

// The first letter or digit of a name, in a round or square badge ("?" when there's none): an
// email's sender, a phone notification's app or contact, a phone app without an icon
export function firstLetter(from: string) {
  return [...from].find((c) => /[\p{L}\p{N}]/u.test(c))?.toUpperCase() ?? '?'
}

// An older email, as one line below the newest one's card (mockup H, from D): the sender's
// letter (small), sender (bold until opened), subject, when, then the card's 3 actions as icons.
// The account only by its color (line + letter). A click on the line opens it, like a card.
function MailRow({ alert, fading, loading, onAction, onCopied, onRead }: {
  alert: MailAlert
  fading: boolean
  loading: boolean
  onAction: (action: MailAction) => void
  onCopied: () => void // its code was copied
  onRead: () => void
}) {
  const color = accountColor(alert.account) ?? 'var(--link)'
  const code = useMailCode(alert)
  return (
    <DragRow
      className="drag-card"
      unread={!alert.opened}
      leaves={() => true}
      onDrag={(action) => onAction(dragAction(alert, action))}
    >
      <div
        className={`reminder-alert card-line${alert.opened ? ' opened' : ''}${fading ? ' fading' : ''}`}
        style={{ '--card-edge': color, '--account': color } as CSSProperties}
      >
        <button className="card-line-body" onClick={onRead} title={t('Read')}>
          <span className="mail-letter">{firstLetter(alert.from)}</span>
          <span className="card-line-name">{alert.from}</span>
          <span className="card-line-text">{alert.subject}</span>
          <span className="mail-card-time">
            {loading && <Spinner size={12} />}
            {lineTime(alert.date)}
          </span>
        </button>
        {code && <CodeIcon code={code} onCopied={onCopied} />}
        <LineButtons buttons={mailButtons(alert.opened, onAction)} />
      </div>
    </DragRow>
  )
}

// A card's 3 actions, also the icons of a row: a new mail: ✓ Mark as read (blue) · Keep unread ·
// trash; one already opened (so read): ✓ Done · Mark as unread · trash (to Gmail's Trash, no
// question, like the Mail tab's menu)
function mailButtons(opened: boolean | undefined, onAction: (action: MailAction) => void): BarButton[] {
  return [
    { label: opened ? t('Done') : t('Mark as read'), icon: <Check size={15} />, primary: true, onClick: () => onAction(opened ? 'mail-close' : 'mail-read') },
    { label: opened ? t('Mark as unread') : t('Keep unread'), icon: <Mail size={15} />, onClick: () => onAction(opened ? 'mail-unread' : 'mail-keep') },
    { label: t('Delete'), icon: <Trash2 size={15} />, end: 'delete', onClick: () => onAction('mail-delete') },
  ]
}

// A mail card's buttons as one flat bar across its bottom (CardBar), the trash alone at the end.
// Also under the mail in the reader (MailReader.tsx), pop-up and Mail tab
export function MailBar({ opened, onAction }: { opened?: boolean; onAction: (action: MailAction) => void }) {
  return (
    <CardBar buttons={mailButtons(opened, onAction)} />
  )
}

// A mail's top line in the reader: when it came + which account
export function MailWhen({ alert }: { alert: Pick<MailAlert, 'date' | 'account'> }) {
  return (
    <span className="reminder-alert-due">
      <Mail size={12} /> {formatDue(alert.date)} · <span className="mail-alert-account" title={alert.account}>{alert.account}</span>
    </span>
  )
}

// The account's color (Settings → Gmail), else the accent blue
export function accountColor(email: string) {
  const color = loadAccounts().find((a) => a.email === email)?.color
  return color ? `var(--text-${color})` : undefined
}

// The newest email's card, the older ones as rows below it (when the card goes, the next one
// becomes the card), under a "✉ N new emails" line (the Mail tab's icon and color, so it isn't
// taken for the phone's block below), its "Mark all read" from 2 emails (mockup popup-shared-look B2)
export function MailCards({ alerts, fading, loadingKey = null, onAction, onRead }: {
  alerts: MailAlert[]
  fading: Set<string> // keys of cards fading out by themselves
  loadingKey?: string | null // the card whose mail is loading to be read
  onAction: (alert: MailAlert, action: MailAction) => void
  onRead: (alert: MailAlert) => void
}) {
  const latest = useRef(alerts)
  latest.current = alerts
  // Emails whose code was just copied: read once "Copied" has shown, unless opened meanwhile.
  // Goes on if the cards leave the screen (another email opened to read).
  const copied = useRef(new Map<string, number>())
  const stopCopied = (key: string) => window.clearTimeout(copied.current.get(key))
  function onCopied({ key }: MailAlert) {
    stopCopied(key)
    copied.current.set(key, window.setTimeout(() => {
      copied.current.delete(key)
      const alert = latest.current.find((other) => other.key === key)
      if (alert) onAction(alert, alert.opened ? 'mail-close' : 'mail-read')
    }, COPIED_MS))
  }
  if (alerts.length === 0) return null
  const all = (action: MailAction) => alerts.forEach((alert) => onAction(alert, action))
  return (
    <>
      <div className="reminder-alerts-head">
        <span className="alerts-head-title">
          <SpecialIcon kind="mail" size={13} />
          {plural(alerts.length, '{n} new email', '{n} new emails')}
        </span>
        {alerts.length > 1 && <button onClick={() => all('mail-read')}>{t('Mark all read')}</button>}
      </div>
      {alerts.map((alert, i) => {
        const props = {
          alert,
          fading: fading.has(alert.key),
          loading: alert.key === loadingKey,
          onAction: (action: MailAction) => onAction(alert, action),
          onCopied: () => onCopied(alert),
          onRead: () => {
            stopCopied(alert.key)
            onRead(alert)
          },
        }
        return i === 0 ? <MailCard key={alert.key} {...props} single={alerts.length === 1} /> : <MailRow key={alert.key} {...props} />
      })}
    </>
  )
}
