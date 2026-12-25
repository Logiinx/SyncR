import { useLayoutEffect, useRef, type CSSProperties, type MouseEvent as ReactMouseEvent, type PointerEvent as ReactPointerEvent, type ReactNode, type RefObject } from 'react'
import { Eye, ThumbsUp, type LucideIcon } from 'lucide-react'
import { currentZoom } from './appearance'
import { ageText, clockTime, fullDate } from './dates'
import { compactNumber, plural, t, type TextKey } from './i18n'
import type { FeedVideo } from './video'
import type { CardPiece } from './videoCards'
import type { Moments } from './videoMoments'
import VideoLogo, { ChannelBadge, ChannelFace } from './VideoLogo'
import { realPicture } from './videoPicture'
import { videoClock, type VideoPosition } from './videoPositions'
import { useVideoStats } from './videoStats'

// What a video's picture and card need (a list's video, or a new one in the pop-up)
export type CardVideo = Pick<FeedVideo, 'id' | 'platform' | 'title' | 'channel' | 'thumbnail' | 'published' | 'duration' | 'gone' | 'live' | 'originalTitle'> & { channelIcon?: string | null }

// Being streamed now: on a video's picture, by the name on its channel's page
export const LiveBadge = () => (
  <span className="video-live">
    <span className="video-live-dot" />
    {t('Live')}
  </span>
)

// A video's picture (its channel's when it has none yet) with its length, and how far it was watched when it was stopped partway (on
// the row: the time shows it on hover; on its card: always). moments: pictures from inside the video,
// drawn over it while the mouse rests on it (videoMoments.ts)
export function VideoThumb({ video, opened, moments }: { video: CardVideo; opened: VideoPosition | null; moments?: Moments | null }) {
  const picture = realPicture(video.thumbnail)
  const face = !picture && !video.gone && video.channelIcon
  return (
    <span className={face ? 'video-thumb no-picture' : 'video-thumb'} style={face ? { '--site': `var(--${video.platform})` } as CSSProperties : undefined}>
      {face && <ChannelFace src={face} />}
      {picture && !video.gone && (
        <img
          key={picture} // another picture (a stream that ended): not hidden like one that failed
          src={picture}
          alt=""
          loading="lazy"
          referrerPolicy="no-referrer"
          onError={(e) => (e.currentTarget.style.visibility = 'hidden')}
        />
      )}
      {moments && (
        <span className="video-moments">
          {moments.list.map(({ url, part }, i) => (
            <img key={i} className={i === moments.at ? 'video-moment on' : moments.at < 0 ? 'video-moment ending' : 'video-moment'} style={{ objectViewBox: part }} src={url} alt="" decoding="sync" referrerPolicy="no-referrer" />
          ))}
        </span>
      )}
      {/* A Twitch stream still being streamed: a red badge on the picture */}
      {video.live && !video.gone && (
        <LiveBadge />
      )}
      {!video.gone && video.duration > 0 && (
        <span className="video-duration">
          {opened ? (
            <>
              <span className="video-length">{videoClock(video.duration)}</span>
              <span className="video-spot">{`${videoClock(opened.t, video.duration >= 3600)} / ${videoClock(video.duration)}`}</span>
            </>
          ) : (
            videoClock(video.duration)
          )}
        </span>
      )}
      {opened && (
        <span className={`video-progress ${video.platform}`}><span style={{ width: `${(opened.t / opened.length) * 100}%` }} /></span>
      )}
    </span>
  )
}

// "1.2K" after its icon, like link cards' counts; the whole count in words for screen readers
function StatCount({ icon: Icon, n, one, other }: { icon: LucideIcon; n: number; one: TextKey; other: TextKey }) {
  const text = compactNumber(n)
  return (
    <span className="video-card-count" aria-label={plural(n, one, other, { count: text })}>
      <Icon size={13} aria-hidden />
      {text}
    </span>
  )
}

// Its views and likes now (asked on the first hover: "…" meanwhile; nothing when gone or the ask failed)
function StatLine({ video, on }: { video: CardVideo; on: boolean }) {
  const stats = useVideoStats(video, on)
  if (on && stats === undefined) return <span className="video-card-line">…</span>
  const counts = [
    stats && stats.views !== null && <StatCount key="views" icon={Eye} n={stats.views} one="{count} view" other="{count} views" />,
    stats && stats.likes !== null && <StatCount key="likes" icon={ThumbsUp} n={stats.likes} one="{count} like" other="{count} likes" />,
  ].filter(Boolean)
  return counts.length ? <span className="video-card-line">{counts.flatMap((count, i) => (i ? [' · ', count] : [count]))}</span> : null
}

const exactDay = (video: CardVideo) => `${fullDate(video.published)}, ${clockTime(video.published)}`

// The pop-up's Large new-video card (VideoAlertCards.tsx): a big picture, the whole title, its
// channel, how old it is and the day and time it came out, and its views and likes
export function VideoCardContent({ video, withStats }: { video: CardVideo; withStats: boolean }) {
  const age = ageText(video.published)
  const day = exactDay(video)
  return (
    <>
      {(realPicture(video.thumbnail) || video.channelIcon) && !video.gone && <VideoThumb video={video} opened={null} />}
      <span className="video-card-title">{video.title}</span>
      {/* DeArrow's title above (videoTitles.ts): YouTube's own under it, dim */}
      {video.originalTitle && <span className="video-card-original">{video.originalTitle}</span>}
      {video.channelIcon ? (
        <span className="video-who">
          <ChannelBadge src={video.channelIcon} platform={video.platform} />
          <span className="video-who-lines">
            <span className="card-author">{video.channel}</span>
            <span className={age ? 'card-bright' : 'video-card-line'}>{age ?? day}</span>
          </span>
        </span>
      ) : (
        <span className="video-card-line">
          <VideoLogo platform={video.platform} />
          <span className="card-author">{video.channel}</span>
        </span>
      )}
      {/* The age is beside the channel's picture, when there's one */}
      {video.channelIcon ? age && <span className="video-card-line">{day}</span> : (
        <span className="video-card-line">
          <span>
            {age && <span className="card-bright">{age}</span>}
            {`${age ? ' · ' : ''}${day}`}
          </span>
        </span>
      )}
      <StatLine video={video} on={withStats} />
    </>
  )
}

// What a row doesn't say, shown while the mouse rests on it: YouTube's own title (when DeArrow's is
// shown), how old it is and the day and time it came out, its views and likes
export function VideoDetails({ video, shows }: { video: CardVideo; shows: (piece: CardPiece) => boolean }) {
  const age = ageText(video.published)
  return (
    <span className="video-details">
      {shows('videoDetails') && (
        <>
          {video.originalTitle && <span className="video-card-original">{video.originalTitle}</span>}
          <span className="video-card-line">
            <span>
              {age && <span className="card-bright">{age}</span>}
              {`${age ? ' · ' : ''}${exactDay(video)}`}
            </span>
          </span>
        </>
      )}
      <StatLine video={video} on={shows('videoStats')} />
    </span>
  )
}

const PAD = 8 // px between the card's edge and its picture (its border in it)
const SIDE = 22 // px the picture grows on each side
const RISE = 16 // px it goes up
const EDGE = 8 // px kept from the page's edges

// A tile's or a Queue card's hover card (user, 2026-12-25, mockup video-hover-expand.html B): the card
// itself, grown over what's around it, which stays in place. Drawn in its row; the mouse goes through
// it, but on its title and channel (index.css): they aren't where the row's own are, so a click there has
// to be theirs (user, 2026-12-26: the channel's name couldn't be clicked). It grows from the row's own place to its own (index.css, .video-grown), kept inside the page, and
// shrinks back when it closes (animations.ts, EXITS; mockup video-hover-calmer.html 2A).
export function GrownCard({ at, onClick, onPointerLeave, children }: { at: RefObject<HTMLElement | null>; onClick?: (e: ReactMouseEvent) => void; onPointerLeave: (e: ReactPointerEvent) => void; children: ReactNode }) {
  const boxRef = useRef<HTMLSpanElement>(null)
  // Closed while it still grows, or while a moment fades in: it goes back from there, no jump
  useLayoutEffect(() => {
    const box = boxRef.current
    return () => {
      if (!box) return
      box.style.setProperty('--grow-from', getComputedStyle(box).getPropertyValue('--grow'))
      const moments = [...box.querySelectorAll<HTMLElement>('.video-moment')]
      const shown = moments.map((moment) => getComputedStyle(moment).getPropertyValue('--shown'))
      moments.forEach((moment, i) => moment.style.setProperty('--shown-from', shown[i]))
    }
  }, [])
  // No list of changes to watch: placed again whenever it's drawn again (its views arriving)
  useLayoutEffect(() => {
    const box = boxRef.current
    const row = at.current
    const page = row?.closest('.page')
    const picture = row?.querySelector('.video-row-open .video-thumb')
    if (!box || !row || !page || !picture) return
    const zoom = currentZoom()
    const inApp = (el: Element) => {
      const { left, top, right, bottom, width, height } = el.getBoundingClientRect()
      return { left: left / zoom, top: top / zoom, right: right / zoom, bottom: bottom / zoom, width: width / zoom, height: height / zoom }
    }
    const [own, card, view] = [inApp(row), inApp(picture), inApp(page)]
    const viewRight = view.left + page.clientWidth // without its scroll bar
    const set = (name: string, from: number, to: number) => {
      box.style.setProperty(`--from-${name}`, `${from}px`)
      box.style.setProperty(`--to-${name}`, `${to}px`)
    }
    const width = Math.min(card.width + 2 * (SIDE + PAD), viewRight - view.left - 2 * EDGE)
    const ratio = card.height / card.width
    box.style.setProperty('--ratio', String(ratio))
    set('w', card.width + 2 * PAD, width)
    // Under its picture: the same at any width of the box, its texts have their last width at once
    const thumb = inApp(box.querySelector('.video-thumb')!)
    const under = Math.max(...[...box.children].map((el) => inApp(el).bottom)) - thumb.bottom
    const height = Math.ceil((width - 2 * PAD) * ratio + under) + 2 * PAD
    const left = Math.max(view.left + EDGE, Math.min(card.left - PAD - SIDE, viewRight - EDGE - width))
    const top = Math.max(view.top + EDGE, Math.min(card.top - PAD - RISE, view.bottom - EDGE - height))
    box.classList.toggle('up', top < card.top - PAD - RISE - 1) // no room under it
    set('h', own.bottom - card.top + PAD, height)
    set('x', card.left - PAD - own.left, left - own.left)
    set('y', card.top - PAD - own.top, top - own.top)
  })
  return <span ref={boxRef} className="video-grown" aria-hidden onClick={onClick} onPointerLeave={onPointerLeave}>{children}</span>
}
