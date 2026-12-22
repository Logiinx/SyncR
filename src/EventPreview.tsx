import { useEffect, useRef, useState } from 'react'
import { useLiveQuery } from 'dexie-react-hooks'
import { plural, t } from './i18n'
import { Bell, FileText, Mail, Repeat, StickyNote } from 'lucide-react'
import { db, type CalendarEvent } from './db'
import { clockTime, fullDate } from './dates'
import Window from './Window'
import CloseButton from './CloseButton'
import { alertsOf, allDayAlertText, useAllDayAlert } from './eventAlerts'
import { showAppMessage } from './appMessage'
import { gmailErrorText, useGmailAccounts } from './gmail'
import { findMail } from './mailAlerts'
import { openMail } from './mailbox'
import { useModuleOn } from './modules'
import { isPcApp } from './platform'
import { openSourceCard, openSourceNote, readSource, type SourceKind } from './remindMe'
import Spinner from './Spinner'

// A calendar event, shown big (left click on an event in the Reminders tab): the whole title
// with its line breaks, the day and time written out, the alert, the way back to what it was made
// from ("Remind me…", remindMe.ts), whether it repeats, the notes.
// Edit opens the event window (EventDialog.tsx); Delete asks first (RemindersView.tsx).
// ✕, Escape or clicking outside closes it, Enter edits.

// "At start", "10 minutes before", "1 hour before", "2 days before"; an all-day event: "On the day at
// 09:00" (allDayAlertText)
function alertText(minutes: number, allDay: boolean) {
  if (allDay) return allDayAlertText(minutes)
  if (minutes === 0) return t('At start')
  if (minutes % 1440 === 0) return plural(minutes / 1440, '{n} day before', '{n} days before')
  if (minutes % 60 === 0) return plural(minutes / 60, '{n} hour before', '{n} hours before')
  return plural(minutes, '{n} minute before', '{n} minutes before')
}

// "Tuesday 27 October 2026, 04:00" (an all-day event: without the time)
function whenText(event: CalendarEvent) {
  const day = fullDate(event.start)
  if (event.allDay) return day
  return `${day}, ${clockTime(event.start)}`
}

const SOURCES = {
  note: { icon: FileText, label: () => t('Open the note') },
  card: { icon: StickyNote, label: () => t('Open the card') },
  mail: { icon: Mail, label: () => t('Open the email') },
}

// "Open the note", for an event made with "Remind me…" on it. Not shown once it's gone (an email:
// asked from Gmail when the preview opens), nor for an email where there's no Mail tab.
function WayBack({ kind, id, onClose }: { kind: SourceKind; id: string; onClose: () => void }) {
  const mailOn = useModuleOn('mail')
  const accounts = useGmailAccounts()
  const hasMail = kind === 'mail' && mailOn && accounts.some((a) => a.enabled) && (isPcApp() || import.meta.env.DEV)
  const here = useLiveQuery(async () => {
    if (kind === 'note') return !!(await db.notes.get(id))
    if (kind === 'card') return (await db.cards.get(id))?.deleted === false
    return true
  }, [kind, id])
  const [mail, setMail] = useState<ReturnType<typeof findMail> | null>(null)
  const [mailGone, setMailGone] = useState(false)
  const [opening, setOpening] = useState(false)

  useEffect(() => {
    if (!hasMail) return
    const search = findMail(id)
    setMail(search)
    search.then((found) => setMailGone(!found), () => {}) // offline…: said on a click
  }, [hasMail, id])

  if (here === false || (kind === 'mail' && (!hasMail || mailGone))) return null

  async function open() {
    if (kind !== 'mail') {
      onClose()
      return kind === 'note' ? openSourceNote(id) : openSourceCard(id)
    }
    if (opening) return
    setOpening(true)
    try {
      // The search made on opening; if that one failed, a new one
      const found = await (mail ?? findMail(id)).catch(() => findMail(id))
      if (!found) return setMailGone(true)
      onClose()
      openMail(found)
    } catch (e) {
      setOpening(false)
      showAppMessage(t('Couldn’t open the email'), gmailErrorText(e))
    }
  }

  const { icon: Icon, label } = SOURCES[kind]
  return (
    <p className="event-preview-info">
      {opening ? <Spinner size={14} /> : <Icon size={14} />}
      <button className="text-link" onClick={open}>
        {label()}
      </button>
    </p>
  )
}

function EventPreview(props: {
  event: CalendarEvent
  onEdit: () => void
  onDelete: () => void
  onClose: () => void
}) {
  const { event, onClose } = props
  const alerts = alertsOf(event, useAllDayAlert())
  const source = readSource(event.source)
  const editRef = useRef<HTMLButtonElement>(null)

  useEffect(() => editRef.current?.focus(), []) // so Enter edits

  return (
    <Window className="dialog event-preview" label={event.title} onClose={onClose}>
      <div className="dialog-head">
        <h2 className="event-preview-title">{event.title}</h2>
        <CloseButton onClick={onClose} />
      </div>
      <p className="event-preview-when">{whenText(event)}</p>
      <p className="event-preview-info">
        <Bell size={14} />
        {alerts.length === 0 ? t('No alert') : alerts.map((minutes) => alertText(minutes, event.allDay)).join(', ')}
      </p>
      {source && <WayBack {...source} onClose={onClose} />}
      {event.seriesId && (
        <p className="event-preview-info">
          <Repeat size={14} />
          {t('Repeating event')}
        </p>
      )}
      {event.description && <p className="event-preview-notes">{event.description}</p>}
      <div className="dialog-buttons">
        <button className="danger event-delete" onClick={props.onDelete}>
          {t('Delete')}
        </button>
        <button ref={editRef} className="primary" onClick={props.onEdit}>
          {t('Edit')}
        </button>
      </div>
    </Window>
  )
}

export default EventPreview
