import { useEffect, type CSSProperties } from 'react'
import { useLiveQuery } from 'dexie-react-hooks'
import { Check, List, ListPlus, ListStart, Play, Undo2, X } from 'lucide-react'
import CardBar, { CornerClose, LineButtons, type BarButton } from './CardBar'
import CardStack, { olderClass } from './CardStack'
import CardTop from './CardTop'
import { lineTime } from './dates'
import { CLOSE_SIDES, DragRow } from './MailDrag'
import { useCardPieces } from './videoCards'
import { VideoCardContent } from './VideoHoverCard'
import { db, type VideoRow } from './db'
import { t } from './i18n'
import { QUEUED_FADE_SECONDS, type QueuedNote } from './queuedNote'
import { usePopupCardSize, type VideoAlert } from './videoAlerts'
import VideoLogo, { SmallPicture } from './VideoLogo'
import { videoClock } from './videoPositions'
import { shortTitle } from './videoShortTitle'
import { betterTitles, checkTitles, useDeArrow, withBetterTitle } from './videoTitles'

// New videos of bell channels in the desktop pop-up (videoAlerts.ts), below the emails. The same
// card as an email's, with a strip in the site's color, in one of two sizes (Video settings):
// Large = VideoCardContent (VideoHoverCard.tsx: big picture, whole title, channel, day, and views
// and likes unless the hover cards' checkbox is off); Compact = the notifications' top (CardTop.tsx):
// a small picture with its length, the title, when it was found, the site's icon and the channel. A click on it plays it
// (SyncR's player); its buttons at the bottom (CardBar, like the emails'): ▶ Watch · Add to queue; ✕
// in the corner, on a Large card's picture (the card goes, the video stays in To watch). Like the emails (mockup A + B, video-popup-cards.html), only
// the newest video gets the card; older ones are one-line rows below it (VideoRow,
// CardStack.tsx), under "N older · Show in the Video tab". They fade like emails (ReminderPopup.tsx); dragged
// aside (cards and rows, and "Added to queue") = Close, like the emails' drag (MailDrag.tsx).

// A card's key among the pop-up's fading cards (ReminderPopup.tsx)
export const videoFadeKey = (id: string) => `video:${id}` // i18n-ok

// play · queue: Add to queue · close: ✕ or faded · open-tab: the button over the older ones (all of them go)
export type VideoAlertAction = 'video-play' | 'video-queue' | 'video-close' | 'video-open-tab'

interface Shown {
  alert: VideoAlert
  video: VideoRow & { originalTitle?: string }
  channel: string
  channelIcon: string | null
}

// The cards' videos, read from the database (the alerts only hold ids); one that's gone isn't shown
// (with DeArrow's better title, asked here too: a new video may have one already)
export function useShownVideoAlerts(alerts: VideoAlert[]) {
  const deArrow = useDeArrow()
  const shown = useLiveQuery(async () => {
    const [videos, follows, better] = await Promise.all([db.videos.bulkGet(alerts.map((alert) => alert.id)), db.videoFollows.toArray(), betterTitles()])
    return alerts.flatMap((alert, i): Shown[] => {
      const video = videos[i]
      const follow = video && follows.find((other) => !other.deleted && other.platform === video.platform && other.channelId === video.channelId)
      return video && follow ? [{ alert, video: withBetterTitle(video, better), channel: follow.name, channelIcon: follow.icon }] : []
    })
  }, [alerts, deArrow])
  useEffect(() => {
    if (shown?.length && deArrow) void checkTitles(shown.map(({ video }) => ({ ...video, title: video.originalTitle ?? video.title })))
  }, [shown, deArrow])
  return shown
}

function VideoCard({ shown: { alert, video, channel, channelIcon }, large, fading, onAction }: {
  shown: Shown
  large: boolean
  fading: boolean
  onAction: (action: VideoAlertAction) => void
}) {
  const shows = useCardPieces()
  return (
    <DragRow className="drag-card" sides={CLOSE_SIDES} unread={false} leaves={() => true} onDrag={() => onAction('video-close')}>
      <div className={`reminder-alert bar-card${fading ? ' fading' : ''}`} style={{ '--card-edge': `var(--${video.platform})` } as CSSProperties}>
        {large ? (
          <button className="reminder-alert-body video-card video-alert-large" onClick={() => onAction('video-play')} title={t('Watch')}>
            <VideoCardContent video={{ ...video, channel, channelIcon }} withStats={shows('videoStats')} />
          </button>
        ) : (
          <button className="reminder-alert-body" onClick={() => onAction('video-play')} title={t('Watch')}>
            <CardTop
              picture={
                <span className="card-video">
                  <SmallPicture className="video-alert-thumb" thumbnail={video.thumbnail} channelIcon={channelIcon} platform={video.platform} />
                  {video.duration > 0 && <span className="video-duration">{videoClock(video.duration)}</span>}
                </span>
              }
              name={shortTitle(video)}
              title={video.title}
              time={lineTime(alert.at)}
              from={<><VideoLogo platform={video.platform} size={12} /><span className="mail-alert-account" title={channel}>{channel}</span></>}
            />
          </button>
        )}
        <CardBar buttons={videoButtons(onAction)} />
        <CornerClose button={closeButton(onAction)} />
      </div>
    </DragRow>
  )
}

// A new video's actions: the card's buttons and its corner ✕, also the icons of a row
const videoButtons = (onAction: (action: VideoAlertAction) => void): BarButton[] => [
  { label: t('Watch'), icon: <Play size={15} />, primary: true, onClick: () => onAction('video-play') },
  { label: t('Add to queue'), icon: <ListPlus size={15} />, onClick: () => onAction('video-queue') },
]
const closeButton = (onAction: (action: VideoAlertAction) => void): BarButton => ({ label: t('Close'), icon: <X size={15} />, onClick: () => onAction('video-close') })

// An older video, as one line in the newest one's card (like an email's row): a small picture, the
// channel (semi-bold), the title (dim), then the card's 3 actions as icons. A click on the line plays
// it, like the card.
function VideoRow({ shown: { video, channel, channelIcon }, fading, onAction }: {
  shown: Shown
  fading: boolean
  onAction: (action: VideoAlertAction) => void
}) {
  return (
    <DragRow className={olderClass(1)} sides={CLOSE_SIDES} unread={false} leaves={() => true} onDrag={() => onAction('video-close')}>
      <div className={`reminder-alert card-line${fading ? ' fading' : ''}`} style={{ '--card-edge': `var(--${video.platform})` } as CSSProperties}>
        <button className="card-line-body" onClick={() => onAction('video-play')} title={t('Watch')}>
          <SmallPicture className="video-line-thumb" thumbnail={video.thumbnail} channelIcon={channelIcon} platform={video.platform} />
          <span className="card-line-name" title={channel}>{channel}</span>
          <span className="card-line-text" title={video.title}>{shortTitle(video)}</span>
        </button>
        <LineButtons buttons={[...videoButtons(onAction), closeButton(onAction)]} />
      </div>
    </DragRow>
  )
}

export function VideoCards({ shown, fading, onAction }: {
  shown: Shown[]
  fading: Set<string> // keys of cards fading out by themselves (videoFadeKey)
  onAction: (alert: VideoAlert, action: VideoAlertAction) => void
}) {
  const size = usePopupCardSize()
  const large = size === 'large'
  if (!shown.length) return null
  return (
    <CardStack
      label={t('Show in the Video tab')}
      onAll={() => shown.forEach((item) => onAction(item.alert, 'video-open-tab'))}
      items={shown.map((item, i) => {
        const props = { shown: item, fading: fading.has(videoFadeKey(item.alert.id)), onAction: (action: VideoAlertAction) => onAction(item.alert, action) }
        return i === 0 ? <VideoCard key={item.alert.id} {...props} large={large} /> : <VideoRow key={item.alert.id} {...props} />
      })}
    />
  )
}

// "Added to queue" (queuedNote.ts): a copied video the link shortcut sent to the Queue. A
// confirmation, not an alert: a bigger picture, the message as the name, in green with a ✓ (added) or
// blue with a list (already there), also the strip; then the title, the channel and the length (user,
// 2026-12-31, mockup notifications.html, 3B). A click on it shows the Queue; Watch now
// plays it; Undo takes it back (user, 2027-01-01), or Show the Queue when it was there already; the corner ✕ or after a few seconds it goes (ReminderPopup.tsx). A line at the bottom counts those seconds down; full
// while the mouse is over the pop-up (the count starts again after).
export function QueuedCard({ note, fading, paused, onOpen, onWatch, onUndo, onClose }: {
  note: QueuedNote
  fading: boolean
  paused: boolean
  onOpen: () => void
  onWatch: () => void
  onUndo: () => void
  onClose: () => void
}) {
  const { video } = note
  const color = note.already ? 'var(--text-blue)' : 'var(--text-green)'
  return (
    <DragRow className="drag-card" sides={CLOSE_SIDES} unread={false} leaves={() => true} onDrag={() => onClose()}>
      <div
        className={`reminder-alert bar-card queued-card${fading ? ' fading' : ''}`}
        style={{ '--card-edge': color, '--queued-color': color, '--countdown': `${QUEUED_FADE_SECONDS}s` } as CSSProperties}
      >
        <button className="reminder-alert-body" onClick={onOpen} title={t('Show the Queue')}>
          <CardTop
            picture={
              <span className="card-video big">
                <SmallPicture className="video-alert-thumb" thumbnail={video.thumbnail} channelIcon={note.channelIcon} platform={video.platform} />
                <span className="queued-badge">{note.already ? <List size={12} strokeWidth={3} /> : <Check size={12} strokeWidth={3.5} />}</span>
              </span>
            }
            name={<span className="queued-heading">{note.already ? t('Already in the Queue') : t('Added to queue')}</span>}
          >
            <span className="card-text queued-title" title={video.title}>{shortTitle(video)}</span>
            <span className="card-from">
              <VideoLogo platform={video.platform} size={12} />
              <span className="mail-alert-account" title={note.channel}>{note.channel}</span>
              {video.duration > 0 && <span className="queued-length">· {videoClock(video.duration)}</span>}
            </span>
          </CardTop>
        </button>
        <CardBar
          buttons={[
            { label: t('Watch now'), icon: <Play size={15} />, primary: true, onClick: onWatch },
            note.already
              ? { label: t('Show the Queue'), icon: <ListStart size={15} />, onClick: onOpen }
              : { label: t('Undo'), icon: <Undo2 size={15} />, onClick: onUndo },
          ]}
        />
        <CornerClose button={{ label: t('Close'), icon: <X size={15} />, onClick: onClose }} />
        {/* A new card or the end of a pause starts the count again */}
        <span key={`${note.at}${paused}`} className={`queued-countdown${paused ? ' paused' : ''}`} />
      </div>
    </DragRow>
  )
}
