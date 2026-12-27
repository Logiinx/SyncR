import { useEffect, useRef, useState } from 'react'
import { CalendarChevronsRight } from 'lucide-react'
import type { MenuItem } from './ContextMenu'
import type { CalendarEvent } from './db'
import { canMoveTo, daysAfter, readMove, type MoveProblem } from './moveTime'
import { clockTime, dayInWords } from './dates'
import { plural, t } from './i18n'
import { ErrorLine } from './ErrorBox'
import { fillIn } from './richText'

// "Move ›" in an event's right-click menu (RemindersView.tsx; mockup move-event.html, A): 1 day,
// 3 days or 1 week later, each with the day it lands on, then a box for a day or time of your own.

export function moveItem(event: CalendarEvent, onMove: (start: number) => void): MenuItem {
  const later = (label: string, days: number): MenuItem => {
    const start = daysAfter(event.start, days)
    const possible = canMoveTo(start, event, Date.now())
    return {
      label,
      detail: dayInWords(start, 'short'),
      detailRight: true,
      disabled: !possible,
      hint: possible ? undefined : start > Date.now() ? t('Over a year away') : t('Already past'),
      onClick: () => onMove(start),
    }
  }
  return {
    label: t('Move'),
    icon: CalendarChevronsRight,
    hint: event.seriesId ? t('Only this date, not the whole series') : undefined,
    submenu: {
      title: t('Move'),
      items: [
        later(plural(1, '{n} day later', '{n} days later'), 1),
        later(plural(3, '{n} day later', '{n} days later'), 3),
        later(plural(1, '{n} week later', '{n} weeks later'), 7),
      ],
      footer: (close) => (
        <MoveBox
          event={event}
          onMove={(start) => {
            close()
            onMove(start)
          }}
        />
      ),
    },
  }
}

// The box: read as it's typed (moveTime.ts), the line under it says where the event lands, or why
// it can't. Enter moves it.
function MoveBox({ event, onMove }: { event: CalendarEvent; onMove: (start: number) => void }) {
  const [text, setText] = useState('')
  const field = useRef<HTMLInputElement>(null)
  // Ready to type with a mouse; not on a phone (its keyboard would cover the list)
  useEffect(() => {
    if (matchMedia('(hover: hover) and (pointer: fine)').matches) field.current?.focus({ preventScroll: true })
  }, [])
  const read = text.trim() ? readMove(text, event, Date.now()) : undefined
  const start = read && 'start' in read ? read.start : undefined
  const when = start !== undefined && (event.allDay ? dayInWords(start, 'long') : `${dayInWords(start, 'long')}, ${clockTime(start)}`)
  return (
    // A right click in the box is the box's own (Paste): it doesn't close the menu
    <div className="event-move" onContextMenu={(e) => e.stopPropagation()}>
      <div className="card-field-row">
        <input
          ref={field}
          className="card-field"
          value={text}
          placeholder={event.allDay ? t('fri, 24/12, 2 weeks…') : t('fri 9, 24/12, 2 weeks…')}
          aria-label={t('A day of your own')}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.nativeEvent.isComposing && start !== undefined) onMove(start)
          }}
        />
        <button className="card-field-send" disabled={start === undefined} onClick={() => start !== undefined && onMove(start)}>
          {t('Move')}
        </button>
      </div>
      {when && <div className="postpone-hint">{fillIn(t('To {when}'), '{when}', <b>{when}</b>)}</div>}
      {read && 'problem' in read && <div className="postpone-hint"><ErrorLine>{problemText(read.problem, event.allDay)}</ErrorLine></div>}
    </div>
  )
}

function problemText(problem: MoveProblem, allDay: boolean) {
  if (problem === 'same') return t('It’s already then')
  if (problem === 'no-time') return t('An all-day event has no time: type only a day')
  if (problem === 'impossible') return t('Not possible: already past, no such date, or over a year away')
  return allDay ? t('Not understood. Try fri, 24/12, 3 days, 2 weeks') : t('Not understood. Try fri 9, 24/12, 18:30, 3 days')
}
