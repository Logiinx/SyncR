import { useEffect, useState } from 'react'
import { animationsOn } from './animations'
import type { CardVideo } from './VideoHoverCard'

// The moments of a video's hover card (user, 2026-12-25, mockups video-hover-card.html B + C): its
// picture goes through three pictures from inside the video, then back to its own and stays still.
// YouTube makes them for every video (not for a live one); Twitch: none yet.
const EACH = 1000 // ms a moment stays
const ROUNDS = 2
const COUNT = 3

export interface Moments {
  urls: string[]
  at: number // the one showing
}

const urlsOf = (video: CardVideo) =>
  video.platform === 'youtube' && !video.live && !video.gone ? Array.from({ length: COUNT }, (_, i) => `https://i.ytimg.com/vi/${video.id.slice('youtube-'.length)}/hq${i + 1}.jpg`) : null

// Downloaded and ready to draw, so none shows late or half. YouTube answers a small gray picture
// (120 px wide) when it has none.
async function ready(url: string) {
  const image = new Image()
  image.referrerPolicy = 'no-referrer'
  image.src = url
  await image.decode()
  if (image.naturalWidth <= 120) throw new Error('no moment') // i18n-ok
}

// null: its own picture (before, after, none to show, or Animations off)
export function useMoments(video: CardVideo, on: boolean): Moments | null {
  const [at, setAt] = useState<number | null>(null)
  const urls = on ? urlsOf(video) : null
  const key = urls?.join(' ')
  useEffect(() => {
    if (!key || !animationsOn()) return
    let stopped = false
    let timer = 0
    let shown = 0
    const next = () => {
      setAt(shown < COUNT * ROUNDS ? shown % COUNT : null)
      if (shown++ < COUNT * ROUNDS) timer = window.setTimeout(next, EACH)
    }
    Promise.all(key.split(' ').map(ready)).then(() => !stopped && next(), () => {})
    return () => {
      stopped = true
      clearTimeout(timer)
      setAt(null)
    }
  }, [key])
  return urls && at !== null ? { urls, at } : null
}
