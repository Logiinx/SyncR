import { useEffect, useRef, useState } from 'react'
import { decimal, t, textKey, type TextKey } from './i18n'
import type { CalendarEvent } from './db'
import Window from './Window'
import { showAppMessage } from './appMessage'
import {
  createEvent,
  newEventId,
  loadSeriesRepeat,
  updateEvent,
  updateSeries,
  type Repeat,
  type RepeatEnd,
  type SeriesRepeat,
} from './calendarEvents'
import SubmitButton from './SubmitButton'
import ErrorBox, { FieldError } from './ErrorBox'
import { calendarErrorText } from './google'

// Add (event = null) or edit an event of the main Google Calendar (calendarEvents.ts). For a
// repeating event, only this date changes, unless "All events in the series" is ticked.
// The title is the main thing (it's what the phone's notification shows), then the date and
// time, the alert and (new events) how it repeats and when that ends (never, on a last date, or
// after a number of times: a row under Repeat, shown while it repeats). Notes are optional, hidden behind
// "Add notes". No end time: new events last 15 minutes, edits keep the length.
// Saving and deleting need internet: the window stays open with the error if they fail.
// The title can have several lines (Google keeps them); its box grows with it. PC: Enter in the
// title saves, Shift+Enter starts a new line. Phone (touch screen, no Shift): Enter starts a new
// line, the Add/Save button saves. Escape cancels.

const ALERTS: [number | null, TextKey][] = [
  [0, textKey('At start')],
  [5, textKey('5 minutes before')],
  [10, textKey('10 minutes before')],
  [30, textKey('30 minutes before')],
  [60, textKey('1 hour before')],
  [1440, textKey('1 day before')],
  [null, textKey('No alert')],
]

const REPEATS: [Repeat, TextKey][] = [
  ['none', textKey('Doesn’t repeat')],
  ['DAILY', textKey('Every day')],
  ['WEEKLY', textKey('Every week')],
  ['MONTHLY', textKey('Every month')],
  ['YEARLY', textKey('Every year')],
]

const ENDS: [RepeatEnd['kind'], TextKey][] = [
  ['never', textKey('Never')],
  ['until', textKey('On a date')],
  ['count', textKey('After … times')],
]

// <input type="datetime-local"> works with local time as "2026-10-15T18:00"
function toInputValue(time: number) {
  const date = new Date(time)
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`
}

// The day only ("2026-10-15"), for an all-day event
const toDayValue = (time: number) => toInputValue(time).slice(0, 10)

// A phone or tablet: Enter in the title starts a new line instead of saving
const touchScreen = matchMedia('(pointer: coarse)').matches

// New events start at the next full hour
function nextFullHour() {
  const date = new Date()
  date.setHours(date.getHours() + 1, 0, 0, 0)
  return date.getTime()
}

// A new event added on a day of the month grid: today at the next full hour (the last minute of
// the day in its last hour, so it stays on the day clicked), later days at 09:00
export function startOnDay(day: Date) {
  const today = new Date()
  if (day.toDateString() !== today.toDateString()) return new Date(day.getFullYear(), day.getMonth(), day.getDate(), 9).getTime()
  return today.getHours() === 23 ? new Date(day.getFullYear(), day.getMonth(), day.getDate(), 23, 59).getTime() : nextFullHour()
}

// The event's alert as one of the choices: its single alert, none, or 'keep' when it has
// several (or one that isn't in the list): then the choice "Keep current alerts" shows
function alertChoice(event: CalendarEvent | null): number | null | 'keep' {
  if (!event) return 0 // new events: at start (the user's habit)
  if (event.alerts.length === 0) return null
  if (event.alerts.length === 1 && ALERTS.some(([minutes]) => minutes === event.alerts[0])) return event.alerts[0]
  return 'keep'
}

function EventDialog(props: {
  event: CalendarEvent | null
  start?: number // a new event's start (default: the next full hour)
  title?: string // a new event's title, still to be changed if wanted ("Remind me…", remindMe.ts)
  source?: string // what a new event leads back to (CalendarEvent.source)
  onDelete?: (event: CalendarEvent) => void // needed to edit an event
  onClose: () => void
}) {
  const { event, onClose } = props
  const allDay = event?.allDay ?? false // older all-day events stay all-day: date only, alerts kept
  const [title, setTitle] = useState(event?.title ?? props.title ?? '')
  const [firstWhen] = useState(() => (allDay ? toDayValue(event!.start) : toInputValue(event?.start ?? props.start ?? nextFullHour())))
  const [when, setWhen] = useState(firstWhen)
  const [alert, setAlert] = useState(() => alertChoice(event))
  const [newId] = useState(newEventId) // a new event's, the same if Add is tried again
  const [repeat, setRepeat] = useState<Repeat | SeriesRepeat>('none')
  // A repeating event: "All events in the series" ticked, and how the series repeats (loaded from
  // Google when ticked; null until then)
  const [wholeSeries, setWholeSeries] = useState(false)
  const [seriesRule, setSeriesRule] = useState<SeriesRepeat | null>(null)
  // When the repeat ends. The last date and the number of times are kept apart, so switching
  // between them doesn't lose what was typed.
  const [endKind, setEndKind] = useState<RepeatEnd['kind']>('never')
  const [lastDay, setLastDay] = useState('')
  const [times, setTimes] = useState('10')
  // At most 999 times, or more when the series loaded from Google already repeats more
  const [maxTimes, setMaxTimes] = useState(999)
  const [description, setDescription] = useState(event?.description ?? '')
  const [showNotes, setShowNotes] = useState(!!event?.description)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<{ title: string; text: string; details: string } | null>(null)
  const titleRef = useRef<HTMLTextAreaElement>(null)

  // False once closed (Escape while saving): the end of the save must not close the next window
  const isOpen = useRef(true)
  useEffect(() => {
    isOpen.current = true
    return () => {
      isOpen.current = false
    }
  }, [])

  useEffect(() => titleRef.current?.focus(), [])

  // The title box grows with its text (one line when empty)
  useEffect(() => {
    const box = titleRef.current
    if (!box) return
    box.style.height = 'auto'
    box.style.height = `${box.scrollHeight + 2}px` // + the border
  }, [title])

  // Parsed as local time; NaN when the field is empty. "2026-10-15" alone would be read as UTC.
  // Left as it was: the event's own start (the field has no seconds, and 02:30 comes twice on the
  // night the clocks go back)
  const start = event && when === firstWhen ? event.start : new Date(allDay ? `${when}T00:00` : when).getTime()
  const loadingSeries = wholeSeries && seriesRule === null
  const repeats = (!event || wholeSeries) && !loadingSeries && repeat !== 'none'
  const showEnd = repeats && repeat !== 'custom' // a custom rule keeps its own end
  const count = Number(times)
  const end: RepeatEnd | null = !showEnd || endKind === 'never'
    ? { kind: 'never' }
    : endKind === 'until'
      ? (lastDay ? { kind: 'until', day: lastDay } : null)
      : (Number.isInteger(count) && count >= 1 && count <= maxTimes ? { kind: 'count', count } : null)
  // A new event can't end before it starts. A series may: its first date is earlier than this one.
  const endsTooSoon = !event && end?.kind === 'until' && !Number.isNaN(start) && end.day < toDayValue(start)
  const badTimes = showEnd && endKind === 'count' && end === null
  const canSave = title.trim() !== '' && !Number.isNaN(start) && !saving && !loadingSeries && end !== null && !endsTooSoon

  // In plain words, Google's own ones on hover (like the Reminders tab)
  function failed(title: string, e: unknown) {
    setError({ title, text: calendarErrorText(e), details: e instanceof Error ? e.message : String(e) })
  }

  function toggleSeries(on: boolean) {
    setWholeSeries(on)
    if (!on || seriesRule !== null || !event) return
    setError(null)
    loadSeriesRepeat(event)
      .then(({ repeat: rule, end: ruleEnd }) => {
        setSeriesRule(rule)
        setRepeat(rule)
        setEndKind(ruleEnd.kind)
        if (ruleEnd.kind === 'until') setLastDay(ruleEnd.day)
        if (ruleEnd.kind === 'count') {
          setTimes(String(ruleEnd.count))
          setMaxTimes(Math.max(999, ruleEnd.count))
        }
      })
      .catch((e) => {
        failed(t('Couldn’t load the series'), e)
        setWholeSeries(false)
      })
  }

  async function save() {
    if (!canSave) return
    setSaving(true)
    setError(null)
    // An alert left as it was isn't sent: it would replace the event's own ones (emails, the calendar's default)
    const keepAlert = allDay || (event !== null && alert === alertChoice(event))
    const fields = { title: title.trim(), description: description.trim(), start, alert: keepAlert ? ('keep' as const) : alert }
    try {
      if (event && wholeSeries) await updateSeries(event, fields, repeat as SeriesRepeat, end!)
      else if (event) await updateEvent(event, fields)
      else await createEvent(newId, fields, repeat as Repeat, end!, props.source)
      if (isOpen.current) onClose()
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e)
      if (!isOpen.current) return showAppMessage(t('Couldn’t save the event'), message)
      failed(t('Couldn’t save the event'), e)
      setSaving(false)
    }
  }

  return (
    <Window
      className="dialog reminder-dialog event-dialog"
      label={event ? t('Edit event') : t('New event')}
      onClose={onClose}
      onKeyDown={(e) => {
        if (e.key === 'Enter' && e.target === titleRef.current && !e.shiftKey && !touchScreen) {
          e.preventDefault() // no new line
          save()
        }
      }}
    >
      <h2>{event ? t('Edit event') : t('New event')}</h2>
      <textarea
        ref={titleRef}
        className="event-title"
        rows={1}
        value={title}
        placeholder={t('Title')}
        onChange={(e) => setTitle(e.target.value)}
      />
      <input type={allDay ? 'date' : 'datetime-local'} value={when} onChange={(e) => setWhen(e.target.value)} />
      <div className="event-options">
        {!allDay && (
          <label>
            <span>{t('Alert')}</span>
            <select
              value={alert === null ? 'none' : String(alert)}
              onChange={(e) => setAlert(e.target.value === 'none' ? null : e.target.value === 'keep' ? 'keep' : Number(e.target.value))}
            >
              {alertChoice(event) === 'keep' && <option value="keep">{t('Keep current alerts')}</option>}
              {ALERTS.map(([minutes, label]) => (
                <option key={label} value={minutes === null ? 'none' : String(minutes)}>
                  {t(label)}
                </option>
              ))}
            </select>
          </label>
        )}
        {/* New events, or all events of a series (no textKey("Doesn't repeat") there: to end a series,
            delete it). A rule SyncR can't show is kept as it is ("Custom") */}
        {(!event || wholeSeries) && (
          <label>
            <span>{t('Repeat')}</span>
            <select
              value={loadingSeries ? 'loading' : repeat}
              disabled={loadingSeries}
              onChange={(e) => setRepeat(e.target.value as Repeat | SeriesRepeat)}
            >
              {loadingSeries && <option value="loading">{t('Loading…')}</option>}
              {seriesRule === 'custom' && <option value="custom">{t('Custom (kept as is)')}</option>}
              {REPEATS.filter(([value]) => !event || value !== 'none').map(([value, label]) => (
                <option key={value} value={value}>
                  {t(label)}
                </option>
              ))}
            </select>
          </label>
        )}
      </div>
      {showEnd && (
        <div className="event-options">
          <label>
            <span>{t('Ends')}</span>
            <select value={endKind} onChange={(e) => setEndKind(e.target.value as RepeatEnd['kind'])}>
              {ENDS.map(([value, label]) => (
                <option key={value} value={value}>
                  {t(label)}
                </option>
              ))}
            </select>
          </label>
          {endKind === 'until' ? (
            <label>
              <span>{t('Last date')}</span>
              <input type="date" value={lastDay} aria-invalid={endsTooSoon || undefined} onChange={(e) => setLastDay(e.target.value)} />
              {endsTooSoon && <FieldError>{t('Before the start date')}</FieldError>}
            </label>
          ) : endKind === 'count' ? (
            <label>
              <span>{t('Number of times')}</span>
              <input type="number" min={1} max={maxTimes} value={times} aria-invalid={badTimes || undefined} onChange={(e) => setTimes(e.target.value)} />
              {badTimes && <FieldError>{t('A whole number from 1 to {max}', { max: decimal(maxTimes, 0) })}</FieldError>}
            </label>
          ) : (
            <span className="event-option-gap" />
          )}
        </div>
      )}
      {event?.seriesId && (
        <label className="dialog-check">
          <input type="checkbox" checked={wholeSeries} onChange={(e) => toggleSeries(e.target.checked)} />
          {t('All events in the series')}
        </label>
      )}
      {showNotes ? (
        <textarea value={description} placeholder={t('Notes')} rows={3} onChange={(e) => setDescription(e.target.value)} />
      ) : (
        <button className="event-add-notes" onClick={() => setShowNotes(true)}>
          {t('+ Add notes')}
        </button>
      )}
      {error && <ErrorBox title={error.title} detail={error.text} tooltip={error.details} />}
      <div className="dialog-buttons">
        {event && (
          <button className="danger event-delete" disabled={saving} onClick={() => props.onDelete?.(event)}>
            {t('Delete')}
          </button>
        )}
        <button onClick={onClose}>{t('Cancel')}</button>
        <SubmitButton busy={saving} disabled={!canSave} label={event ? t('Save') : t('Add')} onClick={save} />
      </div>
    </Window>
  )
}

export default EventDialog
