import type { CSSProperties } from 'react'
import { Bell, Clipboard, Fan, ListPlus, Lock, Mail, Mouse, Phone, Smartphone, Upload, Video, Download, type LucideIcon } from 'lucide-react'
import { filterText, lowText } from './BatteryCard'
import { lineTime } from './dates'
import type { DueItem } from './dueReminders'
import type { FilterAlert } from './filterAlert'
import { plural, t } from './i18n'
import type { MailAlert } from './mailAlerts'
import type { LowAlert } from './mouseBattery'
import type { ClipNote } from './phoneClipboard'
import type { PhoneNotice } from './phoneNotices'
import type { Received } from './phoneReceived'
import { sendFromPopup } from './popupWindow'
import type { QueuedNote } from './queuedNote'
import { formatDue } from './reminders'
import type { VideoAlert } from './videoAlerts'

// The pop-ups while SyncR is locked (appLock.ts; mockup lock-running.html, pop-ups A): one short line
// each, what it is and when, never a name or a word of it. Several emails, phone notifications or
// videos share one. No buttons: a click brings SyncR up, to type the PIN. The cards themselves wait
// behind (ReminderPopup.tsx) and are back once unlocked. A new kind of card gets its line here.

interface Line {
  key: string
  icon: LucideIcon
  color: string
  text: string
  time?: string
}

const newest = (times: number[]) => lineTime(Math.max(...times))

export default function LockedCards({ due = [], battery, filter, mails = [], videos = [], queued, notices, received, clip }: {
  due?: DueItem[]
  battery?: LowAlert | null
  filter?: FilterAlert | null
  mails?: MailAlert[]
  videos?: VideoAlert[]
  queued?: QueuedNote | null
  notices: PhoneNotice[]
  received: Received[]
  clip: ClipNote | null
}) {
  const calls = notices.filter((notice) => notice.call)
  const others = notices.filter((notice) => !notice.call)
  const lines: (Line | null | undefined | false)[] = [
    ...calls.map((call): Line => ({ key: call.key, icon: Phone, color: 'var(--text-green)', text: t('Incoming call') })),
    ...due.map((item): Line => ({
      key: item.key,
      icon: Bell,
      color: 'var(--text-yellow)',
      text: t('Reminder'),
      time: item.allDay ? formatDue(item.time, true) : lineTime(item.time),
    })),
    battery && { key: 'battery', icon: Mouse, color: 'var(--text-red)', text: lowText(battery), time: lineTime(battery.at) },
    filter && { key: 'filter', icon: Fan, color: 'var(--text-red)', text: filterText(filter), time: lineTime(filter.at) },
    mails.length > 0 && {
      key: 'mails',
      icon: Mail,
      color: 'var(--link)',
      text: mails.length === 1 ? t('New email') : plural(mails.length, '{n} new email', '{n} new emails'),
      time: newest(mails.map((mail) => mail.date)),
    },
    videos.length > 0 && {
      key: 'videos',
      icon: Video,
      color: 'var(--text-red)',
      text: videos.length === 1 ? t('New video') : plural(videos.length, '{n} new video', '{n} new videos'),
      time: newest(videos.map((video) => video.at)),
    },
    queued && { key: 'queued', icon: ListPlus, color: 'var(--link)', text: t('Added to queue') },
    others.length > 0 && {
      key: 'phone',
      icon: Smartphone,
      color: 'var(--text-green)',
      text: others.length === 1 ? t('Phone notification') : plural(others.length, '{n} phone notification', '{n} phone notifications'),
      time: newest(others.map((notice) => notice.time)),
    },
    received.length > 0 && {
      key: 'received',
      icon: Download,
      color: 'var(--link)',
      text: t('Files from the phone'),
      time: newest(received.map((card) => card.at)),
    },
    clip && (clip.what === 'files'
      ? { key: 'clip', icon: Upload, color: 'var(--link)', text: t('Files to the phone') }
      : { key: 'clip', icon: Clipboard, color: 'var(--link)', text: t('Phone clipboard') }),
  ]
  const shown = lines.filter((line): line is Line => !!line)
  if (!shown.length) return null
  const unlock = () => sendFromPopup({ id: '', action: 'unlock' })
  return (
    <div className="reminder-popup locked-cards" role="alert">
      {shown.map(({ key, icon: Icon, color, text, time }) => (
        <button key={key} className="reminder-alert locked-line" style={{ '--card-edge': color } as CSSProperties} onClick={unlock}>
          <Icon size={16} />
          <span className="locked-line-text">{text}</span>
          {time && <span className="mail-card-time">{time}</span>}
        </button>
      ))}
      <div className="locked-foot">
        <Lock size={12} />
        {t('SyncR is locked')}
        <button className="text-link" onClick={unlock}>
          {t('Unlock')}
        </button>
      </div>
    </div>
  )
}
