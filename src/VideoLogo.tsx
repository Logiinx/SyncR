// The Twitch and YouTube logos in their own colors (shapes shared with link cards: siteLogos.ts)
import type { CSSProperties } from 'react'
import { realPicture } from './videoPicture'
import { PLAY_PATH as PLAY, TWITCH_PATH as TWITCH, YOUTUBE_PATH as YOUTUBE } from './siteLogos'

function VideoLogo({ platform, size = 15 }: { platform: 'twitch' | 'youtube'; size?: number }) {
  // i18n-ok: names of the sites
  const name = platform === 'twitch' ? 'Twitch' : 'YouTube'
  return (
    <svg className="video-logo" width={size} height={size} viewBox="0 0 24 24" role="img" aria-label={name}>
      <title>{name}</title>
      {platform === 'twitch' ? (
        <path style={{ fill: 'var(--twitch)' }} d={TWITCH} />
      ) : (
        <>
          <path style={{ fill: 'var(--youtube)' }} d={YOUTUBE} />
          <path fill="#fff" d={PLAY} />
        </>
      )}
    </svg>
  )
}

// A channel's picture (group rows, Follows window); an empty circle until it has one
export function ChannelPicture({ src }: { src: string | null | undefined }) {
  return src ? <img className="video-follow-icon" src={src} alt="" loading="lazy" referrerPolicy="no-referrer" /> : <span className="video-follow-icon" />
}

// In a video's picture, when it has none yet (a stream still live): its channel's, round, in the middle
export function ChannelFace({ src }: { src: string | null | undefined }) {
  return src ? <img className="video-face" src={src} alt="" loading="lazy" referrerPolicy="no-referrer" onError={(e) => (e.currentTarget.style.visibility = 'hidden')} /> : null
}

// A video's small picture in the pop-up's cards (className: its size)
export function SmallPicture({ className, thumbnail, channelIcon, platform }: { className: string; thumbnail?: string | null; channelIcon?: string | null; platform: 'twitch' | 'youtube' }) {
  const picture = realPicture(thumbnail)
  if (picture) return <img className={className} src={picture} alt="" referrerPolicy="no-referrer" />
  return (
    <span className={channelIcon ? `${className} no-picture` : className} style={{ '--site': `var(--${platform})` } as CSSProperties}>
      <ChannelFace src={channelIcon} />
    </span>
  )
}

// A video's channel beside its name and date (list, grid, Queue, hover cards): its picture with the
// site's logo on the corner (user, 2026-12-21, mockup video-channel-names.html C)
export function ChannelBadge({ src, platform }: { src: string; platform: 'twitch' | 'youtube' }) {
  return (
    <span className="video-channel-badge">
      <ChannelPicture src={src} />
      <VideoLogo platform={platform} />
    </span>
  )
}

export default VideoLogo
