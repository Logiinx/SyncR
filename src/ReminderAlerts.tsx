import { useEffect, useRef, useState, type CSSProperties, type KeyboardEvent, type ReactNode } from 'react'
import { getCurrentWindow } from '@tauri-apps/api/window'
import { plural, t } from './i18n'
import { ArrowLeft, Bell, Check, ChevronDown, Clock, KeyRound, TrendingDown } from 'lucide-react'
import CardBar from './CardBar'
import { openAlertEvent, runAction, useChime, useDueReminders, type DueItem, type ReminderAction } from './dueReminders'
import { useMailAlerts, useMailCheck } from './mailAlerts'
import { useVideoAlerts } from './videoAlerts'
import { useShownVideoAlerts } from './VideoAlertCards'
import { useInstantMail } from './instantMail'
import { startMailbox } from './mailbox'
import { useModuleOn } from './modules'
import { popupMonitor, useReminderPopup } from './popupWindow'
import { useLowAlert } from './mouseBattery'
import { useFilterAlert } from './filterAlert'
import { useQueuedNote } from './queuedNote'
import { usePhonePopped } from './phoneNotices'
import { useClipNote } from './phoneClipboard'
import { useReceivedCount } from './phoneReceived'
import { formatDue } from './reminders'
import { eventColor } from './calendarEvents'
import { isPcApp } from './platform'
import { alertTime } from './eventAlerts'
import { postponeUntil, readPostpone, type PostponeRule } from './postponeTime'
import { ALL_DAY_CHOICES, backText, backWhen, postponeLabel, usePostponeChoices } from './postponeChoices'

// One due event alert: a strip in the event's color (none: the accent), time, title, note. A click on the text
// opens the event in SyncR (a price alert: its game). The card bar (CardBar.tsx): Done (solid blue),
// Postpone; a price alert on the PC: also Not cheap enough (priceWatch.ts notCheapEnough; PC only,
// user 2026-12-14: it wouldn't fit beside Wrong key on a phone, which has no tooltips), a key's also
// Wrong key (ignoreAlertKey), then a narrow key icon at the end (mockup not-cheap-enough.html C: 4
// words don't fit); Postpone unfolds
// its choices in place of the buttons (inside the card: a menu could be cut off by the pop-up's edge):
// the quick choices, then a box for a time of your own (PostponeBox).
export function ReminderCard({ item, onAction }: { item: DueItem; onAction: (action: ReminderAction) => void }) {
  const [snoozing, setSnoozing] = useState(false)
  const choices = usePostponeChoices() // loaded with the card, so Postpone opens complete
  const color = eventColor(item.colorId)
  const notCheap = item.priceAlert && isPcApp()
  return (
    <div className="reminder-alert bar-card" style={color ? ({ '--card-edge': color } as CSSProperties) : undefined}>
      <button className="reminder-alert-body" onClick={() => onAction('open')} title={t('Show in SyncR')}>
        <span className="reminder-alert-due">
          <Bell size={12} /> {formatDue(item.time, item.allDay)}
        </span>
        <span className="reminder-alert-text">{item.text}</span>
        {item.note && <span className="reminder-alert-note">{item.note}</span>}
        {item.notMoved && (
          <span className="reminder-alert-warning">{t('Postponed in SyncR only: Google Calendar couldn’t be reached.')}</span>
        )}
      </button>
      {item.elsewhere ? (
        <div className="reminder-alert-elsewhere">
          {item.elsewhere.done ? <Check size={16} /> : <Clock size={16} />}
          {item.elsewhere.text}
        </div>
      ) : snoozing ? (
        <PostponeChoices item={item} choices={choices ?? []} onPostpone={(until) => onAction(`postpone:${until}`)} onBack={() => setSnoozing(false)} />
      ) : (
        <CardBar
          buttons={[
            { label: t('Done'), icon: <Check size={15} />, filled: true, onClick: () => onAction('done') },
            { label: t('Postpone'), icon: <Clock size={15} />, after: <ChevronDown size={14} />, onClick: () => setSnoozing(true) },
            ...(notCheap
              ? [{
                  label: t('Not cheap enough'),
                  icon: <TrendingDown size={15} />,
                  title: t('Alert again only below this price'),
                  onClick: () => onAction('notcheap'),
                }]
              : []),
            ...(item.keyAlert
              ? [{
                  label: t('Wrong key'),
                  icon: <KeyRound size={15} />,
                  title: notCheap
                    ? `${t('Wrong key')}\n${t('Not a key I can use (e.g. Xbox): keep watching, skip keys at this price')}`
                    : t('Not a key I can use (e.g. Xbox): keep watching, skip keys at this price'),
                  end: notCheap ? ('icon' as const) : undefined,
                  onClick: () => onAction('wrongkey'),
                }]
              : []),
          ]}
        />
      )}
    </div>
  )
}

// Postpone's choices (mockup postpone-choices.html, A): ← and the quick choices (their tooltip says
// when the alert comes back), then the box: what's typed is read as it's typed (postponeTime.ts) and
// the line under it says when the alert comes back, or why it can't. Enter postpones, Escape goes back.
function PostponeChoices({ item, choices, onPostpone, onBack }: {
  item: DueItem
  choices: PostponeRule[] // the user's own, for timed events
  onPostpone: (until: number) => void
  onBack: () => void
}) {
  const [text, setText] = useState('')
  const field = useRef<HTMLInputElement>(null)
  const at = alertTime(item.key)
  // Opened by a click: on the PC the box takes the keyboard (the pop-up never takes it by itself),
  // with a mouse in a browser too; never on a phone (its keyboard would cover the screen)
  useEffect(() => {
    if (isPcApp()) {
      void getCurrentWindow()
        .setFocus()
        .catch(() => {})
        .finally(() => field.current?.focus())
    } else if (matchMedia('(hover: hover) and (pointer: fine)').matches) field.current?.focus()
  }, [])
  const rule = text.trim() ? readPostpone(text) : undefined
  const until = rule && postponeUntil(rule, Date.now(), at)
  const hint = !text.trim() ? null
    : until ? fillIn(t('Back {when}'), '{when}', <b>{backWhen(until)}</b>)
    : rule ? t('Not possible: already past, no such date, or over a year away')
    : t('Not understood. Try 45, 3h, 1h30, 18:30, tomorrow 9, mon 9')
  const onKey = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Escape') {
      e.stopPropagation()
      onBack()
    } else if (e.key === 'Enter' && !e.nativeEvent.isComposing && until) onPostpone(until)
  }
  return (
    <>
      <CardBar
        buttons={[
          { label: t('Back'), icon: <ArrowLeft size={15} />, end: 'back', onClick: onBack },
          ...(item.allDay ? ALL_DAY_CHOICES : choices).map((choice) => {
            const back = postponeUntil(choice, Date.now(), at)
            return { label: postponeLabel(choice), title: back ? backText(back) : undefined, onClick: () => back && onPostpone(back) }
          }),
        ]}
      />
      <div className="card-field-row">
        <input
          ref={field}
          className="card-field"
          value={text}
          placeholder={item.allDay ? t('tomorrow 18, sat 10…') : t('45, 3h, 18:30, tomorrow 9…')}
          aria-label={t('A time of your own')}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={onKey}
        />
        <button className="card-field-send" disabled={!until} onClick={() => until && onPostpone(until)}>
          {t('Postpone')}
        </button>
      </div>
      {hint && <div className={until ? 'postpone-hint' : 'postpone-hint bad'}>{hint}</div>}
    </>
  )
}

// A translated text with one {gap} filled by a part drawn differently (the bright time)
function fillIn(text: string, gap: string, part: ReactNode) {
  const [before, after = ''] = text.split(gap)
  return <>{before}{part}{after}</>
}

// The cards, with "Done all" above them when there are 2 or more
export function ReminderCards({ due, onAction }: {
  due: DueItem[]
  onAction: (item: DueItem, action: ReminderAction) => void
}) {
  const open = due.filter((item) => !item.elsewhere)
  return (
    <>
      {open.length > 1 && (
        <div className="reminder-alerts-head">
          <span>{plural(open.length, '{n} reminder', '{n} reminders')}</span>
          <button onClick={() => open.forEach((item) => onAction(item, 'done'))}>{t('Done all')}</button>
        </div>
      )}
      {due.map((item) => (
        <ReminderCard key={item.key} item={item} onAction={(action) => onAction(item, action)} />
      ))}
    </>
  )
}

// Due reminders in the main window. On the PC they go to the pop-up window instead
// (popupWindow.ts), which shows even while SyncR is hidden; the cards here are the
// fallback if the pop-up can't open. In the browser / on the phone: cards, bottom-right.
function ReminderAlerts() {
  const due = useDueReminders({ runsCheck: true })
  const mailOn = useModuleOn('mail') // turned off in Settings: no checks, no cards (modules.ts)
  useMailCheck(mailOn) // PC: new emails go to the pop-up too
  useEffect(() => (mailOn ? startMailbox() : undefined), [mailOn]) // PC: the Mail tab's list, ready before the tab opens
  useEffect(() => {
    if (!isPcApp()) return // PC: notes where the pop-ups' screens are
    popupMonitor().catch((error) => console.error(error))
    popupMonitor('phone').catch((error) => console.error(error))
  }, [])
  useInstantMail(mailOn) // PC: and within seconds, once set up (Settings → Mail)
  const mails = useMailAlerts()
  const battery = useLowAlert() // PC: the mouse battery's low warning too
  const filter = useFilterAlert() // PC: and the air purifier filter's
  const videos = useShownVideoAlerts(useVideoAlerts()) // PC: new videos of bell channels
  const queued = useQueuedNote() // PC: "Added to queue" (the link shortcut, videoPaste.ts)
  const clip = useClipNote() // PC: the phone clipboard's short line, with the phone's cards
  const received = useReceivedCount() // PC: files from the phone, with the phone's cards
  const phone = usePhonePopped().notices.length + (clip ? 1 : 0) + received // PC: the phone's notifications (phase 3)
  const popupFailed = useReminderPopup(due, mails, battery, (videos?.length ?? 0) + (queued ? 1 : 0) + (filter ? 1 : 0), phone)
  const showCards = !isPcApp() || popupFailed
  useChime(showCards ? due : undefined)

  if (!showCards || !due?.length) return null
  return (
    <div className="reminder-alerts" role="alert">
      <ReminderCards
        due={due}
        onAction={(item, action) => (action === 'open' ? openAlertEvent(item.key) : runAction(item.key, action))}
      />
    </div>
  )
}

export default ReminderAlerts
