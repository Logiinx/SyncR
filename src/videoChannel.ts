import { useEffect, useMemo, useSyncExternalStore } from 'react'
import { useLiveQuery } from 'dexie-react-hooks'
import { db, type VideoFollow, type VideoMark } from './db'
import { t } from './i18n'
import { igdbProxyFetch } from './igdb'
import { addedFollowId, channelKey, findChannel, notStarted, useVideoFeed, videoMarkId, type FeedVideo, type ListedVideo } from './video'
import { realPicture } from './videoPicture'
import { betterTitles, checkTitles, useDeArrow, withBetterTitle } from './videoTitles'

// A channel's latest videos on its page, followed or not (user, 2026-12-21; a page of its own since
// 2026-12-26, mockup video-channel-page.html 1A): a click on a channel's name anywhere in the Video
// tab. Asked when opened and kept in memory only: nothing is saved until one is added to the Queue.

export interface ShownChannel {
  platform: VideoFollow['platform']
  channelId: string
  name: string
  icon: string | null
}

// What the tab showed when a channel's page was opened: its back button goes there
export interface CameFrom {
  list: string
  filter: string
}

interface Latest {
  videos: ListedVideo[] | null // all the site gave, Shorts too; null: nothing yet
  at: number
  ended: boolean // nothing older
  loading: boolean
  error: string
}
// What this device knows of a channel's videos: watched or opened from here, DeArrow's titles
interface Known {
  listed: ListedVideo[] // the videos it was read for
  marks: Map<string, VideoMark | undefined>
  better: Map<string, string>
}
const NOTHING: Latest = { videos: null, at: 0, ended: false, loading: false, error: '' }

const FRESH_FOR = 5 * 60_000 // opened again sooner: not asked again
const ENOUGH = 12 // a page with fewer to show (a channel with many Shorts): the next one too…
const MORE_PAGES = 3 // …up to this many, as each costs YouTube quota
const SMALL_PAGE = 25 // a first page this short is all there is (full ones hold 50 or 100)
const FIRST_PICTURES = 20 // about what a window shows
const PICTURES_WAIT = 400 // ms at most: a slow picture comes in later

const lists = new Map<string, Latest>() // by channelKey
const knowns = new Map<string, Known>() // by channelKey: the last read, so a list shows at once, whole
let state: { channel: ShownChannel | null; back: CameFrom | null; latest: Latest } = { channel: null, back: null, latest: NOTHING }
const listeners = new Set<() => void>()

function show(changes: Partial<typeof state>) {
  state = { ...state, ...changes }
  state.latest = (state.channel && lists.get(channelKey(state.channel))) || NOTHING
  listeners.forEach((listener) => listener())
}

function keep(key: string, changes: Partial<Latest>) {
  lists.set(key, { ...(lists.get(key) ?? NOTHING), ...changes })
  show({})
}

export function useShownChannel() {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    () => state,
  )
}

// Never Shorts (user), nor an announced one; on Twitch only streams, as from a follow
// i18n-ok
export const shownInLatest = (platform: string, video: ListedVideo) => (platform === 'youtube' ? video.kind !== 'short' && !notStarted(video) : video.kind === 'archive')

// back: null = the way back stays as it is (the page's Latest / To watch switch)
export function showChannel(channel: ShownChannel, back: CameFrom | null) {
  show({ channel, ...(back && { back }) })
  const key = channelKey(channel)
  const kept = lists.get(key)
  if (!kept?.videos || Date.now() - kept.at > FRESH_FOR) void readLatest(channel)
  if (!channel.icon && channel.platform === 'youtube') void findPicture(channel)
}

// The page shows the channel's videos in To watch (the list's filter says which) instead of its latest
export function showYours(back: CameFrom | null) {
  show({ channel: null, ...(back && { back }) })
}

// The page is closed
export function hideChannel() {
  if (state.channel || state.back) show({ channel: null, back: null })
}

// Streaming now, by its latest videos as last read
export const isLive = (channel: Pick<ShownChannel, 'platform' | 'channelId'>) => !!lists.get(channelKey(channel))?.videos?.some((video) => video.live && shownInLatest(channel.platform, video))

// A playlist's video doesn't know its channel's picture
async function findPicture(channel: ShownChannel) {
  // i18n-ok: an address
  const found = await findChannel(`https://www.youtube.com/channel/${channel.channelId}`).catch(() => null)
  if (found?.icon && state.channel === channel) show({ channel: { ...channel, icon: found.icon } })
}

async function ask(channel: ShownChannel, back?: number) {
  const body = { platform: channel.platform, id: channel.channelId, ...(back && { back: new Date(back).toISOString() }) }
  const response = await igdbProxyFetch('video/list', JSON.stringify(body), 60_000)
  const answer = await response.json().catch(() => null)
  if (!response.ok || !Array.isArray(answer?.videos)) throw new Error(t('Could not read this channel’s videos: {error}', { error: answer?.error ?? response.status }))
  return answer.videos as ListedVideo[]
}

async function readKnown(platform: string, listed: ListedVideo[]): Promise<Known> {
  const ids = listed.map((video) => `${platform}-${video.id}`)
  const [marks, better] = await Promise.all([db.videoMarks.bulkGet(ids.map(videoMarkId)), betterTitles()])
  return { listed, marks: new Map(ids.map((id, i) => [id, marks[i]])), better }
}

// The first pictures, loaded before their rows show: they'd pop in one by one
async function loadPictures(videos: ListedVideo[]) {
  const loads = videos.slice(0, FIRST_PICTURES).flatMap((video) => realPicture(video.thumbnail) ?? []).map((address) => {
    const picture = new Image()
    picture.referrerPolicy = 'no-referrer' // like the rows' own (VideoThumb)
    picture.src = address
    return picture.decode().catch(() => undefined)
  })
  await Promise.race([Promise.all(loads), new Promise((done) => setTimeout(done, PICTURES_WAIT))])
}

// The latest page, or (older) one page further back: the Worker reads whole pages back to a date,
// so one just before the oldest known gives the next page too
async function readLatest(channel: ShownChannel, older = false) {
  const key = channelKey(channel)
  const before = lists.get(key) ?? NOTHING
  if (before.loading) return
  keep(key, { loading: true, error: '' })
  try {
    let videos = older ? before.videos ?? [] : await ask(channel)
    let ended = !older && videos.length < SMALL_PAGE
    const count = () => videos.filter((video) => shownInLatest(channel.platform, video)).length
    const wanted = older ? count() + 1 : ENOUGH
    for (let page = 0; page < MORE_PAGES && !ended && count() < wanted; page++) {
      const next = await ask(channel, Math.min(...videos.map((video) => Date.parse(video.published))) - 1)
      ended = next.length <= videos.length
      if (!ended) videos = next
    }
    // All it needs to show whole, in one go
    const shown = videos.filter((video) => shownInLatest(channel.platform, video))
    const had = new Set(before.videos?.map((video) => video.id))
    const [known] = await Promise.all([readKnown(channel.platform, shown), loadPictures(shown.filter((video) => !had.has(video.id)))])
    knowns.set(key, known)
    keep(key, { videos, ended, loading: false, at: Date.now() })
  } catch (e) {
    keep(key, { loading: false, error: e instanceof Error ? e.message : String(e) })
  }
}

export const showOlder = () => state.channel && void readLatest(state.channel, true)
export const tryAgain = () => state.channel && void readLatest(state.channel, !!state.latest.videos)

export interface LatestVideo {
  listed: ListedVideo
  video: FeedVideo // the lists' own one when it's in them, else made from what the site says
  inLists: boolean
  playlist?: string // the playlist it's in
}

// The rows of the channel shown, newest first. undefined: nothing to show yet.
export function useLatestVideos(channel: ShownChannel | null, latest: Latest, feed: ReturnType<typeof useVideoFeed>): LatestVideo[] | undefined {
  const deArrow = useDeArrow()
  const listed = useMemo(() => (channel ? latest.videos?.filter((video) => shownInLatest(channel.platform, video)) : undefined), [channel, latest.videos])
  const mine = useMemo(() => {
    const all = new Map<string, Pick<LatestVideo, 'video' | 'playlist'>>()
    if (!channel || !feed) return all
    for (const video of [...feed.toWatch, ...feed.rewatch, ...feed.music, ...feed.watched]) all.set(video.id, { video })
    for (const { playlist, videos } of feed.playlists) for (const video of videos) if (!all.has(video.id)) all.set(video.id, { video, playlist: playlist.name })
    return all
  }, [channel, feed])
  // Watched from here without being in the lists; DeArrow's titles. Until it's read for the videos
  // now listed (it still answers for the ones before), what was read last: no wait, so no flash.
  const live = useLiveQuery(async () => {
    if (!channel || !listed) return undefined
    const read = await readKnown(channel.platform, listed)
    knowns.set(channelKey(channel), read)
    return read
  }, [channel, listed, deArrow])
  const known = !channel ? undefined : live && live.listed === listed ? live : knowns.get(channelKey(channel))
  useEffect(() => {
    if (!channel || !listed || !deArrow) return
    void checkTitles(listed.map((video) => ({ id: `${channel.platform}-${video.id}`, title: video.title, published: Date.parse(video.published) })))
  }, [channel, listed, deArrow])
  return useMemo(() => {
    if (!channel || !listed || !feed || !known) return undefined
    const follow = feed.follows.find((one) => channelKey(one) === channelKey(channel))
    return listed.map((one): LatestVideo => {
      const id = `${channel.platform}-${one.id}`
      const own = mine.get(id)
      if (own) return { listed: one, inLists: true, ...own }
      const mark = known.marks.get(id)
      const published = Date.parse(one.published)
      const video: FeedVideo = {
        id,
        platform: channel.platform,
        channelId: channel.channelId,
        kind: one.kind,
        title: one.title,
        url: one.url,
        thumbnail: one.thumbnail,
        published,
        duration: one.duration,
        gone: false,
        ...(one.live && { live: true }),
        ...(one.keep && { keep: one.keep }),
        followId: addedFollowId(follow, channel.platform, channel.channelId),
        channel: channel.name,
        channelIcon: channel.icon,
        opened: !!mark?.opened,
        watched: !!mark?.watched,
        watchedAt: mark?.watchedAt,
        folderId: null,
        music: !!follow?.music,
        addedAt: published,
      }
      return { listed: one, inLists: false, video: withBetterTitle(video, known.better) }
    })
  }, [channel, listed, feed, known, mine])
}
