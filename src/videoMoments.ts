import { useEffect, useState } from 'react'
import { animationsOn } from './animations'
import type { CardVideo } from './VideoHoverCard'
import { twitchStrip } from './videoTwitch'

// The moments of a video's hover card (user, 2026-12-25, mockups video-hover-card.html B + C): its
// picture goes through three pictures from inside the video, then back to its own and stays still. Each
// fades in (index.css, .video-moment; user, 2026-12-25, mockup video-hover-calmer.html 1B).
// YouTube makes them for every video, Twitch once a stream is over: none for a live one.
const EACH = 1000 // ms a moment stays
const ROUNDS = 2
const FADE_BACK = 500 // ms the last one takes to fade away (the same in index.css, .video-moment.ending)
// Twitch's are ten pictures under each other in one, spread over the whole video. Three around its
// quarter, half and three quarters, like YouTube's (the first is often a waiting screen).
const STRIP = 10
const STRIP_SPOTS = [2, 5, 7]

export interface Moment {
  url: string
  part?: string // the part of that picture to show (CSS object-view-box), all of it without
}
export interface Moments {
  list: Moment[]
  at: number // the one showing; -1: none any more, the last one fades away
}

const hasMoments = (video: CardVideo) => !video.live && !video.gone

// By the video's id in the list ("youtube-abc", "twitch-123")
async function momentsOf(id: string): Promise<Moment[]> {
  const siteId = id.slice(id.indexOf('-') + 1)
  if (id.startsWith('youtube-')) return [1, 2, 3].map((n) => ({ url: `https://i.ytimg.com/vi/${siteId}/hq${n}.jpg` }))
  const url = await twitchStrip(siteId)
  return url ? STRIP_SPOTS.map((spot) => ({ url, part: `inset(${(spot * 100) / STRIP}% 0 ${((STRIP - 1 - spot) * 100) / STRIP}% 0)` })) : []
}

// Downloaded and ready to draw, so none shows late or half. YouTube answers a small gray picture
// (120 px wide) when it has none.
async function ready(url: string) {
  const image = new Image()
  image.referrerPolicy = 'no-referrer'
  image.src = url
  await image.decode()
  if (image.naturalWidth <= 120) throw new Error('no moment') // i18n-ok
}

// null: only its own picture (before, after, none to show, or Animations off)
export function useMoments(video: CardVideo, on: boolean): Moments | null {
  const [showing, setShowing] = useState<Moments | null>(null)
  const id = on && hasMoments(video) ? video.id : null
  useEffect(() => {
    if (!id || !animationsOn()) return
    let stopped = false
    let timer = 0
    const play = async () => {
      const list = await momentsOf(id)
      if (stopped || !list.length) return
      await Promise.all([...new Set(list.map((moment) => moment.url))].map(ready))
      if (stopped) return
      let shown = 0
      const next = () => {
        const over = shown === list.length * ROUNDS
        setShowing({ list, at: over ? -1 : shown++ % list.length })
        if (!over) timer = window.setTimeout(next, EACH)
      }
      next()
    }
    play().catch(() => {}) // offline, or none there: the video's own picture stays
    return () => {
      stopped = true
      clearTimeout(timer)
      setShowing((now) => now && { ...now, at: -1 })
    }
  }, [id])
  useEffect(() => {
    if (showing?.at !== -1) return
    const timer = window.setTimeout(() => setShowing(null), FADE_BACK)
    return () => clearTimeout(timer)
  }, [showing])
  return showing
}
