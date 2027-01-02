import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type CSSProperties, type ReactNode, type RefObject } from 'react'
import { ArrowDownUp, CalendarClock, CalendarDays, Check, CheckCheck, ChevronDown, ChevronRight, ChevronsRight, ChevronUp, Clock, Ellipsis, Eraser, ExternalLink, FolderCog, FolderInput, FolderOutput, FolderPlus, History, Inbox, Layers, LayoutGrid, List as ListIcon, ListOrdered, ListStart, ListChecks, ListTree, ListPlus, ListVideo, ListX, Music, Pencil, Play, Plus, RefreshCw, Repeat, RotateCcw, Search, Settings, Sparkle, SquarePlay, Trash2, Undo2, UserPlus, Users, WandSparkles, X } from 'lucide-react'
import AllDone from './AllDone'
import { animationsOn, coverIn, useListItems, usePage } from './animations'
import { currentZoom, exactHeight } from './appearance'
import ContextMenu, { type MenuItem } from './ContextMenu'
import BackButton from './BackButton'
import { type VideoFolder, type VideoFollow, type VideoPlaylist } from './db'
import { dayTime, lastWatchedText, twitchDeletionText } from './dates'
import Dialog from './Dialog'
import { decimal, plural, t } from './i18n'
import { openLink } from './links'
import { useLocalState, write } from './localState'
import { CHANNEL_LIST, useListScroll } from './videoScroll'
import { TipBox, useHoverTip } from './InfoTip'
import { cardWait, LIST_PIECES, useCardDelay, useCardPieces, VIDEO_PIECES, type CardPiece } from './videoCards'
import type { MessageKind } from './notice'
import Spinner from './Spinner'
import { type CheckError, addLatest, channelAddress, channelKey, checkVideosNow, clearFresh, clearWatched, followOf, isRecent, markAllWatched, markOpened, markSeen, outOfRewatch, searchMatches, setFollowStartSkip, setWatched, startOver, tickAgain, useChecking, useVideoFeed, watchAgain, watchedBefore, type FeedVideo } from './video'
import { AddPlaylistDialog, AddVideosDialog, FollowDialog, FollowsWindow, SkippedList, type AddedVideos } from './VideoFollows'
import ErrorBox from './ErrorBox'
import { openSettings } from './openSettings'
import { dragInQueue, dragPicked, dragPlaylist, dragFolder, dragShelf, dragVideo, useOpenedByDrag, useQueueDrops, useVideoLifted } from './videoDrag'
import { ADDED, builtIn, clueOf, convertChannelFolders, createFolder, deleteFolder, editFolder, fillOldClues, folderLevel, inMusic, inRewatch, MAX_LEVELS, moveFolder, moveToFolder, MUSIC, putPlacesBack, REWATCH, useFolderButton } from './videoFolders'
import { FOLDER_ICON, FolderIcon, folderCircleStyle, folderIconName } from './folderIcons'
import { withIcon } from './richText'
import { clueReason } from './videoWhy'
import VideoFolderSorting from './VideoFolderSorting'
import VideoFolderWindow from './VideoFolderWindow'
import { suggestFolder, type Suggestion } from './videoSuggest'
import UndoMessage, { UNDO_MS } from './UndoMessage'
import { inOrder, saveSectionOrder, useSectionOrder, withLastInside, withLevelOrder } from './videoSections'
import VideoLogo, { ChannelBadge, ChannelPicture } from './VideoLogo'
import { LoadedList, VideoPlaceholders } from './VideoPlaceholders'
import { playVideo, type UpNext } from './videoPlayer'
import { linkIn, linksIn, onVideoSite, pasteAction, pasteActionDone, pasteLine, pasteLink, subscribePaste, type SkippedLink } from './videoPaste'
import { shortTitle } from './videoShortTitle'
import { hideChannel, isLive, showChannel, showOlder, tryAgain, useLatestVideos, useShownChannel, type LatestVideo, type ShownChannel } from './videoChannel'
import { changePlaylist, playlistAddress, removePlaylist } from './videoPlaylists'
import { resumePosition, useResumePosition } from './videoPositions'
import { addToQueue, backInQueue, BIG_CARDS, leaveQueue, placeInQueue, useQueue } from './videoQueue'
import { playtimeText } from './playtimes'
import { byMonth, monthLabel } from './videoMonths'
import { groupVideos, lengthLabel, type GroupBy, type VideoGroup } from './videoGroups'
import { GrownCard, LiveBadge, VideoDetails, VideoThumb } from './VideoHoverCard'
import { useMoments } from './videoMoments'
import { VideoChip, VideoChips } from './VideoChips'
import { VideoFaces, type Face } from './VideoFaces'
import VideoPickList, { type PickLine } from './VideoPickList'
import { PagePath, type PagePlace, ShelfRow } from './VideoShelves'

type List = 'towatch' | 'rewatch' | 'watched'

// Videos found since the tab last showed: marked as shown right away, which gives older ones (found
// before foundAt existed) their week of "New" from now. Until then `fresh` tags them (tagNew).
function useNewVideos(feed: ReturnType<typeof useVideoFeed>) {
  useEffect(() => {
    const fresh = [...(feed?.toWatch ?? []), ...(feed?.rewatch ?? []), ...(feed?.watched ?? []), ...(feed?.music ?? []), ...(feed?.playlists ?? []).flatMap((list) => list.videos)].filter((video) => video.fresh).map((video) => video.id)
    if (fresh.length) void clearFresh(fresh)
  }, [feed])
}

const SEEN_AFTER = 500 // ms the mouse rests on a new video's row before its dot goes (user, 2026-12-12)

// A new video's row: the mouse resting on it clears its dot, sweeping across the list doesn't.
// Playlists and the folder buttons keep theirs until all their videos are cleared.
function useSeenOnRest(videoId: string, isNew: boolean) {
  const timer = useRef(0)
  useEffect(() => () => clearTimeout(timer.current), [isNew])
  if (!isNew) return {}
  return {
    onPointerEnter: () => {
      clearTimeout(timer.current)
      timer.current = window.setTimeout(() => void markSeen(videoId), SEEN_AFTER)
    },
    onPointerLeave: () => clearTimeout(timer.current),
  }
}

// New's videos. While New is open, one whose dot just went (the mouse rested on it) stays, or it
// would leave from under the mouse. Cleared anywhere else, or once New is left, it's gone from it.
function useNewList(videos: FeedVideo[], isNew: (video: FeedVideo) => boolean, open: boolean) {
  const [ids] = useState(() => new Set<string>())
  if (!open) ids.clear()
  for (const video of videos) if (isNew(video)) ids.add(video.id)
  return ids
}

// With its time when near (user: which of several "Today" came out first). A group's row: the day
// only (with its counts it would no longer fit on a phone)
const videoDay = (video: FeedVideo) => dayTime(video.published)
// Why a folder filed a video by itself: the ✦ after its date
const filedReason = ({ sameChannel, words }: NonNullable<FeedVideo['filed']>) => t('Filed by itself: {reason}', { reason: clueReason({ sameChannel, words: [words] }) })

const useRowHover = (card?: () => Element | null | undefined, link?: string) => useHoverTip(cardWait(useCardDelay()), card, link) // its card (Settings → Video)
const DELETION_SOON = 7 * 86_400_000 // "Twitch deletes it in …" only in its last week

// What the playlist row's order button does when clicked
function orderButtonTitle(playlist: VideoPlaylist) {
  if (playlist.youtubeOrder) return playlist.newestFirst ? t('Back to YouTube’s order') : t('Reverse YouTube’s order')
  return playlist.newestFirst ? t('Show the oldest first') : t('Show the newest first')
}

// The line of To watch last picked, on this PC
const FILTER_KEY = 'syncr.video.filter'
// The channel picked beside the folders: all of them again after a restart, or videos would seem lost
const CHANNEL_KEY = 'syncr.video.channel'
write(CHANNEL_KEY, '')

// What the list shows for a folder (storedFilter, shelf)
const folderKey = (id: string) => (id === REWATCH ? 'rewatch' : id === MUSIC ? 'music' : `f:${id}`) // i18n-ok

// Grid or list, this PC only; a switch in the bar like Games' Covers / List (user, 2026-11-19)
type ListLayout = 'list' | 'grid'

// The time a list of videos still takes, in seconds: not the watched ones, and minus where the started
// ones stopped
const timeLeft = (videos: FeedVideo[]) =>
  videos.reduce((sum, video) => (video.watched || video.gone ? sum : sum + Math.max(0, video.duration - (resumePosition(video.id)?.t ?? 0))), 0)

// A heading of To watch's list, pinned while its videos scroll under it: a group (videoGroups.ts), or
// the playlist picked (its card on hover, dragged into your folders by it). heading: its key, for the
// More menu's Months.
function HeadingRow(props: {
  id: string
  heading: string
  icon: ReactNode
  title: string
  logo?: ReactNode
  count: number
  countText?: string // instead of the number of videos
  actions?: ReactNode // buttons at the end of the row
  onMenu?: (x: number, y: number) => void
  onPointerDown?: (e: React.PointerEvent<HTMLElement>) => void // dragging the row itself (a playlist)
  card?: ListCardContent // its card on hover; none: no card
}) {
  const { icon, title, logo, count, countText, actions, onMenu, onPointerDown, card } = props
  const rowRef = useRef<HTMLLIElement>(null)
  const hover = useRowHover()
  const shows = useCardPieces()
  const withCard = !!card && LIST_PIECES.some(shows)
  return (
    <li
      ref={rowRef}
      className="video-row video-group video-toc-head"
      data-item={props.id}
      data-toc={props.heading}
      onPointerDown={onPointerDown}
      onContextMenu={
        onMenu &&
        ((e) => {
          e.preventDefault()
          onMenu(e.clientX, e.clientY)
        })
      }
    >
      <div className="video-row-open" {...(withCard && hover.props)}>
        {icon}
        <span className="video-text">
          <span className="video-title" title={withCard ? undefined : title}>{title}</span>
          <span className="video-meta">
            {logo}
            <span>{countText ?? plural(count, '{n} video', '{n} videos')}</span>
          </span>
        </span>
      </div>
      {actions}
      {withCard && hover.open && (
        <TipBox at={rowRef} className="video-card">
          <ListCard at={rowRef} title={title} shows={shows} {...card} />
        </TipBox>
      )}
    </li>
  )
}

// What a playlist's card shows: everything inside
interface ListCardContent {
  videos: FeedVideo[]
}

// A playlist's card, shown after resting the mouse on its heading: what the row (at) doesn't say (user,
// 2026-12-25): its whole name only when cut there, how many videos are left to watch, the time they take (minus where the started ones stopped), and its latest video
function ListCard({ at, title, shows, videos }: ListCardContent & { at: RefObject<HTMLElement | null>; title: string; shows: (piece: CardPiece) => boolean }) {
  const nameRef = useRef<HTMLSpanElement>(null)
  useLayoutEffect(() => {
    const own = at.current?.querySelector('.video-title')
    if (nameRef.current && own) nameRef.current.hidden = own.scrollHeight <= own.clientHeight + 1 && own.scrollWidth <= own.clientWidth + 1
  })
  const left = videos.filter((video) => !video.watched && !video.gone)
  const seconds = timeLeft(videos)
  const latest = videos.reduce<FeedVideo | undefined>((newest, video) => (!newest || video.published > newest.published ? video : newest), undefined)
  const allLeft = videos.length > 0 && left.length === videos.length
  const counts = [
    allLeft ? plural(videos.length, '{n} video to watch', '{n} videos to watch') : plural(videos.length, '{n} video', '{n} videos'),
    allLeft || !videos.length ? '' : left.length ? plural(left.length, '{n} to watch', '{n} to watch') : t('all watched'),
  ].filter(Boolean)
  return (
    <>
      <span ref={nameRef} className="video-card-title">{title}</span>
      {shows('listCounts') && <span className="video-card-line">{counts.join(' · ')}</span>}
      {shows('listTime') && seconds > 0 && <span className="video-card-line">{t('{time} left', { time: playtimeText(seconds) })}</span>}
      {shows('listLatest') && latest && (
        <>
          <span className="video-card-line">{t('Latest video: {day}', { day: videoDay(latest) })}</span>
          <span className="video-card-latest">{shortTitle(latest)}</span>
        </>
      )}
    </>
  )
}

// A playlist in a picked folder's list (user, 2026-12-09): a row in the list, a tile in the grid,
// like a video's; a stacked picture with its number of videos. A click shows it (as its button).
function PlaylistRow({ playlist, episodes, inRewatch, isNew, onOpen, onMenu, onPointerDown }: {
  playlist: VideoPlaylist
  episodes: FeedVideo[]
  inRewatch: boolean
  isNew: boolean
  onOpen: () => void
  onMenu: (x: number, y: number) => void
  onPointerDown: (e: React.PointerEvent<HTMLElement>) => void // dragged into a folder
}) {
  const rowRef = useRef<HTMLLIElement>(null)
  const hover = useRowHover()
  const shows = useCardPieces()
  const withCard = LIST_PIECES.some(shows)
  const lastAt = inRewatch ? Math.max(0, ...episodes.map((video) => video.watchedAt ?? 0)) : 0
  const thumbnail = episodes[0]?.thumbnail
  return (
    <li
      ref={rowRef}
      className="video-row video-playlist-row"
      data-item={`playlist ${playlist.id}`} // i18n-ok
      onPointerDown={onPointerDown}
      onDragStart={(e) => e.preventDefault()} // the picture's own dragging
      onContextMenu={(e) => {
        e.preventDefault()
        onMenu(e.clientX, e.clientY)
      }}
    >
      <button className="video-row-open" onClick={onOpen} {...(withCard && hover.props)}>
        <span className="video-thumb video-thumb-stack">
          {thumbnail && <img src={thumbnail} alt="" loading="lazy" referrerPolicy="no-referrer" onError={(e) => (e.currentTarget.style.visibility = 'hidden')} />}
          <span className="video-duration video-playlist-count">
            <ListVideo size={12} />
            {decimal(episodes.length, 0)}
          </span>
        </span>
        <span className="video-text">
          <span className="video-title" title={withCard ? undefined : playlist.name}>{playlist.name}</span>
          <span className="video-meta video-by">
            <VideoLogo platform="youtube" />
            <span className="video-channel">{t('{watched} of {total} watched', { watched: episodes.filter((video) => video.watched).length, total: episodes.length })}</span>
          </span>
          {(lastAt > 0 || isNew) && (
            <span className="video-meta">
              {lastAt > 0 && <span className="video-extra">{lastWatchedText(lastAt)}</span>}
              {isNew && <span className="video-new-dot" role="img" aria-label={t('New')} title={t('New')} />}
            </span>
          )}
        </span>
      </button>
      {withCard && hover.open && (
        <TipBox at={rowRef} className="video-card">
          <ListCard at={rowRef} title={playlist.name} shows={shows} videos={episodes} />
        </TipBox>
      )}
    </li>
  )
}

// One video: a click opens it in the player window and marks it as opened; it stays in To watch
// until it's ticked. A video that's gone can't be opened, only removed from the list. In a playlist
// (playlistId): the next one follows at its end and it can't be moved to a folder. In a playlist or a
// channel's latest (kept), it stays there grayed once watched. In Rewatch, never grayed: when it was last watched.
// Beside the picture: title (2 lines), then the channel's picture beside its name and the line with
// the date and extras; the row is as high as its picture. New: a blue dot after the date, not once started (its bar shows it). In the
// Queue group (queued: that group's id): a card, dragged only to change its place in the Queue: its
// title, who it's from and its date under the picture (when Twitch deletes it too, when soon; the time left once grown). A playlist's video shows its playlist (from) instead of its channel; one of
// Rewatch's in To watch's group (ofRewatch) gets a ↻ icon, Music's a music note. after: the videos after it in its list, for ⏭.
// toQueue: it can be dragged into the Queue (videoDrag.ts); a playlist's video only there.
// Picking several videos (Ctrl+click, Shift+click a range; user, 2026-11-18): a row's part of it.
// Its key is the row's data-item, so a video shown twice (Queue and below) is two rows.
// drag: all the picked ones dragged together (videoDrag.ts dragPicked).
type RowPick = { on: boolean; many: boolean; click: (e: React.MouseEvent, key: string) => void; drop: () => void; menu: (x: number, y: number) => void; drag: (e: React.PointerEvent<HTMLElement>) => void }
const rowKey = (videoId: string, playlistId?: string, queued?: string) => `${queued ? 'queued ' : ''}${playlistId ? `${playlistId} ${videoId}` : videoId}` // i18n-ok

// A row's folder button (shown on hover): the folder's icon and name, if it says one; open = its list is showing
interface FolderButton {
  name?: string
  icon?: ReactNode
  open: boolean
  onOpen: (box: DOMRect) => void
}

// A row of a channel's latest videos (videoChannel.ts): where it already is instead of the
// channel, and one button that adds it to the Queue or takes it out, always shown
interface LatestRow {
  inLists: boolean
  queued: boolean
  onQueue: () => void
}

// Something done to videos that Undo can take back (video.ts gives how), and what its message says
interface Undoable {
  label: string
  done: Promise<() => Promise<void>>
}
const watchedNow = (ids: string[]): Undoable => ({ label: plural(ids.length, '{n} video marked as watched', '{n} videos marked as watched'), done: markAllWatched(ids) })
const deletedNow = (ids: string[]): Undoable => ({ label: plural(ids.length, '{n} video deleted', '{n} videos deleted'), done: clearWatched(ids) })
const outOfWatched = (ids: string[]): Undoable => ({ label: plural(ids.length, '{n} video removed from Watched', '{n} videos removed from Watched'), done: clearWatched(ids) })
const outOfMusic = (ids: string[]): Undoable => ({ label: plural(ids.length, '{n} video removed from Music', '{n} videos removed from Music'), done: clearWatched(ids) })
const startedOver = (ids: string[]): Undoable => ({ label: plural(ids.length, '{n} video back to its start', '{n} videos back to their start'), done: startOver(ids) })

function VideoRow({ video, tile, isNew, playlistId, kept = !!playlistId, lastWatched, queued, big, ofRewatch, from, place, after, toQueue, toRewatch, toFolder, pick, folderButton, latest, ofPage = !!latest, onChannel, onMenu, offerUndo }: {
  video: FeedVideo
  tile: boolean // the grid's, or a Queue card: its hover card is itself, bigger; a list's row has room for the details
  isNew: boolean
  playlistId?: string
  kept?: boolean
  lastWatched?: boolean
  queued?: string
  big?: boolean // one of the Queue's first (BIG_CARDS)
  ofRewatch?: boolean
  from?: string
  after?: () => UpNext[] // worked out at the click: for each of many rows, it would slow every redraw
  toQueue?: boolean // it can be dragged into the Queue
  toRewatch?: () => Promise<void> // and into Rewatch: puts it there (none: it can't)
  toFolder?: (folderId: string | null) => Promise<void> // into a folder its own way (shelfVideo)
  pick?: RowPick // none: this list can't pick (Watched), or the video is gone
  folderButton?: FolderButton
  place?: ReactNode // where it is, after its date, when the page doesn't show it (latestPlace)
  latest?: LatestRow
  ofPage?: boolean // on its channel's page: its channel isn't said again
  onChannel?: (video: FeedVideo) => void // a click on the channel's picture or name: its latest videos
  onMenu?: (x: number, y: number) => void
  offerUndo: (what: Undoable) => void
}) {
  const position = useResumePosition(video.id)
  // Stopped partway: its progress on the thumbnail
  const opened = position && !video.watched && !video.gone ? position : null
  const showLastWatched = !!lastWatched && !!video.watchedAt
  // An unwatched Twitch past stream: when Twitch deletes it (user: catching up on a long one),
  // only in its last week (user: always shown, it crowded the rows)
  const deletionSoon = video.platform === 'twitch' && video.kind === 'archive' && !!video.keep && !video.watched && !video.gone && video.published + video.keep * 86_400_000 - Date.now() < DELETION_SOON
  // i18n-ok
  const deletion = deletionSoon ? twitchDeletionText(video.published, video.keep!) : null
  const rowRef = useRef<HTMLLIElement>(null)
  const restProps = useSeenOnRest(video.id, isNew && !opened)
  // The grown card, or a List row's details: gone at once, they'd take the press on them along (no click, no drag)
  // The channel's name moves with a card that grows: it stays put while the mouse goes to it (user, 2026-12-31)
  const hover = useRowHover(() => rowRef.current?.querySelector('.video-grown:not(.closing), .video-row-open .video-details'), tile ? '.video-channel-link' : undefined)
  const shows = useCardPieces()
  const withCard = VIDEO_PIECES.some(shows)
  const resting = withCard && hover.open
  const moments = useMoments(video, resting && shows('videoMoments'))
  // The card shows the whole title: no browser tooltip then. In the list, only on a title that's cut
  // or shown without its !commands.
  const tooltips = !withCard || !shows('videoDetails')
  const titleRef = useRef<HTMLSpanElement>(null)
  const short = shortTitle(video)
  useLayoutEffect(() => {
    const title = titleRef.current
    if (title && !tooltips) title.title = resting && !tile && (short !== video.title || title.scrollHeight > title.clientHeight + 1) ? video.title : ''
  }, [resting, tile, tooltips, short, video.title])
  // Its page can show it twice: kept in To watch, and among the latest
  const key = latest ? `latest ${video.id}` : rowKey(video.id, playlistId, queued) // i18n-ok
  // A playlist's name takes the channel's place (from): no channel picture then
  const channelIcon = from ? null : video.channelIcon
  function open(e: React.MouseEvent) {
    hover.hideOnClick(e)
    if (pick && (e.ctrlKey || e.metaKey || e.shiftKey)) {
      pick.click(e, key)
      return
    }
    pick?.drop()
    playVideo(video, playlistId, undefined, after?.())
    if (!latest || latest.inLists) void markOpened(video.id)
  }
  // The channel's picture and name: a link inside the row's button (Ctrl or Shift+click still picks)
  const channelLink = onChannel && !from && !video.gone
    ? {
        role: 'button',
        onClick: (e: React.MouseEvent) => {
          if (pick && (e.ctrlKey || e.metaKey || e.shiftKey)) return
          e.stopPropagation()
          hover.hideOnClick(e)
          onChannel(video)
        },
      }
    : undefined
  const dateLine = (
    <span className="video-meta">
      {/* A tile has no room for both: when it was last watched (Rewatch), its card has the date */}
      {!(tile && showLastWatched) && <span className="video-date">{videoDay(video)}</span>}
      {place && <span className="video-place">{place}</span>}
      {video.gone && <span className="video-extra">{t('No longer available')}</span>}
      {showLastWatched && <span className="video-extra">{lastWatchedText(video.watchedAt!)}</span>}
      {deletion && <span className="video-extra">{deletion}</span>}
      {/* A blue dot after the date (user, 2026-12-08), blue like the buttons'. Started: its bar
          on the picture says so; a stream still live says so on its picture. */}
      {isNew && !opened && <span className="video-new-dot" role="img" aria-label={t('New')} title={t('New')} />}
      {/* Its folder filed it by itself: a ✦ until it's opened (user, 2026-12-24, mockup
          video-folder-rules.html D). Not in the Queue, like the dot: you put it there. */}
      {video.filed && !queued && !video.opened && !video.watched && !video.gone && (
        <span className="video-filed" role="img" aria-label={filedReason(video.filed)} title={filedReason(video.filed)}><Sparkle size={13} /></span>
      )}
    </span>
  )
  // The time left, or all of it when it isn't started
  const time = opened ? t('{time} left', { time: playtimeText(Math.max(0, opened.length - opened.t)) }) : video.duration > 0 ? playtimeText(video.duration) : ''
  // A Queue card's: its date, and the time only once grown (user, 2026-12-27)
  const queueLine = (grown: boolean) => (
    <span className="video-meta video-queue-line">
      <span className="video-date">{videoDay(video)}</span>
      {grown && time && <span className="video-extra video-left">{time}</span>}
      {deletion && <span className="video-extra video-deletion">{deletion}</span>}
    </span>
  )
  const texts = (grown: boolean) => (
    <span className="video-text">
      <span ref={grown ? undefined : titleRef} className={grown && shows('videoDetails') ? 'video-title whole' : 'video-title'} title={tooltips ? video.title : undefined}>{grown && shows('videoDetails') ? video.title : short}</span>
      {ofPage ? dateLine : <span className="video-who">
        {channelIcon && (channelLink ? <span className="video-channel-link" {...channelLink}><ChannelBadge src={channelIcon} platform={video.platform} /></span> : <ChannelBadge src={channelIcon} platform={video.platform} />)}
        <span className="video-who-lines">
          <span className="video-meta video-by">
            {kept && video.watched && <Check size={14} className="video-seen" aria-label={t('Watched')} />}
            {ofRewatch && <Repeat size={14} className="video-logo" aria-label={t('In Rewatch')} />}
            {queued && video.music && <Music size={14} className="video-logo" aria-label={t('In Music')} />}
            {from ? <ListVideo size={15} className="video-logo" aria-label={t('Playlist')} /> : !channelIcon && <VideoLogo platform={video.platform} />}
            <span className={channelLink ? 'video-channel video-channel-link' : 'video-channel'} title={tooltips ? from ?? video.channel : undefined} {...channelLink}>{from ?? video.channel}</span>
          </span>
          {queued ? queueLine(grown) : dateLine}
        </span>
      </span>}
      {/* A list's row has room for them under its texts (its height stays its picture's) */}
      {resting && !tile && <VideoDetails video={video} shows={shows} />}
    </span>
  )
  return (
    <li
      ref={rowRef}
      className={`video-row${resting && tile ? ' grown' : ''}${video.gone ? ' gone' : ''}${kept && video.watched ? ' seen' : ''}${pick?.on ? ' picked' : ''}${big ? ' big' : ''}`}
      data-item={key}
      data-pick={pick ? key : undefined}
      data-queue-group={queued}
      data-queue-id={queued && video.id}
      {...restProps}
      // One of several picked: all of them go (user, 2026-12-15). Another row (or the Queue's copy of
      // one, which only changes its place there) goes alone and the picks drop, as with right-click.
      onPointerDown={
        latest ? undefined
        : pick?.many && pick.on && !queued ? pick.drag
        : queued ? (e) => dragInQueue(e, video, { episode: !!playlistId, toRewatch, toFolder, onLift: pick?.many ? pick.drop : undefined })
        : playlistId && !toQueue ? undefined
        : (e) => dragVideo(e, video, { toQueue, toRewatch, toFolder, episode: !!playlistId, onLift: pick?.many ? pick.drop : undefined })
      }
      onDragStart={(e) => e.preventDefault()} // the thumbnail's own dragging
      // On one of several picked: a menu for all of them. Else the usual one-video menu; the picks
      // drop, so it's clear it's for this one, like Windows Explorer (user, 2026-12-15)
      onContextMenu={(e) => {
        e.preventDefault()
        hover.hideOnClick(e)
        if (pick?.on && pick.many) return pick.menu(e.clientX, e.clientY)
        pick?.drop()
        onMenu?.(e.clientX, e.clientY)
      }}
    >
      <button className="video-row-open" disabled={video.gone} onClick={open} {...(withCard && hover.props)}>
        <VideoThumb video={video} opened={opened} moments={tile ? null : moments} />
        {texts(false)}
      </button>
      {/* A list's row only: a card grows on hover, away from buttons on its corner, so its actions are in
          its right-click menu (user, 2026-12-26). A channel's page keeps Add to queue. */}
      {folderButton && !tile && (
        <button
          className={`video-row-action video-row-folder${folderButton.open ? ' menu-open' : ''}`}
          title={folderButton.name ? `${t('Move to folder')}\n${folderButton.name}` : t('Move to folder')}
          onClick={(e) => folderButton.onOpen(e.currentTarget.getBoundingClientRect())}
        >
          <FolderInput size={16} />
          {folderButton.name && folderButton.icon}
          {folderButton.name && <span className="video-row-folder-name">{folderButton.name}</span>}
        </button>
      )}
      {latest ? (
        <button
          className={latest.queued ? 'video-row-action video-latest-add on' : 'video-row-action video-latest-add'}
          aria-pressed={latest.queued}
          title={latest.queued ? t('Remove from queue') : t('Add to queue')}
          onClick={latest.onQueue}
        >
          {latest.queued ? <Check size={16} /> : <ListPlus size={16} />}
        </button>
      ) : tile ? null : video.watched ? (
        <>
          <button className="video-row-action" title={t('Back to To watch')} onClick={() => void setWatched(video.id, false)}>
            <Undo2 size={16} />
          </button>
          {!kept && (
            <button className="video-row-action" title={t('Remove from Watched')} onClick={() => offerUndo(outOfWatched([video.id]))}>
              <X size={16} />
            </button>
          )}
        </>
      ) : video.gone ? (
        <button className="video-row-action" title={t('Remove')} onClick={() => offerUndo(deletedNow([video.id]))}>
          <X size={16} />
        </button>
      ) : (
        <button
          className="video-row-action"
          title={video.music ? t('Done: remove from Music') : t('Mark as watched')}
          onClick={() => offerUndo(video.music ? outOfMusic([video.id]) : watchedNow([video.id]))}
        >
          <Check size={16} />
        </button>
      )}
      {resting && tile && (
        <GrownCard at={rowRef} onClick={video.gone ? undefined : open} onPointerLeave={(e) => hover.cardLeft(e, rowRef.current?.querySelector('.video-row-open'))}>
          <VideoThumb video={video} opened={opened} moments={moments} />
          {texts(true)}
          <VideoDetails video={video} shows={shows} />
        </GrownCard>
      )}
    </li>
  )
}

// "7 videos · 4 h": the Queue's title and the list's headings
function countAndTime(videos: FeedVideo[]) {
  const seconds = timeLeft(videos)
  const count = plural(videos.length, '{n} video', '{n} videos')
  return seconds > 0 ? `${count} · ${playtimeText(seconds)}` : count
}

// Gives CSS the bar's height, for what's pinned under it. Measured before the
// list loads, so its scroll is put back in the right layout.
function useBarHeight(columnRef: RefObject<HTMLDivElement | null>) {
  useLayoutEffect(() => {
    const column = columnRef.current
    const bar = column?.querySelector<HTMLElement>('.video-toolbar')
    if (!column || !bar) return
    const fit = () => column.style.setProperty('--video-bar-height', `${exactHeight(bar)}px`)
    fit()
    const watch = new ResizeObserver(fit)
    watch.observe(bar)
    return () => watch.disconnect()
  }, [columnRef])
}

// A channel's page opened, closed or switched: the list now in place fades in (user, 2026-12-24,
// mockup video-channel-opening.html A). Not one still loading: its placeholders show at once.
function useLatestFade(listRef: RefObject<HTMLUListElement | null>, latestKey: string, loading: boolean) {
  const last = useRef(latestKey)
  useLayoutEffect(() => {
    if (last.current === latestKey) return
    last.current = latestKey
    const list = listRef.current
    if (!list || loading || !animationsOn()) return
    // Back at a spot further down: not over what's pinned above it (the bar, the folder buttons)
    const pinned = [...(list.closest('.page')?.querySelectorAll('.pinned-bar, .video-chips') ?? [])].map((el) => el.getBoundingClientRect().bottom)
    coverIn(list, Math.max(0, Math.max(...pinned) - list.getBoundingClientRect().top) / currentZoom())
  }, [listRef, latestKey, loading])
}

// "3 more" in a thin line under the cards, where the others open (user, 2027-01-02, mockup
// video-queue-more.html 1A): the Queue, and To watch on a channel's page
function MoreLine({ more, open, onToggle }: { more: number; open: boolean; onToggle: () => void }) {
  return (
    <button className="video-more-line" aria-expanded={open} onClick={onToggle}>
      <span>{open ? t('Show less') : plural(more, '{n} more|one video', '{n} more|several videos')} {open ? <ChevronUp size={14} /> : <ChevronDown size={14} />}</span>
    </button>
  )
}

// How many of the Queue's small cards fit on a line: 5, so 8 videos show with the big ones (user,
// 2026-12-25, mockup video-tab-three-cards.html, Mix A); fewer in a narrow window, more in a wide one
const smallPerRow = (width: number) => (width < 640 ? 3 : width < 1500 ? 5 : 8)
function useSmallPerRow(columnRef: RefObject<HTMLDivElement | null>) {
  const [perRow, setPerRow] = useState(5)
  useLayoutEffect(() => {
    const column = columnRef.current
    if (!column) return
    const fit = () => setPerRow(smallPerRow(column.clientWidth))
    fit()
    const watch = new ResizeObserver(fit)
    watch.observe(column)
    return () => watch.disconnect()
  }, [columnRef])
  return perRow
}

// How many tiles the grid has on a line
function useTilesPerLine(listRef: RefObject<HTMLElement | null>, on: boolean) {
  const [perLine, setPerLine] = useState(4)
  useLayoutEffect(() => {
    const list = listRef.current
    if (!list) return
    const fit = () => setPerLine(getComputedStyle(list).gridTemplateColumns.split(' ').length)
    fit()
    const watch = new ResizeObserver(fit)
    watch.observe(list)
    return () => watch.disconnect()
  }, [listRef, on])
  return perLine
}

// The folder buttons wrap: a divider with nothing after it on its line, or before it, doesn't show
function hideLoneDividers(chips: HTMLElement) {
  // Its place, wherever it still is on its way there (animations.ts glide)
  const topOf = (el: HTMLElement) => el.offsetTop - (el.matches('.gliding') ? parseFloat(getComputedStyle(el).top) || 0 : 0)
  for (const divider of chips.querySelectorAll<HTMLElement>('.video-chip-divider')) {
    const [before, after] = [divider.previousElementSibling, divider.nextElementSibling] as (HTMLElement | null)[]
    const alone = !before || !after || topOf(after) > topOf(divider) + divider.offsetHeight || topOf(before) + before.offsetHeight < topOf(divider)
    divider.classList.toggle('alone', alone)
  }
}

// The folder buttons' height goes to CSS (--chips-height), so the list's headings pin under them. So
// many lines of them that they'd take over a third of the page (a tiny window): they scroll away.
// shown: the page and layout they're drawn anew for ('': none).
function useChipsHeight(chipsRef: RefObject<HTMLElement | null>, shown: string) {
  useLayoutEffect(() => {
    const chips = chipsRef.current
    const main = chips?.parentElement
    const page = chips?.closest<HTMLElement>('.page')
    if (!chips || !main || !page) return
    const fit = () => {
      const height = exactHeight(chips)
      hideLoneDividers(chips)
      const tall = height > page.clientHeight / 3
      chips.classList.toggle('scrolls', tall)
      main.style.setProperty('--chips-height', `${tall ? 0 : height}px`)
    }
    fit()
    const watch = new ResizeObserver(fit)
    watch.observe(chips)
    watch.observe(page)
    return () => {
      watch.disconnect()
      main.style.removeProperty('--chips-height') // a channel's page has no buttons
    }
  }, [chipsRef, shown])
  // A name or a count that changes can move them too, the height staying the same
  useLayoutEffect(() => {
    if (chipsRef.current) hideLoneDividers(chipsRef.current)
  })
}

// A month picked in the More menu scrolls its heading to the top: measured where it is in the list,
// not pinned
function jumpToHeading(list: HTMLElement | null, key: string) {
  const head = list?.querySelector<HTMLElement>(`[data-toc="${CSS.escape(key)}"]`)
  if (!head) return
  head.style.position = 'static'
  head.scrollIntoView({ block: 'start', behavior: animationsOn() ? 'smooth' : 'auto' })
  head.style.position = ''
}

// The Video tab (video.ts). Uses the Games tab's page layout (.games).
interface BottomMessage {
  label: string
  kind?: MessageKind
  restore?: () => void
  skipped?: SkippedLink[]
  under?: BottomMessage
}

function VideoView() {
  const pageRef = useRef<HTMLElement>(null)
  usePage(pageRef)
  const columnRef = useRef<HTMLDivElement>(null)
  useBarHeight(columnRef)
  const perRow = useSmallPerRow(columnRef)
  const feed = useVideoFeed()
  // Old channel sub-folders become your own, once (videoFolders.ts)
  useEffect(() => void convertChannelFolders(), [])
  // Videos sorted before suggestions teach too: their clue filled once the list is loaded
  const cluesFilled = useRef(false)
  useEffect(() => {
    if (!feed || cluesFilled.current) return
    cluesFilled.current = true
    void fillOldClues([...feed.toWatch, ...feed.rewatch, ...feed.music, ...feed.watched])
  }, [feed])
  useNewVideos(feed)
  const { checking, errors } = useChecking()
  // Watched is a page of its own, opened by the bar's clock (user, 2026-12-25): the tab always opens
  // on To watch, on the line and follow last picked on this PC (user, 2026-11-16)
  const [pickedList, storeList] = useState<List>('towatch')
  // A channel's page showing its latest videos (videoChannel.ts), over what was picked
  const { channel: shownLatest, back: cameFrom, latest } = useShownChannel()
  const latestVideos = useLatestVideos(shownLatest, latest, feed)
  // What To watch's buttons picked: all, new, sort (no folder), music, f:<folder>, p:<playlist>. One
  // that's gone, or in Rewatch: All.
  const [storedFilter, storeFilter] = useLocalState(FILTER_KEY, 'all')
  // Where Rewatch's page is (user, 2026-12-31): rewatch (its top), f:<folder> or p:<playlist> in it
  const [shelf, setShelf] = useState('rewatch')
  // Only this channel's videos in the list (channelKey, '' = all), whatever the button picked (user,
  // 2026-12-27). One with nothing left there: all again.
  const [towatchChannel, storeTowatchChannel] = useLocalState(CHANNEL_KEY, '')
  const [watchedChannel, storeWatchedChannel] = useState('') // Watched's own
  // Any other list or line picked closes the channel's page. Rewatch's search is its own: it goes when
  // its page opens or closes, or another of its folders does.
  const setList = (to: List) => {
    hideChannel()
    if ((to === 'rewatch') !== (pickedList === 'rewatch')) setSearch(null)
    if (to !== pickedList) setQueueOpen(false)
    storeList(to)
  }
  // Shows a folder, a playlist or a button's videos, on the page it's on: Rewatch's or To watch
  const setFilter = (to: string) => {
    if (!ofRewatchPage(to)) {
      setList('towatch')
      storeFilter(to)
      return
    }
    setList('rewatch')
    setShelf(to)
    setSearch(null)
  }
  // The list open under the channels' magnifier, Playlists or a folder's ▾ (its id) (VideoPickList)
  const [picking, setPicking] = useState<{ kind: 'channels' | 'playlists' | 'folder'; folder?: string; under: DOMRect } | null>(null)
  const savedOrder = useSectionOrder('towatch')
  const savedRewatchOrder = useSectionOrder('rewatch')
  const [layout, setLayout] = useLocalState<ListLayout>('syncr.video.layout', 'list')
  // "Group by", kept on this PC. By month: from the More menu's Months, until another one is picked or
  // the tab is opened again; monthWanted: the month to scroll to once its heading is there.
  const [savedGroup, saveGroup] = useLocalState<GroupBy>('syncr.video.groupBy', 'newest')
  const [byMonths, setByMonths] = useState(false)
  const monthWanted = useRef<string | null>(null)
  const groupBy: GroupBy = byMonths ? 'months' : savedGroup
  const setGroupBy = (to: GroupBy) => {
    setByMonths(false)
    saveGroup(to)
  }
  const listClass = `video-list${layout === 'grid' ? ' grid' : ''}` // i18n-ok
  const list: List = shownLatest ? 'towatch' : pickedList
  const [adding, setAdding] = useState<string | null>(null) // Add a follow open, with the link it starts with
  const [addingVideos, setAddingVideos] = useState<{ text?: string } | null>(null) // Add videos open (text: links pasted in the tab)
  const [addingPlaylist, setAddingPlaylist] = useState(false)
  const [playlistMenu, setPlaylistMenu] = useState<{ playlist: VideoPlaylist; x: number; y: number } | null>(null)
  const [removingPlaylist, setRemovingPlaylist] = useState<VideoPlaylist | null>(null)
  // A new folder (with where it goes, the row to open to show it, the video to move into it), or a
  // folder to rename
  const [naming, setNaming] = useState<{ parentId: string | null; sub?: boolean; videos?: FeedVideo[]; playlist?: VideoPlaylist } | { folder: VideoFolder } | null>(null)
  const [sorting, setSorting] = useState<string | null>(null) // the folder whose "What goes here…" is open
  const [barMenu, setBarMenu] = useState<{ kind: 'add' | 'more'; x: number; y: number } | null>(null)
  const [channelMenu, setChannelMenu] = useState<{ key: string; x: number; y: number; follow?: VideoFollow } | null>(null)
  // A video's right-click menu (a playlist's video: only the Queue's item, it can't be moved)
  const [moving, setMoving] = useState<{ video: FeedVideo; x: number; y: number; episode?: boolean; latest?: LatestVideo } | null>(null) // latest: a row of a channel's latest videos
  const [followingShown, setFollowingShown] = useState<ShownChannel | null>(null) // Add a follow open for the channel shown
  const [editingFollow, setEditingFollow] = useState<VideoFollow | null>(null) // from a channel's right-click menu
  const [folderMenu, setFolderMenu] = useState<{ folder: VideoFolder; x: number; y: number } | null>(null)
  const [folderPick, setFolderPick] = useState<{ video: FeedVideo; x: number; y: number } | null>(null) // the folder button's list
  const folderButtonOn = useFolderButton()
  // The picked rows (RowPick), the row a Shift+click range starts from, the bar's folder list and
  // the right-click menu for all of them
  const [picks, setPicks] = useState<ReadonlySet<string>>(() => new Set())
  const pickStart = useRef<string | null>(null)
  const [pickFolders, setPickFolders] = useState<{ x: number; y: number } | null>(null)
  const [pickMenu, setPickMenu] = useState<{ x: number; y: number } | null>(null)
  // The message at the bottom for a few seconds (videos filed by Enter), with Undo
  // (and what Add videos added: its skipped links under it, then it stays until closed; under: that
  // one, back once the message shown over it goes)
  const [undo, setUndo] = useState<BottomMessage | null>(null)
  useEffect(() => {
    if (!undo || undo.skipped) return
    const timer = window.setTimeout(() => setUndo(undo.under ?? null), UNDO_MS)
    return () => window.clearTimeout(timer)
  }, [undo])
  async function offerUndo({ label, done }: Undoable) {
    const takeBack = await done
    setUndo((now) => {
      const under = now?.skipped ? now : now?.under
      return { label, under, restore: () => {
        setUndo(under ?? null)
        void takeBack()
      } }
    })
  }
  const [deleting, setDeleting] = useState<VideoFolder | null>(null)
  // Picked videos to delete, once the bar's bin is clicked (asks first: gone on every device)
  const [deletingPicks, setDeletingPicks] = useState<{ videos: FeedVideo[]; skipped: boolean } | null>(null)
  const [listOpen, setListOpen] = useState(false)
  const [markingAll, setMarkingAll] = useState(false)
  const [clearingAll, setClearingAll] = useState(false)
  const closePicking = useCallback(() => setPicking(null), [])
  // The Queue (videoQueue.ts): shown or not, with Rewatch's items or not (More menu)
  const [showQueue, setShowQueue] = useLocalState('syncr.video.showQueue', true)
  const [queueRewatch, setQueueRewatch] = useLocalState('syncr.video.queueRewatch', true)
  const [wholeQueue, setWholeQueue] = useLocalState('syncr.video.wholeQueue', false) // "4 more" pressed
  const [queueOpen, setQueueOpen] = useState(false) // "Show" pressed on Rewatch or Watched, until another page opens
  const [wholeKept, setWholeKept] = useState(false) // the same as wholeQueue on a channel's page, until it's closed
  // The search row (null: closed; the More menu's Search or Ctrl+F opens it)
  const [search, setSearch] = useState<string | null>(null)
  const query = search?.trim() ?? ''
  const searching = !!query
  const searchRef = useRef<HTMLInputElement>(null)

  const queue = useQueue()
  const follows = feed?.follows
  const anyMusic = !!follows?.some((follow) => follow.music) || !!feed?.music.length
  const [storedChannel, storeChannel] = list === 'watched' ? [watchedChannel, storeWatchedChannel] : [towatchChannel, storeTowatchChannel]
  const videos = list === 'towatch' ? feed?.toWatch : list === 'rewatch' ? feed?.rewatch : feed?.watched
  const listRef = useRef<HTMLDivElement>(null) // the list, with the Queue and the buttons over it
  const toc = list === 'towatch' // the Queue, the folder buttons (folderButtons) and filteredRows
  const shelves = list === 'rewatch' // Rewatch's page: its folders like shelves (shelfRows)
  // The list loading counts as a change all at once too: its rows don't grow in when the tab opens
  // (which also put the remembered scroll back to the top, the page being short meanwhile)
  // A drop into or out of the Queue too: its rows are already in place (videoDrag.ts)
  const queueDrops = useQueueDrops()
  const videoLifted = useVideoLifted()
  const latestKey = shownLatest ? channelKey(shownLatest) : ''
  useListItems(listRef, `${list} ${storedFilter} ${shelf} ${storedChannel} ${latestKey} ${latestVideos?.length} ${!!feed} ${queueDrops} ${queueOpen} ${layout} ${groupBy} ${query}`) // a search shows its rows at once
  const tagNew = (video: FeedVideo) => (!!video.fresh || isRecent(video)) && !video.opened && !video.gone && !video.watched
  const anyVideos = !!feed?.toWatch.length || !!feed?.watched.length
  // Under its button, ending at its right edge
  function openBarMenu(kind: 'add' | 'more', button: HTMLElement) {
    const box = button.getBoundingClientRect()
    setBarMenu({ kind, x: box.right, y: box.bottom + 4 })
  }
  // Shows where it went: To watch, all follows
  function showAdded() {
    setList('towatch')
    storeTowatchChannel('')
    // A new video lands in To sort: All or To sort shows it
    if (storedFilter !== 'sort') setFilter('all')
  }
  // Add videos is done: the list shows where they went (kept when the list already shows it), and
  // the message says how many, with the skipped links under it
  function showAddedVideos({ added, skipped }: AddedVideos, folderId: string | null) {
    if (!folderId) showAdded()
    else {
      storeTowatchChannel('')
      // To watch's button of a folder around it shows it too; Rewatch's page only what's right in a folder
      const wider = !ofRewatchPage(folderKey(folderId)) && !shelves && !!folderPicked && isInside(folderId, folderPicked)
      setFilter(wider ? filter : folderKey(folderId))
    }
    const place = folderId ? placeLabel(folderOf(folderId)) : t('To sort')
    const label = plural(added.length, '{n} video added to {place}', '{n} videos added to {place}', { place })
    setUndo(skipped.length ? { label: `${label} · ${plural(skipped.length, '{n} link skipped', '{n} links skipped')}`, skipped } : { label })
  }
  // A link pasted with Ctrl+V anywhere but a text field, the Board or a window, or copied before
  // the shortcut (videoPaste.ts): its line at the bottom, then what to show once it's read
  const pasted = useSyncExternalStore(subscribePaste, pasteLine)
  const nextAction = useSyncExternalStore(subscribePaste, pasteAction)
  useEffect(() => {
    if (!nextAction) return
    pasteActionDone()
    if (nextAction.kind === 'follow') setAdding(nextAction.link)
    else if (nextAction.kind === 'queue') setList('towatch')
    else showAdded()
  })
  useEffect(() => {
    function onPaste(event: ClipboardEvent) {
      // The path, not target.closest: a card that took the paste may have replaced the pasted-on
      // word (a link, bold text), which is then no longer inside anything
      const elsewhere = event.composedPath().some((el) => el instanceof Element && el.matches('input, textarea, select, [contenteditable="true"], .board'))
      if (elsewhere || document.querySelector('.dialog')) return
      const text = event.clipboardData?.getData('text/plain') ?? ''
      // Several YouTube or Twitch links: Add videos, filled in (other links alone: a text, left alone)
      if (linksIn(text).filter(onVideoSite).length > 1) {
        event.preventDefault()
        setAddingVideos({ text })
        return
      }
      const url = linkIn(text)
      if (!url) return
      event.preventDefault()
      void pasteLink(url, false)
    }
    document.addEventListener('paste', onPaste)
    return () => document.removeEventListener('paste', onPaste)
  }, [])
  // The search row with the cursor in it (its text selected when already open): the More menu's Search,
  // or Ctrl+F unless a window is open
  function openSearch() {
    setSearch((now) => now ?? '')
    searchRef.current?.focus() // a new row gets the cursor by itself (autoFocus)
    searchRef.current?.select()
  }
  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (!(e.ctrlKey || e.metaKey) || e.shiftKey || e.altKey || e.key.toLowerCase() !== 'f' || document.querySelector('.dialog')) return
      e.preventDefault()
      openSearch()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])
  // Enter on a video in To sort (enterAction, set below with the list), unless typing or a window or
  // menu is open
  const enterAction = useRef<() => boolean>(() => false)
  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (e.key !== 'Enter' || e.repeat || e.ctrlKey || e.metaKey || e.altKey || e.shiftKey || document.querySelector('.dialog, .context-menu')) return
      if ((e.target as Element).closest?.('input, textarea, select, [contenteditable="true"]')) return
      if (enterAction.current()) e.preventDefault()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])
  // Ctrl+A: picks every video shown (selectAllAction, set below with the list), unless typing or a
  // window or menu is open
  const selectAllAction = useRef<() => void>(() => {})
  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (!(e.ctrlKey || e.metaKey) || e.shiftKey || e.altKey || e.key.toLowerCase() !== 'a' || document.querySelector('.dialog, .context-menu')) return
      if ((e.target as Element).closest?.('input, textarea, select, [contenteditable="true"]')) return
      e.preventDefault()
      selectAllAction.current()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])
  // The picks drop on another list or follow, on Escape (a menu or window open closes first; while
  // dragging, it only puts the drag back), and on a click on empty space in the tab (a scroll bar's
  // isn't a click)
  useEffect(() => {
    pickStart.current = null
    setPicks(new Set())
  }, [list, storedFilter, shelf, storedChannel, latestKey])
  useEffect(() => setWholeKept(false), [latestKey])
  const anyPicked = picks.size > 0
  useEffect(() => {
    if (!anyPicked) return
    const drop = () => {
      pickStart.current = null
      setPicks(new Set())
    }
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && !document.querySelector('.context-menu, .dialog') && !pageRef.current?.querySelector('.lifted') && drop()
    // Pressed and let go on empty space: a press on a row let go elsewhere (trying to drag) keeps them.
    // A menu's line isn't empty space: dropping them first would close the menu before its click
    // (the bar's Move to folder did nothing)
    const outside = (e: Event) => !(e.target as Element).closest('[data-pick], .video-pick-bar, .context-menu')
    let pressedOutside = false
    const onDown = (e: PointerEvent) => (pressedOutside = outside(e))
    const onClick = (e: MouseEvent) => pressedOutside && outside(e) && drop()
    const page = pageRef.current
    window.addEventListener('keydown', onKey)
    page?.addEventListener('pointerdown', onDown)
    page?.addEventListener('click', onClick)
    return () => {
      window.removeEventListener('keydown', onKey)
      page?.removeEventListener('pointerdown', onDown)
      page?.removeEventListener('click', onClick)
    }
  }, [anyPicked])
  // A channel's old folders (from before folders were your own) stay hidden until
  // convertChannelFolders makes them your own, just after the tab opens
  const allFolders = (feed?.folders ?? []).filter((folder) => !folder.channel)
  const folders = list !== 'watched' ? allFolders : []
  // Rewatch is at the bottom, not among the folders by name; Music is a list of its own; Added by you's show with your others
  const foldersIn = (parentId: string | null) => folders.filter((folder) => folder.parentId === parentId && !builtIn(folder.id))
  // Folders inside one, in the buttons' order (dragged there, user 2026-12-09): Rewatch's in its old list's
  const inSavedOrder = (parentId: string, inside: VideoFolder[]) =>
    inOrder(parentId === REWATCH ? savedRewatchOrder : savedOrder, inside.map((folder) => folder.id)).flatMap((id) => inside.filter((folder) => folder.id === id))
  const foldersInside = (id: string) => inSavedOrder(id, allFolders.filter((folder) => folder.parentId === id))
  const rewatchIds = inRewatch(allFolders)
  const videosIn = (folderId: string) => (rewatchIds.has(folderId) ? feed?.rewatch ?? [] : videos ?? []).filter((video) => video.folderId === folderId)
  // The videos after this one among those shown with it (siblings), for ⏭: never one that's gone,
  // nor a watched one (as in playlists), except in Watched where they all are, and in Rewatch
  const upNextOf = (video: FeedVideo, siblings: FeedVideo[]) => (): UpNext[] =>
    siblings.slice(siblings.indexOf(video) + 1).filter((other) => !other.gone && (list === 'watched' || other.again || !other.watched)).map((other) => ({ video: other }))
  // The rows shown in this render that can be picked: a pick whose row went (watched, moved...)
  // no longer counts. Watched too (user, 2026-11-23).
  const pickRows = new Map<string, { video: FeedVideo; episode: boolean }>()
  const dropPicks = () => {
    pickStart.current = null
    setPicks((now) => (now.size ? new Set() : now))
  }
  // Ctrl+click: one more or one less · Shift+click: from the last clicked row to this one, in the
  // order shown (Ctrl+Shift adds that range to the others), like Windows' file lists
  function clickPick(e: React.MouseEvent, key: string) {
    const order = [...(listRef.current?.querySelectorAll<HTMLElement>('[data-pick]') ?? [])].map((row) => row.dataset.pick!)
    const from = pickStart.current && order.includes(pickStart.current) ? order.indexOf(pickStart.current) : -1
    if (e.shiftKey && from >= 0) {
      const to = order.indexOf(key)
      const range = order.slice(Math.min(from, to), Math.max(from, to) + 1)
      setPicks((now) => new Set([...(e.ctrlKey || e.metaKey ? now : []), ...range]))
      return
    }
    pickStart.current = key
    setPicks((now) => {
      const next = new Set(now)
      if (!e.shiftKey && next.has(key)) next.delete(key)
      else next.add(key)
      return next
    })
  }
  function pickOf(video: FeedVideo, playlistId?: string, queued?: string): RowPick | undefined {
    if (video.gone) return undefined
    const key = rowKey(video.id, playlistId, queued)
    pickRows.set(key, { video, episode: !!playlistId })
    return { on: picks.has(key), many: picks.size > 1, click: clickPick, drop: dropPicks, menu: (x, y) => setPickMenu({ x, y }), drag: dragPicks }
  }
  // ---------- A channel's latest videos (videoChannel.ts) ----------
  // A click on a channel's name. The page's back button then goes back to what shows now, unless this
  // is already a channel's page (then where that one was opened from).
  const openChannel = (video: FeedVideo) =>
    openLatest({ platform: video.platform, channelId: video.channelId, name: video.channel, icon: video.channelIcon ?? channelOf(channelKey(video)).icon })
  function openLatest(channel: ShownChannel) {
    if (shownLatest && channelKey(shownLatest) === channelKey(channel)) return
    showChannel(channel, shownLatest ? null : { list, filter: storedFilter })
  }
  function closeChannel() {
    const filter = cameFrom?.filter ?? storedFilter
    setList(cameFrom?.list === 'watched' || cameFrom?.list === 'rewatch' ? cameFrom.list : 'towatch')
    storeFilter(filter)
  }
  // How to undo what the + button did, for a second click on it (a video added by mistake doesn't
  // stay in To sort)
  const undoAdds = useRef(new Map<string, () => Promise<void>>())
  const beingAdded = useRef(new Set<string>()) // a quick second click doesn't add it twice (its undo would be lost)
  const inQueueNow = ({ video, inLists }: Pick<LatestVideo, 'video' | 'inLists'>) => inLists && !video.watched && queue.some((entry) => entry.id === video.id)
  async function toggleQueued(one: LatestVideo) {
    const { video, listed, inLists } = one
    if (inQueueNow(one)) {
      const undoAdd = undoAdds.current.get(video.id)
      undoAdds.current.delete(video.id)
      // Sorted or started since: it only leaves the Queue
      if (undoAdd && !video.folderId && !video.opened) await undoAdd()
      else leaveQueue([video.id])
      return
    }
    if (beingAdded.current.has(video.id)) return
    undoAdds.current.delete(video.id)
    if (shownLatest && (!inLists || video.watched)) {
      const { platform, channelId: id, name, icon } = shownLatest
      beingAdded.current.add(video.id)
      try {
        undoAdds.current.set(video.id, await addLatest({ platform, id, name, icon }, listed, inLists))
      } finally {
        beingAdded.current.delete(video.id)
      }
    }
    addToQueue(video.id)
  }
  // Its line in the right-click menu: the button's own, so a watched one can go on too
  const latestQueueItem = (one: LatestVideo): MenuItem => ({
    label: inQueueNow(one) ? t('Remove from queue') : t('Add to queue'),
    icon: inQueueNow(one) ? ListX : ListPlus,
    onClick: () => void toggleQueued(one),
  })
  const queuePlace = () => <><ListStart size={14} className="video-place-queue" /><span>{t('In the Queue')}</span></>
  // Where a video of yours is, after its date
  function latestPlace(one: Omit<LatestVideo, 'listed'>): ReactNode {
    const { video, inLists, playlist } = one
    const folder = folderOf(video.folderId)
    if (video.watched && !video.again) return <><Check size={14} className="video-seen" /><span>{t('Watched')}</span></>
    if (inQueueNow(one)) return queuePlace()
    if (!inLists) return null
    if (playlist) return <><ListVideo size={14} /><span title={playlist}>{playlist}</span></>
    if (folder && folder.id !== ADDED) return <>{folder.id === REWATCH ? <Repeat size={14} /> : folderIcon(folder, 'video-place-folder')}<span title={placeLabel(folder)}>{placeLabel(folder)}</span></>
    if (video.music) return <><Music size={14} /><span>{t('Music')}</span></>
    return <><Inbox size={14} /><span>{t('To sort')}</span></>
  }
  const videoRow = (video: FeedVideo, siblings: FeedVideo[]) => (
    <VideoRow key={video.id} video={video} tile={layout === 'grid'} isNew={tagNew(video)} lastWatched={video.again && !(searching && layout === 'grid')} after={upNextOf(video, siblings)} toQueue={toQueue(video)} toRewatch={toRewatch(video)} toFolder={shelfVideo(video)} pick={pickOf(video)} folderButton={folderButtonOf(video)} place={shelves && searching ? latestPlace({ video, inLists: true }) : oneChannel && filter === 'all' && inTheQueue.has(video.id) && queuePlace()} onChannel={openChannel} onMenu={(x, y) => setMoving({ video, x, y })} offerUndo={offerUndo} />
  )
  // The folder button on hover (Settings → Video): videos you can sort, in To watch and Rewatch. It
  // names the video's folder, unless that's the one picked. A list's rows only.
  const folderButtonOf = (video: FeedVideo): FolderButton | undefined => {
    if (!folderButtonOn || list === 'watched' || video.gone) return undefined
    const folder = video.folderId && video.folderId !== ADDED && video.folderId !== MUSIC ? folderOf(video.folderId) : undefined
    const shown = folder && filter !== `f:${folder.id}` && !(folder.id === REWATCH && filter === 'rewatch')
    return {
      name: shown ? placeLabel(folder) : undefined,
      icon: shown && !builtIn(folder.id) ? folderIcon(folder, 'video-row-folder-icon') : undefined,
      open: folderPick?.video.id === video.id,
      onOpen: (box) => setFolderPick({ video, x: box.right, y: box.bottom + 4 }),
    }
  }
  const folderName = (folder: VideoFolder) => (folder.id === REWATCH ? t('Rewatch') : folder.name)
  // A folder as menus, messages and windows name it (Rewatch and Music: their name). Its icon, where
  // one can show, comes apart: folderIcon
  const placeLabel = (folder: VideoFolder | undefined) => (!folder ? '' : folder.id === MUSIC ? t('Music') : folderName(folder))
  const folderIcon = (folder: VideoFolder, className?: string) => <FolderIcon icon={folderIconName(folder)} color={folder.color} className={className} />
  // In its circle, as on its button and its heading
  const folderIconBox = (folder: VideoFolder) => <span className={`video-toc-icon of-folder${folder.tinted ? '' : ' plain'}`} style={folderCircleStyle(folder.color, folder.tinted)}><FolderIcon icon={folderIconName(folder)} /></span>
  // The search: a video shows when its title (DeArrow's or YouTube's) or channel matches, or the name
  // of its playlist or of a folder it's in (a name that matches shows all of it)
  const nameHit = (name: string) => searchMatches(query, [name])
  function folderHit(folderId: string | null | undefined) {
    for (let folder = allFolders.find((other) => other.id === folderId); folder; folder = allFolders.find((other) => other.id === folder!.parentId)) {
      if (nameHit(folderName(folder))) return true
    }
    return false
  }
  const found = (video: FeedVideo, playlist?: VideoPlaylist) =>
    !searching || searchMatches(query, [video.title, video.originalTitle, video.channel]) || (playlist ? nameHit(playlist.name) || folderHit(placeOf(playlist)) : folderHit(video.folderId))
  // Every folder to choose from, each under its parent and one step right per level, in the
  // buttons' order
  type FolderChoice = { folder: VideoFolder; depth: number }
  function folderChoices(level: VideoFolder[], depth = 0): FolderChoice[] {
    return level.flatMap((folder) => {
      const inside = allFolders.filter((other) => other.parentId === folder.id)
      return [{ folder, depth }, ...folderChoices(inSavedOrder(folder.id, inside), depth + 1)]
    })
  }
  // A folder's line in a Move to folder list
  const folderLine = ({ folder, depth }: FolderChoice): MenuItem => ({ label: folder.name, iconNode: folderIcon(folder), indent: depth })
  // To watch's folders, in the buttons' order (those in the old Added by you too). Rewatch isn't one of
  // them: it has its own line, Add to Rewatch (user, 2026-12-31)
  function ownFolderChoices() {
    const tops = allFolders.filter((folder) => (!folder.parentId || folder.parentId === ADDED) && !builtIn(folder.id))
    return folderChoices(inOrder(savedOrder, tops.map((folder) => folder.id)).flatMap((id) => tops.filter((folder) => folder.id === id)))
  }
  // Rewatch's, for what's in it and for Add to Rewatch's side list
  const rewatchChoices = () => folderChoices(foldersInside(REWATCH))
  const isRewatch = (of: { folderId?: string | null }) => !!of.folderId && rewatchIds.has(of.folderId)
  // Add videos' "Put them in": To watch's folders, then Rewatch with its own (not Music's: only songs go
  // there), and it starts on the folder picked (Rewatch's button: Rewatch), else To sort ('')
  const addPlaces = () => [...ownFolderChoices(), ...folderChoices(allFolders.filter((folder) => folder.id === REWATCH))].map(({ folder, depth }) => ({ id: folder.id, label: placeLabel(folder), depth }))
  function addStart() {
    const picked = filter === 'rewatch' ? REWATCH : filter.startsWith('f:') ? filter.slice(2) : ''
    return addPlaces().some((place) => place.id === picked) ? picked : ''
  }
  // A playlist's Move to folder list: To watch's folders, or Rewatch's for one in it
  function playlistFolderItems(playlist: VideoPlaylist): MenuItem[] {
    const top = isRewatch(playlist) ? REWATCH : null
    return [
      ...(top ? rewatchChoices() : ownFolderChoices()).map((choice): MenuItem => ({
        ...folderLine(choice),
        checked: choice.folder.id === placeOf(playlist),
        onClick: () => void changePlaylist(playlist.id, { folderId: choice.folder.id }),
      })),
      { label: t('New folder…'), icon: FolderPlus, divider: true, onClick: () => setNaming({ parentId: top, playlist }) },
      // One kept in the old Added by you shows as in no folder
      ...(placeOf(playlist) && placeOf(playlist) !== ADDED && placeOf(playlist) !== REWATCH ? [{ label: t('Remove from folder'), icon: FolderOutput, divider: true, onClick: () => void changePlaylist(playlist.id, { folderId: top }) }] : []),
    ]
  }

  // One video's folders (its menu), or the picked ones' (the bar). All music or none, all of Rewatch's
  // or none (pickedFolders).
  function videoFolderItems(moved: FeedVideo[], onDone?: () => void): MenuItem[] {
    const [video] = moved
    // A music video: Music's folders only
    const choices = video.music ? folderChoices(allFolders.filter((folder) => folder.parentId === MUSIC)) : isRewatch(video) ? rewatchChoices() : ownFolderChoices()
    return choices.map((choice): MenuItem => ({
      ...folderLine(choice),
      checked: moved.every((other) => other.folderId === choice.folder.id),
      onClick: () => {
        for (const other of moved) void moveToFolder(other, choice.folder.id)
        onDone?.()
      },
    }))
  }
  // Where a video's own folders are (null: To watch), and where one goes out of its folder: Rewatch's stay in Rewatch
  const folderHome = (video: FeedVideo) => (video.music ? MUSIC : isRewatch(video) ? REWATCH : null)
  const outOfFolder = (video: FeedVideo) => (isRewatch(video) ? REWATCH : null)
  // One video's Move to folder list: in its right-click menu and under its folder button
  function moveToItems(video: FeedVideo): MenuItem[] {
    const suggested = suggestedItem(video)
    const folders = videoFolderItems([video])
    return [
      ...suggested,
      ...folders.map((item, index) => (index === 0 && suggested.length ? { ...item, divider: true } : item)),
      { label: t('New folder…'), icon: FolderPlus, divider: true, onClick: () => setNaming({ parentId: folderHome(video), videos: [video] }) },
      ...(video.folderId && video.folderId !== REWATCH ? [{ label: t('Remove from folder'), icon: FolderOutput, divider: true, onClick: () => void moveToFolder(video, outOfFolder(video)) }] : []),
    ]
  }
  // ---------- In and out of Rewatch (user, 2026-12-31, mockup video-rewatch.html 3B) ----------
  // Each says where it went, with Undo. name: a folder just made isn't in the list yet.
  const rewatchIcon = <Repeat size={15} className="video-toc-rewatch" />
  function addToRewatch(videos: FeedVideo[], folderId = REWATCH, name = placeLabel(folderOf(folderId)), stayed: Stayed[] = [], back?: () => void) {
    const label = videos.length > 1 || stayed.length
      ? plural(videos.length, '{n} video added to {place}', '{n} videos added to {place}', { place: name })
      : folderId === REWATCH ? t('Added to Rewatch') : t('Added to {name}', { name })
    const move = async () => {
      const before = await Promise.all(videos.map(async (video) => ({ videoId: video.id, place: await moveToFolder(video, folderId) })))
      return async () => {
        await putPlacesBack(before)
        back?.()
      }
    }
    return offerUndo({ label: withStayed(label, stayed), done: move() })
  }
  // Dragged onto the bar's Rewatch place (videoDrag.ts): none for a video that can't go there or is in it.
  // One of the Queue's leaves it, as onto a folder: Undo puts it back there too.
  const toRewatch = (video: FeedVideo, queued?: boolean) =>
    video.music || video.gone || isRewatch(video) ? undefined
      : () => addToRewatch([video], undefined, undefined, undefined, queued ? () => backInQueue(queue, [video.id], []) : undefined)
  // Dragged onto one of Rewatch's folders, on its page or in its path: it leaves the list, so it says where
  // it went, with Undo (mockup video-rewatch.html 6A). None for To watch's: their buttons show it.
  const shelfVideo = (video: FeedVideo) => !isRewatch(video) ? undefined
    : (folderId: string | null) => offerUndo({
        label: t('Moved to {name}', { name: placeLabel(folderOf(folderId)) }),
        done: moveToFolder(video, folderId).then((place) => () => putPlacesBack([{ videoId: video.id, place }])),
      })
  // One of the Queue's, its cards open on Rewatch's page: the same, or added to Rewatch. It leaves the
  // Queue, Undo puts it back.
  const queuedToShelf = (video: FeedVideo) => (folderId: string | null) => {
    const back = () => backInQueue(queue, [video.id], [])
    if (!isRewatch(video)) return addToRewatch([video], folderId ?? undefined, undefined, undefined, back)
    return offerUndo({
      label: t('Moved to {name}', { name: placeLabel(folderOf(folderId)) }),
      done: moveToFolder(video, folderId).then((place) => async () => {
        await putPlacesBack([{ videoId: video.id, place }])
        back()
      }),
    })
  }
  const pullPlaylist = (playlist: VideoPlaylist) => (e: React.PointerEvent<HTMLElement>) =>
    dragPlaylist(e, playlist.id, placeOf(playlist), playlistInRewatch(playlist)
      ? { toFolder: (folderId) => movePlaylist(playlist, folderId, t('Moved to {name}', { name: placeLabel(folderOf(folderId)) })) }
      : { toRewatch: () => playlistToRewatch(playlist) })
  // One of Rewatch's folders, on its page: their order (Rewatch's own level has its own, as nestInto says), into
  // another or up the path. Searching mixes the levels: no order then.
  const pullShelf = (folder: VideoFolder) => (e: React.PointerEvent<HTMLElement>) => dragShelf(e, {
    from: folder.parentId,
    canNest: (target) => canNestInto(folder, target),
    nest: (target) => offerUndo({
      label: t('Moved to {name}|folder', { name: placeLabel(folderOf(target)) }),
      done: nestInto(folder, target).then(() => () => moveFolder(folder.id, folder.parentId)),
    }),
    reorder: searching ? undefined
      : (ids) => void (folder.parentId === REWATCH ? saveSectionOrder('rewatch', withLevelOrder(savedRewatchOrder, ids)) : saveSectionOrder('towatch', withLevelOrder(savedOrder, ids))),
  })
  function removeFromRewatch(videos: FeedVideo[]) {
    const seen = videos.filter(watchedBefore)
    const place = !seen.length ? t('To sort') : seen.length === videos.length ? t('Watched|list') : null
    const label = !place ? plural(videos.length, '{n} video removed from Rewatch', '{n} videos removed from Rewatch')
      : videos.length === 1 ? t('Moved to {name}', { name: place })
      : plural(videos.length, '{n} video moved to {place}', '{n} videos moved to {place}', { place })
    void offerUndo({ label, done: outOfRewatch(videos) })
  }
  function movePlaylist(playlist: VideoPlaylist, folderId: string | null, label: string) {
    const back = () => changePlaylist(playlist.id, { folderId: playlist.folderId ?? null })
    return offerUndo({ label, done: changePlaylist(playlist.id, { folderId }).then(() => back) })
  }
  const playlistToRewatch = (playlist: VideoPlaylist, folderId = REWATCH, name = placeLabel(folderOf(folderId))) =>
    movePlaylist(playlist, folderId, folderId === REWATCH ? t('Added to Rewatch') : t('Added to {name}', { name }))
  function folderToRewatch(folder: VideoFolder, folderId = REWATCH) {
    const name = placeLabel(folderOf(folderId))
    void offerUndo({
      label: folderId === REWATCH ? t('Added to Rewatch|folder') : t('Added to {name}|folder', { name }),
      done: nestInto(folder, folderId).then(() => () => moveFolder(folder.id, folder.parentId)),
    })
  }
  // Back among To watch's folders, with what's in it: its videos watched before are in Watched too
  function folderOutOfRewatch(folder: VideoFolder) {
    const seen = allIn(folder).filter((video) => !video.watched && watchedBefore(video)).map((video) => video.id)
    const move = async () => {
      const untick = seen.length ? await tickAgain(seen) : null
      await moveFolder(folder.id, null)
      return async () => {
        await moveFolder(folder.id, folder.parentId)
        await untick?.()
      }
    }
    void offerUndo({ label: t('Moved to {name}|folder', { name: t('To watch') }), done: move() })
  }
  // Its line in the right-click menus: a click puts it in right away, the side list is only for choosing a
  // folder. onNew: with "New folder…". fits: whether a folder can take it (3 levels at most).
  function addToRewatchItem(add: (folderId: string) => void, { onNew, fits, ...more }: Partial<MenuItem> & { onNew?: () => void; fits?: (folderId: string) => boolean } = {}): MenuItem {
    const items = [
      ...rewatchChoices().map((choice): MenuItem => {
        const full = !!fits && !fits(choice.folder.id)
        return { ...folderLine(choice), disabled: full, hint: full ? t('3 levels at most') : undefined, onClick: () => add(choice.folder.id) }
      }),
      ...(onNew ? [{ label: t('New folder…'), icon: FolderPlus, divider: true, onClick: onNew }] : []),
    ]
    return {
      label: t('Add to Rewatch'),
      iconNode: rewatchIcon,
      onClick: () => add(REWATCH),
      ...(items.length && !more.disabled && { submenu: { title: t('Add to Rewatch'), items } }),
      ...more,
    }
  }
  const removeFromRewatchItem = (onClick: () => void): MenuItem => ({ label: t('Remove from Rewatch'), icon: FolderOutput, onClick })
  // A video's: none for a song (it stays in Music)
  function rewatchVideoItem(video: FeedVideo): MenuItem[] {
    if (video.music) return []
    if (isRewatch(video)) return [removeFromRewatchItem(() => removeFromRewatch([video]))]
    return [addToRewatchItem((folderId) => addToRewatch([video], folderId), {
      onNew: () => setNaming({ parentId: REWATCH, videos: [video] }),
      ...(video.gone && { disabled: true, hint: t('No longer available') }),
    })]
  }
  // ---------- Suggestions (videoSuggest.ts) ----------
  // Only for a video in To sort (no folder, or the old Added by you), never a song or a playlist's
  const inToSort = (video: FeedVideo) => !(list === 'watched' && video.watched) && !video.music && (!video.folderId || video.folderId === ADDED)
  const suggestionOf = (video: FeedVideo) => (feed && inToSort(video) ? suggestFolder(feed.suggest, clueOf(video)) : null)
  // "What goes here…" (VideoFolderSorting.tsx): only for folders that may be suggested (not in Rewatch
  // or Music)
  const sortingItem = (folderId: string, label: string): MenuItem[] =>
    feed?.suggestFolders.some((folder) => folder.id === folderId) ? [{ label, icon: FolderCog, onClick: () => setSorting(folderId) }] : []
  // Why, short: "in 🌲 Outdoors · same channel + “hike”, “island”"
  function reasonOf(suggestion: Suggestion) {
    const parent = folderOf(folderOf(suggestion.folderId)?.parentId ?? null)
    const why = clueReason({ sameChannel: suggestion.sameChannel, words: [suggestion.yourWords, suggestion.learnedWords] })
    return [parent ? t('in {name}', { name: placeLabel(parent) }) : '', why].filter(Boolean).join(' · ')
  }
  // The ✦ line, first in a video's menu and its folder lists: the suggested folder and why
  function suggestedItem(video: FeedVideo): MenuItem[] {
    const suggestion = suggestionOf(video)
    const folder = suggestion && folderOf(suggestion.folderId)
    if (!suggestion || !folder) return []
    const reason = reasonOf(suggestion)
    return [{ label: folder.name, icon: WandSparkles, iconNode: folderIcon(folder), detail: reason, hint: t('Suggested: {reason}. Enter on the video does the same.', { reason }), onClick: () => void fileSuggested([video]) }]
  }
  // A video its folder filed by itself, first in its menu: why, back to To sort (with Undo), what
  // goes in the folder. Also once opened (the ✦ on the video is gone then), not once watched.
  function filedItems(video: FeedVideo): MenuItem[] {
    const { filed, folderId } = video
    if (!filed || !folderId || video.watched) return []
    return [
      { label: filedReason(filed), icon: Sparkle, info: true },
      { label: t('Back to To sort'), icon: Undo2, onClick: () => void backToSort(video) },
      ...sortingItem(folderId, t('What goes in {name}…', { name: folderOf(folderId)?.name ?? '' })),
    ]
  }
  async function backToSort(video: FeedVideo) {
    const place = await moveToFolder(video, null)
    setUndo({
      label: t('Moved to {name}', { name: t('To sort') }),
      restore: () => {
        setUndo(null)
        void putPlacesBack([{ videoId: video.id, place }])
      },
    })
  }
  // Each video into its suggested folder (Enter, the ✦ line), with Undo. Those without one stay.
  async function fileSuggested(videos: FeedVideo[]) {
    const moves = videos.flatMap((video) => {
      const suggestion = suggestionOf(video)
      return suggestion ? [{ video, folderId: suggestion.folderId }] : []
    })
    if (!moves.length) {
      setUndo({ kind: 'info', label: videos.length > 1 ? t('No suggestion for these: right-click to pick a folder') : t('No suggestion for this one: right-click to pick a folder') })
      return
    }
    const before = await Promise.all(moves.map(async ({ video, folderId }) => ({ videoId: video.id, place: await moveToFolder(video, folderId) })))
    const folder = folderOf(moves[0].folderId)
    setUndo({
      label: moves.length === 1 && folder ? t('Moved to {name}', { name: placeLabel(folder) }) : plural(moves.length, '{n} video moved', '{n} videos moved'),
      restore: () => {
        setUndo(null)
        void putPlacesBack(before)
      },
    })
  }
  // The picked videos' folder list: the ✦ line sends each to its own suggestion (only when some have one)
  function pickedSuggestedItem(): MenuItem[] {
    const some = pickedVideos.filter((video) => suggestionOf(video)).length
    if (!some) return []
    return [{
      label: t('Each to its suggested folder'),
      icon: WandSparkles,
      detail: some < pickedVideos.length ? plural(some, '{n} has one', '{n} have one') : undefined,
      hint: t('Enter does the same'),
      onClick: () => {
        void fileSuggested(pickedVideos)
        dropPicks()
      },
    }]
  }
  const allIn = (folder: VideoFolder): FeedVideo[] => [...videosIn(folder.id), ...foldersIn(folder.id).flatMap(allIn)]
  // Playlists, each at the top or in one of your own folders (one deleted: the top).
  // In To watch and Rewatch: they're your own lists, not a channel's.
  const playlists = toc || shelves ? feed?.playlists ?? [] : []
  const placeOf = (playlist: VideoPlaylist) => folders.find((other) => other.id === playlist.folderId)?.id ?? null
  const playlistsIn = (folderId: string | null) => playlists.filter(({ playlist }) => placeOf(playlist) === folderId)
  const allPlaylistsIn = (folder: VideoFolder): typeof playlists => [...playlistsIn(folder.id), ...foldersIn(folder.id).flatMap(allPlaylistsIn)]
  // Those in this folder or one inside it (Rewatch's too), as its videos (filterVideos)
  const playlistsInside = (ancestor: string) => playlists.filter(({ playlist }) => isInside(placeOf(playlist), ancestor))
  const playlistInRewatch = (playlist: VideoPlaylist) => !!playlist.folderId && rewatchIds.has(playlist.folderId)
  // A playlist's videos its button counts: those left to watch; in Rewatch all, like Rewatch's own
  const playlistCounted = ({ playlist, videos: episodes }: (typeof playlists)[number]) =>
    playlistInRewatch(playlist) ? episodes : episodes.filter((video) => !video.watched)
  // The playlist picked: its heading, then its videos in the chosen order (its watched
  // videos stay in it). Dragged by its heading into your own folders.
  function playlistRows({ playlist, videos: episodes }: (typeof playlists)[number]): ReactNode[] {
    // Searching: its matching videos (all when its name or folder matches); its counts stay whole
    const shownEpisodes = episodes.filter((video) => found(video, playlist) && ofChannel(video))
    if (searching && !shownEpisodes.length && !nameHit(playlist.name) && !folderHit(placeOf(playlist))) return []
    const nextUp = episodes.find((video) => !video.watched)
    // In Rewatch: when one of its videos was last watched
    const inRewatch = !!playlist.folderId && rewatchIds.has(playlist.folderId)
    const lastAt = inRewatch ? Math.max(0, ...episodes.map((video) => video.watchedAt ?? 0)) : 0
    const watchedCount = t('{watched} of {total} watched', { watched: episodes.filter((video) => video.watched).length, total: episodes.length })
    return [
      <HeadingRow
        key={playlist.id}
        id={playlist.id}
        heading={playlist.id}
        // Dimmed when it doesn't check for new videos (an old, finished one)
        icon={
          <span
            className={playlist.keepChecking ? 'video-follow-icon video-folder-icon' : 'video-follow-icon video-folder-icon not-checking'}
            title={playlist.keepChecking ? t('Checks for new videos once a day') : t('Doesn’t check for new videos')}
          >
            <ListVideo size={15} />
          </span>
        }
        title={playlist.name}
        logo={<VideoLogo platform="youtube" />}
        count={episodes.length}
        countText={lastAt ? `${watchedCount} · ${lastWatchedText(lastAt)}` : watchedCount}
        onMenu={(x, y) => setPlaylistMenu({ playlist, x, y })}
        onPointerDown={pullPlaylist(playlist)}
        card={{ videos: episodes }}
        actions={
          <>
            <button
              className={`video-row-action${playlist.newestFirst ? ' on' : ''}`}
              aria-pressed={!!playlist.newestFirst}
              title={orderButtonTitle(playlist)}
              onClick={() => void changePlaylist(playlist.id, { newestFirst: !playlist.newestFirst })}
            >
              <ArrowDownUp size={16} />
            </button>
            <button
              className="video-row-action"
              disabled={!nextUp}
              title={nextUp ? t('Play the next video') : t('Nothing to watch')}
              onClick={() => {
                if (!nextUp) return
                playVideo(nextUp, playlist.id)
                void markOpened(nextUp.id)
              }}
            >
              <Play size={16} />
            </button>
          </>
        }
      />,
      ...shownEpisodes.map((video) => <VideoRow key={`${playlist.id} ${video.id}`} video={video} tile={layout === 'grid'} isNew={tagNew(video)} playlistId={playlist.id} lastWatched={inRewatch} toQueue={toQueue(video)} pick={pickOf(video, playlist.id)} onChannel={openChannel} onMenu={(x, y) => setMoving({ video, x, y, episode: true })} offerUndo={offerUndo} />),
    ]
  }
  // The Queue, in its order; To watch's folders and playlists also keep theirs (loose videos only show
  // here). Holds To watch's videos, its playlists', Music's (user, 2026-11-18: tagged with the music
  // note) and Rewatch's (tagged rewatch) unless switched off (More menu).
  function queueCandidates() {
    const where = new Map<string, { video: FeedVideo; playlist?: VideoPlaylist; rewatch?: boolean }>()
    if (!feed || !showQueue) return where
    for (const video of feed.toWatch) where.set(video.id, { video })
    if (queueRewatch) for (const video of feed.rewatch) if (!where.has(video.id)) where.set(video.id, { video, rewatch: true })
    for (const video of feed.music) if (!where.has(video.id)) where.set(video.id, { video })
    for (const { playlist, videos: episodes } of feed.playlists) {
      const ofRewatch = !!playlist.folderId && rewatchIds.has(playlist.folderId)
      if (ofRewatch && !queueRewatch) continue
      for (const video of episodes) if (!where.has(video.id)) where.set(video.id, { video, playlist, rewatch: ofRewatch })
    }
    return where
  }
  const candidates = queueCandidates()
  const queued = queue.flatMap(({ id }) => {
    const entry = candidates.get(id)
    return entry && !entry.video.watched && !entry.video.gone ? [entry] : []
  })
  // The Queue's videos To watch's search keeps (⏭ still goes through the whole Queue). Rewatch's and
  // Watched's search only their own list.
  const queueSearched = searching && toc
  const queuedShown = queueSearched ? queued.filter(({ video, playlist }) => found(video, playlist)) : queued
  // A video the Queue would show, not in it yet, can be dragged into it (user, 2026-11-18)
  const toQueue = (video: FeedVideo) =>
    candidates.has(video.id) && (!video.watched || !!video.again) && !video.gone && !queue.some((entry) => entry.id === video.id)
  // ⏭ from a Queue row goes on in the order shown once it plays: opened, it goes first (the others
  // after it as they are), except music, which keeps its place (videoPlayer.ts)
  const queueAfter = (video: FeedVideo) => (video.music ? queued.slice(queued.findIndex((entry) => entry.video === video) + 1) : queued.filter((entry) => entry.video !== video))
  // Its big cards and one line of small ones; the others behind "4 more" (searching: all that match)
  const queueRoom = BIG_CARDS + perRow
  const queueWhole = wholeQueue || queueSearched
  function queueInside() {
    const id = 'queue'
    return (queueWhole ? queuedShown : queuedShown.slice(0, queueRoom)).map(({ video, playlist, rewatch: ofRewatch }, index) => (
      <VideoRow
        key={`${id} ${video.id}`}
        video={video}
        tile
        isNew={false}
        playlistId={playlist?.id}
        queued={id}
        big={index < BIG_CARDS}
        ofRewatch={ofRewatch}
        from={playlist?.name}
        after={() => queueAfter(video).map((entry) => ({ video: entry.video, playlistId: entry.playlist?.id }))}
        toRewatch={playlist ? undefined : toRewatch(video, true)}
        toFolder={shelves ? queuedToShelf(video) : undefined}
        pick={pickOf(video, playlist?.id, id)}
        onChannel={openChannel}
        onMenu={(x, y) => setMoving({ video, x, y, episode: !!playlist })}
        offerUndo={offerUndo}
      />
    ))
  }
  // The Queue, above the folder buttons and the list (user, 2026-12-25, mockup
  // video-tab-three-cards.html, Mix A): the next three as big cards, then one line of small ones, in
  // List too. Dragged in videoDrag.ts, which needs how many small ones a line has and how many show.
  // On Rewatch and Watched only its title, so the top line stays as it is on every page (user, 2026-12-31,
  // mockup video-same-frame.html C); a click on it opens it (user, 2027-01-02, mockup video-queue-more.html 2A)
  function queueBoxOf() {
    const more = queuedShown.length - queueRoom
    const open = toc || queueOpen
    const title = (
      <>
        <span className="video-toc-icon video-toc-queue"><ListStart size={18} /></span>
        <span className="video-text">
          <span className="video-title">{t('Queue')}</span>
          {queuedShown.length > 0 && <span className="video-meta">{countAndTime(queuedShown.map(({ video }) => video))}</span>}
        </span>
      </>
    )
    return (
      <ul
        className={`video-list video-cards video-queue-top${toc ? '' : open ? ' unfolded' : ' folded'}`}
        style={{ '--per-row': perRow } as CSSProperties}
        data-per-row={perRow}
        data-room={queueWhole ? undefined : queueRoom}
      >
        <li className="video-queue-head">
          {toc ? title : (
            <button className="video-queue-fold" aria-expanded={open} title={open ? t('Hide') : t('Show')} onClick={() => setQueueOpen(!open)}>
              {title}
              {open ? <ChevronUp size={15} /> : <ChevronDown size={15} />}
            </button>
          )}
        </li>
        {open && queueInside()}
        {open && more > 0 && !queueSearched && <li className="video-queue-rest"><MoreLine more={more} open={wholeQueue} onToggle={() => setWholeQueue(!wholeQueue)} /></li>}
        {open && !queuedShown.length && <li className="video-queue-drop" data-queue-head="">{t('The Queue is empty. Drag a video here.')}</li>}
      </ul>
    )
  }
  // A playlist's videos to start over: those watched or opened (Rewatch's own videos always do by themselves)
  const startOverIds = (episodes: FeedVideo[]) => episodes.filter((video) => video.watched || video.opened).map((video) => video.id)
  // A video's own item: added at the bottom, or taken out (grayed for what can't go on: watched,
  // no longer available)
  function queueVideoItem(video: FeedVideo): MenuItem {
    if (queue.some((entry) => entry.id === video.id)) return { label: t('Remove from queue'), icon: ListX, onClick: () => leaveQueue([video.id]) }
    const why = video.watched && !video.again ? t('Already watched') : video.gone ? t('No longer available') : undefined
    return { label: t('Add to queue'), icon: ListPlus, disabled: !!why, hint: why, onClick: () => queueVideo(video) }
  }
  function queueVideo(video: FeedVideo) {
    void watchAgain(video) // the Queue never shows watched ones
    addToQueue(video.id)
  }
  // The row's ✓ or ↩ (none once it's gone from the site)
  function watchVideoItem(video: FeedVideo): MenuItem[] {
    if (video.gone || (video.again && video.watched)) return []
    if (video.watched) return [{ label: t('Back to To watch'), icon: Undo2, onClick: () => void setWatched(video.id, false) }]
    if (video.music) return [{ label: t('Done'), icon: Check, hint: t('Done: remove from Music'), onClick: () => void offerUndo(outOfMusic([video.id])) }]
    return [{ label: t('Mark as watched'), icon: Check, onClick: () => void offerUndo(watchedNow([video.id])) }]
  }
  // A video's "Open in browser", only here since its row's ↗ went (user, 2026-11-30); none once it's gone from the site
  function openVideoItem(video: FeedVideo): MenuItem[] {
    if (video.gone) return []
    return [{ label: t('Open in browser'), icon: ExternalLink, onClick: () => { openLink(video.url); void markOpened(video.id) } }]
  }
  const queueItem: MenuItem = {
    label: t('Queue'),
    icon: ListStart,
    divider: true,
    checked: showQueue,
    hint: t('Videos to go on with, at the top of the list'),
    onClick: () => setShowQueue(!showQueue),
  }
  const queueRewatchItem: MenuItem = {
    label: t('Rewatch items in the Queue'),
    icon: Repeat,
    checked: queueRewatch,
    disabled: !showQueue,
    hint: !showQueue ? t('Queue hidden') : t('Rewatch’s videos in To watch’s Queue too'),
    onClick: () => setQueueRewatch(!queueRewatch),
  }
  // A channel's waiting screen at its videos' start (the player's ⏩, DECISIONS.md "VOD start skip"):
  // the same switch as in its follow window, and forgetting what it learned
  const startSkipItems = (follow: VideoFollow): MenuItem[] => [
    {
      label: t('Skip the waiting screen by itself'),
      icon: ChevronsRight,
      divider: true,
      checked: !!follow.autoSkip,
      disabled: !!follow.music,
      hint: follow.music ? t('Not for music videos') : !follow.startLooks?.length ? t('Once it has learned the waiting screen: until then the skip button shows') : undefined,
      onClick: () => void setFollowStartSkip(follow.id, { autoSkip: !follow.autoSkip }),
    },
    {
      label: t('Forget waiting screen'),
      icon: Eraser,
      disabled: !follow.startLooks?.length,
      hint: !follow.startLooks?.length ? t('Nothing learned yet') : undefined,
      onClick: () => void setFollowStartSkip(follow.id, { startLooks: [] }),
    },
  ]
  // A channel's picture, or its line in the magnifier's list: its own actions, then its waiting screen (followed ones only)
  function channelItems(key: string, follow: VideoFollow | undefined): MenuItem[] {
    const [platform, channelId] = key.split(' ')
    const channel: ShownChannel = { platform: platform as ShownChannel['platform'], channelId, ...channelOf(key) }
    const address = channelAddress(channel)
    return [
      { label: t('Latest videos'), icon: SquarePlay, onClick: () => openLatest(channel) },
      follow
        ? { label: t('Edit follow…'), icon: Pencil, onClick: () => setEditingFollow(follow) }
        : { label: t('Follow…'), icon: UserPlus, onClick: () => setFollowingShown(channel) },
      { label: t('Open in browser'), icon: ExternalLink, disabled: !address, hint: address ? undefined : t('Its address isn’t known'), onClick: () => address && openLink(address) },
      ...(follow ? startSkipItems(follow) : []),
    ]
  }
  const startOverItem = (ids: string[]): MenuItem => ({
    label: t('Start over'),
    icon: RotateCcw,
    disabled: !ids.length,
    hint: ids.length ? undefined : t('Nothing watched yet'),
    onClick: () => void offerUndo(startedOver([...new Set(ids)])),
  })
  // A loose video in To watch's Queue shows only there (user: not twice); in a folder or playlist it
  // stays in place too (their order matters), and so does any with its channel picked (channelVideos)
  const inQueueOnly = new Set(list === 'towatch' ? queued.flatMap(({ video, playlist, rewatch: ofRewatch }) => (playlist || ofRewatch || video.folderId ? [] : [video.id])) : [])
  // ---------- To watch: the buttons and the list ----------
  // The buttons pick what the list shows (storedFilter), "Group by" how it's split (videoGroups.ts),
  // latest added first in each group. All = every video to watch but Rewatch's, Music's and the
  // playlists' (each has its own place).
  const towatchBase = toc ? (feed?.toWatch ?? []).filter((video) => !inQueueOnly.has(video.id)) : []
  const songs = toc ? feed?.music ?? [] : []
  // The channels count and show the Queue's loose videos too (user, 2026-12-22): a channel whose
  // videos are all queued would be missing
  const channelVideos = toc ? [...(feed?.toWatch ?? []), ...songs] : []
  const folderOf = (id: string | null) => allFolders.find((folder) => folder.id === id)
  // This folder or one inside it
  function isInside(folderId: string | null, ancestor: string) {
    for (let folder = folderOf(folderId); folder; folder = folderOf(folder.parentId)) if (folder.id === ancestor) return true
    return false
  }
  // Your own folders at the top (those in the old Added by you too), in the order dragged
  const topFolders = [...foldersIn(null), ...foldersIn(ADDED)]
  const topOrder = inOrder(savedOrder, topFolders.map((folder) => folder.id))
  const newFolderInside = (folder: VideoFolder) => setNaming({ parentId: folder.id, sub: true })
  // One level up (one right in Rewatch: Remove from Rewatch instead). At the top it lands just after the folder it was in.
  function moveOut(folder: VideoFolder) {
    const parent = folderOf(folder.parentId)
    if (!parent) return
    const to = parent.parentId === ADDED ? null : parent.parentId
    if (to === null) {
      const next = topOrder.filter((id) => id !== folder.id)
      next.splice(next.indexOf(parent.id) + 1, 0, folder.id)
      void saveSectionOrder('towatch', next)
    }
    void moveFolder(folder.id, to)
  }
  const ownFolderIds = new Set(allFolders.filter((folder) => !builtIn(folder.id)).map((folder) => folder.id))
  // New: the latest first, whatever their folder. They're in the other lists too, with their dot.
  const newIds = useNewList(towatchBase, tagNew, toc && !shownLatest && storedFilter === 'new')
  const inTheQueue = new Set(queued.map(({ video }) => video.id))
  const newOnes = towatchBase
    .filter((video) => newIds.has(video.id) && !video.opened && !video.gone && !video.watched && !inTheQueue.has(video.id))
  // None left: back to All
  // On Rewatch's page: its top, a folder or a playlist in it
  const ofRewatchPage = (key: string) =>
    key === 'rewatch' || (key.startsWith('f:') && rewatchIds.has(key.slice(2))) ||
    (key.startsWith('p:') && !!feed?.playlists.some(({ playlist }) => playlist.id === key.slice(2) && playlistInRewatch(playlist)))
  const filterOk = (key: string) =>
    !ofRewatchPage(key) && (key === 'all' || key === 'sort' || (key === 'music' && anyMusic) || (key === 'new' && newOnes.length > 0) ||
    (key.startsWith('f:') && ownFolderIds.has(key.slice(2))) ||
    (key.startsWith('p:') && !!feed?.playlists.some(({ playlist }) => playlist.id === key.slice(2))))
  // Before the list loads, keep what was picked (it isn't known yet whether it's still there)
  const filter = shelves ? (!feed || ofRewatchPage(shelf) ? shelf : 'rewatch') : !feed || filterOk(storedFilter) ? storedFilter : 'all'
  const lit = filter // the lit button
  // The channel whose page shows (user, 2026-12-26, mockup video-channel-page.html 1A): like Watched,
  // without the Queue and the folder buttons
  const pageKey = shownLatest ? latestKey : null
  // Its videos in To watch, the Queue's too, over its latest ones (user, 2026-12-27, mockup
  // video-channel-filter.html 3A): one line of them, the others behind "4 more" (searching: all that match)
  const kept = channelVideos.filter((video) => channelKey(video) === pageKey).sort((a, b) => b.addedAt - a.addedAt)
  const keptShown = kept.filter((video) => found(video))
  const keptRef = useRef<HTMLUListElement>(null)
  const keptRoom = useTilesPerLine(keptRef, keptShown.length > 0)
  const unsorted = (video: FeedVideo) => !video.folderId || video.folderId === ADDED
  function filterVideos(key: string): FeedVideo[] {
    if (key === 'new') return newOnes
    if (key === 'sort') return towatchBase.filter(unsorted)
    if (key === 'music') return songs
    if (key.startsWith('f:')) {
      // A folder in Music holds songs
      const id = key.slice(2)
      const from = isInside(id, MUSIC) ? songs : towatchBase
      return from.filter((video) => !!video.folderId && isInside(video.folderId, id))
    }
    return towatchBase
  }
  const playlistShown = filter.startsWith('p:') ? feed?.playlists.find(({ playlist }) => playlist.id === filter.slice(2)) : undefined
  const folderPicked = filter === 'rewatch' ? REWATCH : filter.startsWith('f:') ? filter.slice(2) : null
  // The folder Rewatch's page is in (a playlist's: the one it's in)
  const shelfAt = folderPicked ?? (playlistShown ? placeOf(playlistShown.playlist) : null) ?? REWATCH
  // The channels of what the button picked shows, the latest added first (user, 2026-12-08), each with
  // its videos there; Watched's, the latest watched first. In All the Queue's loose ones too (user, 2026-12-22), or a channel whose videos
  // are all queued would be missing.
  const channelsHere = new Map<string, FeedVideo[]>()
  if (!shelves && pageKey === null) {
    const here = !toc ? feed?.watched ?? []
      : playlistShown ? playlistShown.videos
      : filter === 'all' ? feed?.toWatch ?? []
      : [...filterVideos(filter), ...(folderPicked ? playlistsInside(folderPicked).flatMap(playlistCounted) : [])]
    for (const video of toc ? [...here].sort((a, b) => b.addedAt - a.addedAt) : here) {
      const others = channelsHere.get(channelKey(video))
      if (others) others.push(video)
      else channelsHere.set(channelKey(video), [video])
    }
  }
  const oneChannel = channelsHere.has(storedChannel) ? storedChannel : ''
  const ofChannel = (video: FeedVideo) => !oneChannel || channelKey(video) === oneChannel
  const channelGone = !!feed && !shelves && pageKey === null && !!storedChannel && !oneChannel
  useEffect(() => {
    if (channelGone) storeChannel('')
  }, [channelGone])
  // Rewatch's page: the videos right in the folder shown; searching, all of Rewatch's
  const listed = shelves ? (searching ? (feed?.rewatch ?? []).filter((video) => found(video)) : playlistShown ? [] : videosIn(shelfAt))
    : !toc || playlistShown || shownLatest ? []
    : (oneChannel && filter === 'all' ? feed?.toWatch ?? [] : filterVideos(filter)).filter((video) => found(video) && ofChannel(video))
  const months = byMonth(listed) // the More menu's Months
  const groups = groupVideos(listed, groupBy, channelKey)
  const listOrder = groups.flatMap((group) => group.videos) // ⏭ goes on through the groups
  // What Mark all as watched marks: what the list shows (user, 2026-11-06), with the Queue's in All.
  // Not songs (ticked, they're gone for good) or a playlist's.
  const notMarked = !!playlistShown || filter === 'music' || (filter.startsWith('f:') && isInside(filter.slice(2), MUSIC))
  const shownIds = filter === 'all' ? undefined : new Set(filterVideos(filter).map((video) => video.id))
  const markable = !toc || shownLatest || notMarked ? []
    : (videos ?? []).filter((video) => (!shownIds || shownIds.has(video.id)) && found(video) && ofChannel(video))
  // Watched: one plain list, watched last on top (⏭ goes on through it); what Clear watched videos clears
  const watchedShown = list === 'watched' ? (videos ?? []).filter((video) => found(video) && ofChannel(video)) : []
  // A picked folder's playlists, after its videos (user, 2026-12-09). Searching: those whose name or a
  // video matches; a channel picked: those with a video of it.
  const playlistFound = ({ playlist, videos: episodes }: (typeof playlists)[number]) =>
    (!searching && !oneChannel) || episodes.some((video) => found(video, playlist) && ofChannel(video)) || (!oneChannel && nameHit(playlist.name))
  const pickedPlaylists = toc && folderPicked ? playlistsInside(folderPicked).filter(playlistFound) : []
  const playlistRow = ({ playlist, videos: episodes }: (typeof playlists)[number]) => (
    <PlaylistRow
      key={`playlist ${playlist.id}`}
      playlist={playlist}
      episodes={episodes}
      inRewatch={playlistInRewatch(playlist)}
      isNew={!playlistInRewatch(playlist) && episodes.some((video) => !video.watched && tagNew(video))}
      onOpen={() => setFilter(`p:${playlist.id}`)}
      onMenu={(x, y) => setPlaylistMenu({ playlist, x, y })}
      onPointerDown={pullPlaylist(playlist)}
    />
  )
  function filteredRows(): ReactNode[] {
    if (playlistShown) return playlistRows(playlistShown)
    return [...groupRows(), ...(pickedPlaylists.length ? [
      <HeadingRow
        key="playlists"
        id="playlists"
        heading="playlists"
        icon={<span className="video-toc-icon"><ListVideo size={18} /></span>}
        title={t('Playlists')}
        count={pickedPlaylists.length}
        countText={plural(pickedPlaylists.length, '{n} playlist', '{n} playlists')}
      />,
      ...pickedPlaylists.map(playlistRow),
    ] : [])]
  }
  // Rewatch's page (VideoShelves.tsx): the folders and playlists of the folder shown, then the videos
  // right in it. Searching: whatever matches, wherever it is in Rewatch.
  function shelfRows(): ReactNode[] {
    if (playlistShown && !searching) return playlistRows(playlistShown)
    const inside = searching ? allFolders.filter((folder) => folder.id !== REWATCH && rewatchIds.has(folder.id) && nameHit(folder.name)) : foldersInside(shelfAt)
    const lists = searching ? playlistsInside(REWATCH).filter(playlistFound) : playlistsIn(shelfAt)
    return [
      ...inside.map((folder) => (
        <ShelfRow
          key={`folder ${folder.id}`}
          id={folder.id}
          name={folder.name}
          icon={folderIcon(folder)}
          videos={[...allIn(folder), ...allPlaylistsIn(folder).flatMap(({ videos: episodes }) => episodes)]}
          onOpen={() => setFilter(folderKey(folder.id))}
          onMenu={(x, y) => setFolderMenu({ folder, x, y })}
          onDrag={pullShelf(folder)}
        />
      )),
      ...lists.map(playlistRow),
      ...((inside.length || lists.length) && listed.length && groupBy === 'newest' ? [
        <li key="loose" className="video-group video-page-head">
          <h3>{searching ? t('Videos') : shelfAt === REWATCH ? t('In no folder') : t('Only in {name}', { name: folderName(folderOf(shelfAt)!) })}</h3>
          <span className="video-meta">{plural(listed.length, '{n} video', '{n} videos')}</span>
        </li>,
      ] : []),
      ...groupRows(),
    ]
  }
  // Watched's or Rewatch's own line, in the folder buttons' place and look (user, 2026-12-31, mockup
  // video-same-frame.html C): one step back (from the page's top: To watch), where you are, then Rewatch's
  // search box or Watched's channels. Rewatch's path: each folder a click away, and a place to drop on.
  function pageLine() {
    const places: PagePlace[] = shelves ? [
      ...foldersOpen(shelfAt).map((folder): PagePlace => ({
        key: folderKey(folder.id),
        icon: folder.id === REWATCH ? <span className="video-toc-icon plain video-toc-rewatch"><Repeat size={18} /></span> : folderIconBox(folder),
        name: folderName(folder),
        count: allIn(folder).length + allPlaylistsIn(folder).reduce((sum, { videos: episodes }) => sum + episodes.length, 0),
        folder: folder.id,
        onOpen: () => setFilter(folderKey(folder.id)),
        onMenu: folder.id === REWATCH ? undefined : (x, y) => setFolderMenu({ folder, x, y }),
      })),
      ...(playlistShown ? [{ key: filter, icon: <span className="video-toc-icon plain"><ListVideo size={18} /></span>, name: playlistShown.playlist.name, count: playlistShown.videos.length, onOpen: () => {} }] : []),
    ] : [{ key: 'watched', icon: <span className="video-toc-icon plain"><History size={18} /></span>, name: t('Watched|list'), count: feed?.watched.length ?? 0, onOpen: () => storeChannel('') }]
    const up = places.at(-2)
    return (
      <VideoChips box={chipsRef} lit={places[places.length - 1].key} channel={oneChannel ? `c:${oneChannel}` : null}>
        <div className="video-chip-line">
          <BackButton onClick={up ? up.onOpen : () => setList('towatch')} title={up ? t('Back to {name}', { name: up.name }) : t('Back to your videos')} />
          <PagePath places={places} />
          {shelves ? searchBox() : channelFaces()}
        </div>
      </VideoChips>
    )
  }
  const tocIcon = (icon: ReactNode) => <span className="video-toc-icon">{icon}</span>
  // A group's name and icon. Newest: none, the lit button says it.
  function groupHead({ key, videos: inside }: VideoGroup<FeedVideo>): { icon: ReactNode; title: string } | null {
    if (groupBy === 'months') return { icon: tocIcon(<CalendarDays size={18} />), title: monthLabel(key) }
    if (groupBy === 'length') return { icon: tocIcon(<Clock size={18} />), title: lengthLabel(key) }
    if (groupBy === 'channel' && !oneChannel) return { icon: <ChannelPicture src={inside[0].channelIcon} />, title: inside[0].channel }
    return null
  }
  function groupRows(): ReactNode[] {
    return groups.flatMap((group) => {
      const head = groupHead(group)
      const id = `group ${groupBy} ${group.key}` // i18n-ok
      return [
        ...(head ? [
          <HeadingRow
            key={id}
            id={id}
            heading={group.key}
            icon={head.icon}
            title={head.title}
            count={group.videos.length}
            countText={countAndTime(group.videos)}
          />,
        ] : []),
        ...group.videos.map((video) => videoRow(video, listOrder)),
      ]
    })
  }
  // The Queue shows (searching: only with a video that matches), but on a channel's page
  const queueTop = pageKey === null && showQueue && (!queueSearched || queuedShown.length > 0)

  const latestShown = (latestVideos ?? []).filter(({ video }) => found(video))
  const latestOnes = latestShown.map(({ video }) => video)
  const latestRows = () => latestShown.map((one) => (
    <VideoRow
      key={`latest ${one.video.id}`} // i18n-ok
      video={one.video}
      tile={layout === 'grid'}
      isNew={one.inLists && tagNew(one.video)}
      kept
      after={upNextOf(one.video, latestOnes)}
      place={latestPlace(one)}
      latest={{ inLists: one.inLists, queued: inQueueNow(one), onQueue: () => void toggleQueued(one) }}
      onMenu={(x, y) => setMoving({ video: one.video, x, y, episode: !!one.playlist, latest: one })}
      offerUndo={offerUndo}
    />
  ))
  function keptBox() {
    const more = keptShown.length - keptRoom
    return (
      <>
        <div className="video-page-head">
          <h3>{t('To watch')}</h3>
          <span className="video-meta">{countAndTime(keptShown)}</span>
        </div>
        <ul className="video-list grid" ref={keptRef}>
          {(wholeKept || searching ? keptShown : keptShown.slice(0, keptRoom)).map((video) => (
            <VideoRow
              key={video.id}
              video={video}
              tile
              ofPage
              isNew={tagNew(video)}
              after={upNextOf(video, keptShown)}
              toQueue={toQueue(video)}
              toRewatch={toRewatch(video)}
              pick={pickOf(video)}
              place={latestPlace({ video, inLists: true })}
              onMenu={(x, y) => setMoving({ video, x, y })}
              offerUndo={offerUndo}
            />
          ))}
        </ul>
        {more > 0 && !searching && <MoreLine more={more} open={wholeKept} onToggle={() => setWholeKept(!wholeKept)} />}
        <div className="video-page-head">
          <h3>{t('Latest videos')}</h3>
        </div>
      </>
    )
  }
  const keptOnPage = keptShown.length > 0 ? keptBox() : null
  const rows = shownLatest ? latestRows() : toc ? filteredRows() : shelves ? shelfRows() : watchedShown.map((video) => videoRow(video, watchedShown))
  const nothingShown = !rows.length

  const chipsRef = useRef<HTMLElement>(null)
  useChipsHeight(chipsRef, pageKey === null ? `${list} ${layout}` : '')
  // After them: the Queue and the buttons have their heights when the list's scroll is put back
  useListScroll(pageRef, shownLatest ? CHANNEL_LIST : list, shownLatest ? !!latestVideos : !!feed, shownLatest ? latestKey : list === 'towatch' ? `${storedFilter} ${storedChannel} ${groupBy}` : shelves ? `${shelf} ${groupBy}` : storedChannel)
  const latestLoading = !latest.error && (latest.loading || !latestVideos)
  const rowsRef = useRef<HTMLUListElement>(null)
  // After the scroll: the fade covers what shows
  useLatestFade(rowsRef, latestKey, !!shownLatest && latestLoading && nothingShown)
  useLatestFade(keptRef, latestKey, false)
  // ---------- The folder buttons (user, 2026-12-25, mockups video-tab-redesign-2.html 3 and
  // video-folder-buttons.html A, A, A; a column of names before) ----------
  // The folders open: the one shown (its playlist's), those it's in, from the top one
  function foldersOpen(id: string | null) {
    const open: VideoFolder[] = []
    for (let folder = folderOf(id); folder && folder.id !== ADDED; folder = folderOf(folder.parentId)) open.unshift(folder)
    return open
  }
  const pickedPath = shownLatest ? [] : foldersOpen(folderPicked ?? (filter === 'music' ? MUSIC : null) ?? (playlistShown ? placeOf(playlistShown.playlist) : null))
  // The lit button: the top folder's for anything in it, which its name then says ("Trips › Norway")
  const topPicked = pickedPath.length ? folderKey(pickedPath[0].id) : null
  // A video dragged rests on that folder: its list opens to take it (videoDrag.ts)
  const openedByDrag = useOpenedByDrag()
  // One button: a click shows what it holds
  function chip(key: string, icon: ReactNode, label: string, videos: FeedVideo[], more: {
    drop?: string // a video dragged onto it goes into this folder ('': out of its folder)
    folder?: VideoFolder // the folder it is: with others or playlists inside, it has a ▾
    opens?: string // the folder whose list opens while a dragged video rests on it
    reorder?: (e: React.PointerEvent<HTMLElement>) => void
    block?: string // the folder's id, among those of its line it can be dragged between
    nest?: string // a folder dragged onto it goes inside this one (videoDrag.ts dragFolder)
    onMenu?: (x: number, y: number) => void
    noDot?: boolean // new videos inside, but no blue dot on it
  } = {}) {
    // Something in it is what the list shows: its name and count, after the folder's
    const inIt = topPicked === key && lit !== key
    const shown = !inIt ? videos : playlistShown ? playlistCounted(playlistShown) : folderVideos(pickedPath[pickedPath.length - 1])
    const names = inIt ? [label, ...pickedPath.slice(1).map((folder) => folder.name), ...(playlistShown ? [playlistShown.playlist.name] : [])] : [label]
    const holds = more.folder && (foldersInside(more.folder.id).length > 0 || playlistsIn(more.folder.id).length > 0)
    return (
      <VideoChip
        key={key}
        id={key}
        lit={lit === key || inIt}
        open={holds && (openedByDrag ?? (picking?.kind === 'folder' ? picking.folder : null)) === more.folder!.id}
        inside={holds ? { title: t('What’s inside'), onOpen: (under) => setPicking({ kind: 'folder', folder: more.folder!.id, under }) } : undefined}
        aria-pressed={lit === key || inIt}
        title={shown.length ? `${names.join(' › ')}\n${countAndTime(shown)}` : names.join(' › ')}
        data-drop-folder={more.drop}
        data-opens={more.opens}
        data-block={more.block}
        data-nest={more.nest}
        onPointerDown={more.reorder}
        onClick={() => {
          if (lit === key) storeChannel('') // pressed again: every channel
          setFilter(key)
        }}
        onContextMenu={more.onMenu && ((e) => {
          e.preventDefault()
          more.onMenu!(e.clientX, e.clientY)
        })}
      >
        {icon}
        {inIt && <span className="video-chip-from"><span>{label}</span><ChevronRight size={14} /></span>}
        <span className="video-chip-name">{names[names.length - 1]}</span>
        {!more.noDot && shown.some(tagNew) && <span className="video-new-mark" title={t('New videos')} />}
        <span className="video-chip-count">{decimal(shown.length, 0)}</span>
      </VideoChip>
    )
  }
  // How many levels a folder takes with those inside it (shown or not)
  const folderHeight = (folder: VideoFolder): number =>
    1 + Math.max(0, ...allFolders.filter((other) => other.parentId === folder.id).map(folderHeight))
  // A folder dragged onto another's button (user 2026-12-09): not into itself or one inside
  // it, nor where it already is, nor Music's; 3 levels at most with what's inside it (else it's
  // just reordered). Rewatch's button takes it too.
  function canNestInto(folder: VideoFolder, target: string) {
    if (target === folder.parentId || isInside(target, folder.id) || isInside(target, MUSIC)) return false
    return (target === REWATCH ? 0 : folderLevel(allFolders, target)) + folderHeight(folder) <= MAX_LEVELS
  }
  // Last inside its new folder (both levels saved whole: those never dragged have no place yet)
  async function nestInto(folder: VideoFolder, target: string) {
    const name = target === REWATCH ? 'rewatch' : 'towatch' // i18n-ok
    const inside = inSavedOrder(target, allFolders.filter((other) => other.parentId === target && other.id !== folder.id))
    const saved = name === 'rewatch' ? savedRewatchOrder : savedOrder
    const leaving = name === (folder.parentId === REWATCH ? 'rewatch' : 'towatch') ? (topOrder.includes(folder.id) ? topOrder : foldersInside(folder.parentId!).map((other) => other.id)) : []
    void saveSectionOrder(name, withLastInside(withLevelOrder(saved, leaving), inside.map((other) => other.id), folder.id))
    await moveFolder(folder.id, target)
  }
  // Its videos and those of the playlists in it, as their lines count them (user, 2026-12-09)
  const folderVideos = (folder: VideoFolder) => [...filterVideos(folderKey(folder.id)), ...playlistsInside(folder.id).flatMap(playlistCounted)]
  // Pressed and dragged, by its button or its line in a list
  const dragOf = (folder: VideoFolder) => (e: React.PointerEvent<HTMLElement>) => dragFolder(e, {
    reorder: (ids) => void saveSectionOrder('towatch', withLevelOrder(savedOrder, ids)),
    canNest: (target) => canNestInto(folder, target),
    nest: (target) => void nestInto(folder, target),
  })
  const folderChip = (folder: VideoFolder) =>
    chip(folderKey(folder.id), folderIconBox(folder), folder.name, folderVideos(folder), {
      folder,
      drop: folder.id,
      opens: foldersInside(folder.id).length ? folder.id : undefined,
      reorder: dragOf(folder),
      block: folder.id,
      nest: folder.id,
      onMenu: (x, y) => setFolderMenu({ folder, x, y }),
    })
  // The list under a folder's ▾ (user, 2026-12-31, mockup video-rewatch.html 2A): all of it, then its
  // folders at every level, each with what's in it, and their playlists after them. Music's folders stay
  // as they are: no drops, no drags (songs only move by their menu, other videos can't go there).
  function insideLines(folder: VideoFolder): PickLine[] {
    const ofMusic = isInside(folder.id, MUSIC)
    const lineOf = (of: VideoFolder, more: Partial<PickLine>): PickLine => {
      const videos = folderVideos(of)
      return {
        key: folderKey(of.id),
        name: of.name,
        icon: folderIconBox({ ...of, tinted: false }), // no circle, as in the menus: the names line up
        count: decimal(videos.length, 0),
        isNew: videos.some(tagNew),
        ...(ofMusic ? {} : { drop: of.id, nest: of.id }),
        ...more,
      }
    }
    const inIt = (of: VideoFolder): PickLine[] => [
      ...foldersInside(of.id).map((one) => lineOf(one, {
        inside: inIt(one),
        ...(ofMusic ? {} : { block: one.id, onDrag: dragOf(one) }),
        onMenu: (x, y) => {
          setPicking(null)
          setFolderMenu({ folder: one, x, y })
        },
      })),
      ...playlistsIn(of.id).map(playlistLine),
    ]
    return [
      lineOf(folder, { name: t('All of {name}', { name: placeLabel(folder) }), icon: <span className="video-toc-icon plain"><Layers size={18} /></span>, divider: true }),
      ...inIt(folder),
    ]
  }
  const music = allFolders.find((folder) => folder.id === MUSIC)
  // Music opens from the More menu (user, 2026-12-25, mockup video-tab-redesign-2.html): its button only
  // shows while it, or a folder in it, is what the list shows
  const newSongs = !!feed?.music.some(tagNew)
  // The playlists in no folder of yours (those in the old Added by you too)
  const loosePlaylists = playlists.filter(({ playlist }) => !placeOf(playlist) || placeOf(playlist) === ADDED)
  const groupNames: Record<GroupBy, () => string> = { newest: () => t('Newest|group'), length: () => t('Length'), channel: () => t('Channel'), months: () => t('Month|group') }
  // In the More menu (user, 2026-12-27: hardly used)
  const groupByItem = (): MenuItem => ({
    label: t('Group by'),
    icon: ListTree,
    detail: groupNames[groupBy](),
    detailRight: true,
    disabled: !(toc || shelves) || !!playlistShown || !!shownLatest,
    hint: !(toc || shelves) || shownLatest ? t('Only in To watch') : playlistShown ? t('These keep their own order') : undefined,
    submenu: {
      title: t('Group by'),
      items: [
        { label: groupNames.newest(), icon: ListIcon, hint: t('One list, the latest added first'), checked: groupBy === 'newest', onClick: () => setGroupBy('newest') },
        { label: groupNames.length(), icon: Clock, hint: t('By the time they take'), checked: groupBy === 'length', onClick: () => setGroupBy('length') },
        { label: groupNames.channel(), icon: Users, hint: t('A group per channel'), checked: groupBy === 'channel', onClick: () => setGroupBy('channel') },
      ],
    },
  })
  const playlistsLit = loosePlaylists.some(({ playlist }) => lit === `p:${playlist.id}`)
  // Its button's place, measured once as the list opens
  const dropFolder = openedByDrag ? folderOf(openedByDrag) : undefined
  const droppingUnder = useMemo(
    () => (openedByDrag ? chipsRef.current?.querySelector(`[data-opens="${CSS.escape(openedByDrag)}"]`)?.getBoundingClientRect() : undefined),
    [openedByDrag],
  )
  const droppingInto = dropFolder && droppingUnder ? { folder: dropFolder, under: droppingUnder } : null
  function folderButtons() {
    return (
      <VideoChips box={chipsRef} lit={playlistsLit ? 'playlists' : topPicked ?? lit} channel={oneChannel ? `c:${oneChannel}` : null}>
        <div className="video-chip-line">
          {/* Its dot is its icon; not there with nothing new */}
          {newOnes.length > 0 && chip('new', <span className="video-toc-icon plain"><span className="video-new-mark" /></span>, t('New|videos'), newOnes, { noDot: true })}
          {chip('all', <span className="video-toc-icon plain"><Layers size={18} /></span>, t('All|videos'), towatchBase)}
          {chip('sort', <span className="video-toc-icon plain video-toc-sort"><Inbox size={18} /></span>, t('To sort'), filterVideos('sort'), { drop: '' })}
          {anyMusic && topPicked === 'music' && chip('music', <span className="video-toc-icon plain"><Music size={18} /></span>, t('Music'), songs, {
            folder: music,
            onMenu: (x, y) => music && setFolderMenu({ folder: music, x, y }),
          })}
          <span className="video-chip-divider" />
          {topOrder.flatMap((id) => topFolders.find((one) => one.id === id) ?? []).map(folderChip)}
          <VideoChip id="add" className="ghost" title={t('New folder')} onClick={() => setNaming({ parentId: null })}>
            <span className="video-toc-icon plain"><Plus size={18} /></span>
            <span className="video-chip-name">{t('Folder')}</span>
          </VideoChip>
          {/* A list under the button */}
          {loosePlaylists.length > 0 && (
            <VideoChip
              id="playlists"
              lit={playlistsLit}
              open={picking?.kind === 'playlists'}
              className="ghost"
              aria-haspopup="menu"
              aria-expanded={picking?.kind === 'playlists'}
              onClick={(e) => setPicking({ kind: 'playlists', under: e.currentTarget.getBoundingClientRect() })}
            >
              <span className="video-toc-icon plain"><ListVideo size={18} /></span>
              <span className="video-chip-name">{t('Playlists')}</span>
              <ChevronDown size={14} />
            </VideoChip>
          )}
          {channelFaces()}
        </div>
        {droppingInto && <VideoPickList key={droppingInto.folder.id} dropping under={droppingInto.under} lines={insideLines(droppingInto.folder)} lit={lit} onPick={() => {}} onClose={() => {}} />}
      </VideoChips>
    )
  }
  const channelFaces = () => faces.length > 0 && (
    <>
      <span className="video-chip-divider" />
      <VideoFaces
        channels={faces}
        picked={oneChannel}
        finding={picking?.kind === 'channels'}
        onPick={storeChannel}
        onMenu={openChannelMenu}
        onFind={(under) => setPicking({ kind: 'channels', under })}
      />
    </>
  )
  const faces: Face[] = [...channelsHere].map(([key, inside]) => ({
    key,
    name: inside[0].channel,
    icon: inside[0].channelIcon,
    count: inside.length,
    title: `${inside[0].channel}\n${countAndTime(inside)}`,
    isNew: inside.some(tagNew),
  }))
  const openChannelMenu = (key: string, x: number, y: number) => void followOf(key).then((follow) => setChannelMenu({ key, x, y, follow }))
  function playlistLine(entry: (typeof playlists)[number]): PickLine {
    const counted = playlistCounted(entry)
    return {
      key: `p:${entry.playlist.id}`,
      name: entry.playlist.name,
      icon: <span className="video-toc-icon plain"><ListVideo size={18} /></span>,
      count: decimal(counted.length, 0),
      isNew: counted.some(tagNew),
      onMenu: (x, y) => {
        setPicking(null)
        setPlaylistMenu({ playlist: entry.playlist, x, y })
      },
    }
  }
  // What the magnifier (channels), Playlists ▾ or a folder's ▾ lists
  const pickLines = ({ kind, folder }: NonNullable<typeof picking>): PickLine[] =>
    kind === 'folder' ? insideLines(folderOf(folder!)!)
      : kind === 'playlists' ? loosePlaylists.map((entry) => ({ ...playlistLine(entry), icon: <span className="video-toc-icon"><ListVideo size={18} /></span> }))
      : faces.map(({ key, name, icon, count, isNew }) => ({
          key: `c:${key}`,
          name,
          icon: <ChannelPicture src={icon} />,
          count: decimal(count, 0),
          isNew,
          onMenu: (x, y) => {
            setPicking(null)
            openChannelMenu(key, x, y)
          },
        }))
  // A channel's name and picture: its follow's, else one of its videos'
  const channelOf = (key: string) => {
    const follow = follows?.find((one) => channelKey(one) === key)
    const video = channelVideos.find((one) => channelKey(one) === key)
    return { name: follow?.name ?? video?.channel ?? key, icon: follow?.icon ?? video?.channelIcon ?? null }
  }
  // A channel's page, in the bar: back to where it was opened, and who it is
  function channelHead(channel: ShownChannel) {
    const places = [...new Set(kept.map((video) => video.folderId).filter((id) => id && id !== ADDED))]
    const place = places.length === 1 ? folderOf(places[0]) : undefined
    // Its folder with its icon (Rewatch: its name only)
    const where = !place ? (places.length > 1 ? plural(places.length, 'in {n} folder', 'in {n} folders') : null)
      : withIcon(t('in {folder}'), 'folder', <>{!builtIn(place.id) && folderIcon(place, 'video-filter-folder-icon')}{placeLabel(place)}</>)
    const inQueue = queued.filter(({ video }) => channelKey(video) === pageKey).length
    return (
      <>
        <BackButton onClick={closeChannel} title={t('Back to where you were')} />
        <div className="video-channel-head">
          <ChannelPicture src={channel.icon} />
          <div className="video-channel-who">
            <span className="video-channel-line">
              <span className="video-channel-name" title={channel.name}>{channel.name}</span>
              {(isLive(channel) || kept.some((video) => video.live)) && <LiveBadge />}
            </span>
            <span className="video-meta video-channel-about">
              <span>{channel.platform === 'youtube' ? 'YouTube' : 'Twitch'}</span>
              {inQueue > 0 && <span>{t('{n} in the Queue', { n: decimal(inQueue, 0) })}</span>}
              {where && <span>{where}</span>}
            </span>
          </div>
        </div>
      </>
    )
  }
  // A month of the More menu: the list by month, scrolled to its heading once it's drawn
  function showMonth(key: string) {
    monthWanted.current = key
    if (byMonths) return jumpToWanted()
    setByMonths(true)
  }
  function jumpToWanted() {
    if (monthWanted.current) jumpToHeading(listRef.current, monthWanted.current)
    monthWanted.current = null
  }
  useEffect(() => {
    if (byMonths) jumpToWanted()
  }, [byMonths])
  // The Queue's own box, made before the picked list below: its rows register their
  // picks (pickOf) as they're made, so a video picked there counts too
  const queueBox = queueTop ? queueBoxOf() : null
  // The bar's buttons sit on the Queue's title line, unless something shows between them (Rewatch's search
  // box is in its own line)
  const barOnQueue = !!queueBox && (search === null || shelves) && !errors.length
  // The picked videos still shown, each once (in the Queue and below: once), in the order shown
  const picked = [...new Map([...pickRows].filter(([key]) => picks.has(key)).map(([, row]) => [row.video.id, row])).values()]
  const pickedVideos = picked.map(({ video }) => video)
  const pickedIds = (some: FeedVideo[]) => some.map((video) => video.id)
  // How many could be picked (each video once): the bar's "of 24"
  const pickable = new Set([...pickRows.values()].map(({ video }) => video.id)).size
  // Select all (the bar's button, Ctrl+A): every row shown that can be picked
  function selectAll() {
    pickStart.current = null
    setPicks(new Set([...(listRef.current?.querySelectorAll<HTMLElement>('[data-pick]') ?? [])].map((row) => row.dataset.pick!)))
  }
  selectAllAction.current = selectAll
  // Enter: the picked videos in To sort, else the one under the mouse, into their suggested folders.
  // True when it did something (the key then does nothing else, e.g. press a focused button).
  enterAction.current = () => {
    const sortable = pickedVideos.filter(inToSort)
    if (sortable.length) {
      void fileSuggested(sortable)
      dropPicks()
      return true
    }
    if (pickedVideos.length) return false
    const row = pageRef.current?.querySelector<HTMLElement>('[data-pick]:hover')
    const hovered = row && pickRows.get(row.dataset.pick!)
    if (!hovered || hovered.episode || !inToSort(hovered.video)) return false
    void fileSuggested([hovered.video])
    return true
  }
  const queuedIds = new Set(queue.map((entry) => entry.id))
  const pickedToQueue = pickedVideos.filter((video) => !queuedIds.has(video.id) && (!video.watched || video.again))
  const pickedInQueue = pickedVideos.filter((video) => queuedIds.has(video.id))
  const pickedUnwatched = pickedVideos.filter((video) => !video.watched)
  const allSongs = pickedUnwatched.length > 0 && pickedUnwatched.every((video) => video.music) // "Done" leaves Music
  // Delete skips a playlist's videos: they belong to it
  const pickedDeletable = picked.filter(({ episode }) => !episode).map(({ video }) => video)
  const pickedFolders = picked.some(({ episode }) => episode)
    ? t('A playlist’s videos stay in it')
    : pickedVideos.some((video) => video.music) && pickedVideos.some((video) => !video.music)
      ? t('Songs and other videos have different folders')
      : pickedVideos.some(isRewatch) && !pickedVideos.every(isRewatch)
        ? t('Rewatch’s videos have folders of their own')
        : undefined
  // Those Rewatch can take (not songs, nor a playlist's videos), and those in it already
  const pickedToRewatch = picked.filter(({ video, episode }) => !episode && !video.music && !isRewatch(video)).map(({ video }) => video)
  const pickedInRewatch = pickedVideos.filter(isRewatch)
  // A bar button: the action on the picked videos, then they drop
  // The pick bar too narrow for its buttons' names (a small window, French, many buttons): icons
  // only, names in tooltips. Measured with the names, whenever the window or the buttons change.
  const pickBar = useRef<HTMLDivElement>(null)
  const [pickCompact, setPickCompact] = useState(false)
  const pickButtons = [picked.length > 0, pickedUnwatched.length > 0, pickedToQueue.length > 0, pickedInQueue.length > 0, !pickedFolders, pickedToRewatch.length > 0, pickedInRewatch.length > 0, list, t('Delete')].join() // i18n-ok
  useLayoutEffect(() => {
    const bar = pickBar.current
    const place = bar?.parentElement
    if (!bar || !place) return
    const fit = () => {
      const was = bar.classList.contains('compact')
      bar.classList.remove('compact')
      const tooWide = bar.scrollWidth > place.clientWidth - 32 // 16 px free on each side
      if (was) bar.classList.add('compact')
      setPickCompact(tooWide)
    }
    fit()
    const watch = new ResizeObserver(fit)
    watch.observe(place)
    return () => watch.disconnect()
  }, [pickButtons])
  const pickName = (name: string) => (pickCompact ? name : undefined)
  const pickAction = (action: () => unknown) => () => {
    void action()
    dropPicks()
  }
  // What the bar's buttons and the right-click menu do with the picked videos (each drops them)
  const watchPicked = pickAction(() => {
    const songs = pickedIds(pickedUnwatched.filter((video) => video.music))
    const others = pickedIds(pickedUnwatched.filter((video) => !video.music))
    if (!songs.length) return offerUndo(watchedNow(others))
    if (!others.length) return offerUndo(outOfMusic(songs))
    const both = Promise.all([markAllWatched(others), clearWatched(songs)])
    const n = others.length + songs.length
    return offerUndo({ label: plural(n, '{n} video marked as watched', '{n} videos marked as watched'), done: both.then(([first, second]) => async () => {
      await second()
      await first()
    }) })
  })
  const queuePicked = pickAction(() => pickedToQueue.forEach(queueVideo))
  const unqueuePicked = pickAction(() => leaveQueue(pickedIds(pickedInQueue)))
  function rewatchPicked(folderId = REWATCH) {
    const stayed = picked.filter(({ video }) => !pickedToRewatch.includes(video)).map(({ video, episode }): Stayed => (episode ? 'episode' : video.music ? 'song' : 'there'))
    const added = addToRewatch(pickedToRewatch, folderId, undefined, stayed)
    dropPicks()
    return added
  }
  const unrewatchPicked = pickAction(() => removeFromRewatch(pickedInRewatch))
  const deletePicked = () => setDeletingPicks({ videos: pickedDeletable, skipped: pickedDeletable.length < picked.length })
  // Their folder list: under the bar's Move to folder, and the menu's side list
  const pickFolderItems = (): MenuItem[] => [
    ...pickedSuggestedItem(),
    ...videoFolderItems(pickedVideos, dropPicks).map((item, index) => (index === 0 && pickedVideos.some(suggestionOf) ? { ...item, divider: true } : item)),
    {
      label: t('New folder…'),
      icon: FolderPlus,
      divider: true,
      onClick: () => {
        setNaming({ parentId: folderHome(pickedVideos[0]), videos: pickedVideos })
        dropPicks()
      },
    },
    ...(pickedVideos.some((video) => video.folderId && video.folderId !== REWATCH)
      ? [{ label: t('Remove from folder'), icon: FolderOutput, divider: true, onClick: pickAction(() => pickedVideos.filter((video) => video.folderId).forEach((video) => void moveToFolder(video, outOfFolder(video)))) }]
      : []),
  ]
  // Several dragged onto a folder line or into the Queue (videoDrag.ts dragPicked): those that can
  // go, then the message says how many and why the others stayed, with Undo (mockup
  // video-selection-bar-2.html 4A). The picks drop once they're moved.
  function dragPicks(e: React.PointerEvent<HTMLElement>) {
    dragPicked(e, picked, {
      toQueue: picked.filter(({ video }) => toQueue(video)).map(({ video }) => video),
      toRewatch: pickedToRewatch,
      onRewatch: rewatchPicked,
      onFolder: async (folderId, videos) => {
        const before = await Promise.all(videos.map(async (video) => ({ videoId: video.id, place: await moveToFolder(video, folderId) })))
        const place = folderId ? placeLabel(folderOf(folderId)) : t('To sort')
        const stayed = picked.filter(({ video }) => !videos.includes(video)).map(({ video, episode }): Stayed => (episode ? 'episode' : video.folderId === folderId ? 'there' : 'song'))
        const label = plural(videos.length, '{n} video moved to {place}', '{n} videos moved to {place}', { place })
        setUndo({ label: withStayed(label, stayed), restore: () => {
          setUndo(null)
          void putPlacesBack(before)
        } })
        dropPicks()
      },
      // In the list's order, where the gap was (before: the Queue's video after it, after: the one before)
      onQueue: (videos, before, after) => {
        let last = after
        for (const video of videos) {
          void watchAgain(video)
          placeInQueue(video.id, before, last)
          last = video.id
        }
        const stayed = pickedVideos.filter((video) => !videos.includes(video)).map((video): Stayed => (queuedIds.has(video.id) ? 'queued' : video.watched ? 'watched' : 'other'))
        const label = plural(videos.length, '{n} video added to the Queue', '{n} videos added to the Queue')
        setUndo({ label: withStayed(label, stayed), restore: () => {
          setUndo(null)
          leaveQueue(pickedIds(videos))
        } })
        dropPicks()
      },
    })
  }
  // "2 videos moved to Trips · 1 stayed (a playlist’s video)": the reason when it's the same for all
  type Stayed = 'episode' | 'song' | 'there' | 'queued' | 'watched' | 'other'
  function withStayed(label: string, stayed: Stayed[]) {
    const n = stayed.length
    if (!n) return label
    const reasons: Record<Stayed, string | null> = {
      episode: plural(n, 'a playlist’s video', 'a playlist’s videos'),
      song: plural(n, 'a song', 'songs'),
      there: t('already there'),
      queued: t('already in the Queue'),
      watched: plural(n, 'already watched|one', 'already watched'),
      other: null,
    }
    const reason = stayed.every((one) => one === stayed[0]) ? reasons[stayed[0]] : null
    return `${label} · ${reason ? plural(n, '{n} stayed ({reason})|one', '{n} stayed ({reason})', { reason }) : plural(n, '{n} stayed|one', '{n} stayed')}`
  }
  // Right-click on one of several picked: the bar's actions for all of them (mockup
  // video-selection-bar-2 part 2). Grayed when none can take it, like the other menus.
  const pickMenuItems = (): MenuItem[] => [
    { label: t('Move to folder'), icon: FolderInput, disabled: !!pickedFolders, hint: pickedFolders, submenu: { title: t('Move to folder'), items: pickFolderItems() } },
    ...(pickedToRewatch.length || !pickedInRewatch.length
      ? [addToRewatchItem(rewatchPicked, {
          onNew: () => {
            setNaming({ parentId: REWATCH, videos: pickedToRewatch })
            dropPicks()
          },
          ...(!pickedToRewatch.length && { disabled: true, hint: picked.some(({ episode }) => episode) ? t('A playlist’s videos stay in it') : t('Songs stay in Music') }),
        })]
      : []),
    ...(pickedInRewatch.length ? [removeFromRewatchItem(unrewatchPicked)] : []),
    {
      label: allSongs ? t('Done') : t('Mark as watched'),
      icon: Check,
      divider: true,
      disabled: !pickedUnwatched.length,
      hint: pickedUnwatched.length ? undefined : t('Already watched'),
      onClick: watchPicked,
    },
    ...(pickedToQueue.length || !pickedInQueue.length
      ? [{ label: t('Add to queue'), icon: ListPlus, disabled: !pickedToQueue.length, hint: pickedToQueue.length ? undefined : t('Already watched'), onClick: queuePicked }]
      : []),
    ...(pickedInQueue.length ? [{ label: t('Remove from queue'), icon: ListX, onClick: unqueuePicked }] : []),
    { label: t('Select all'), icon: ListChecks, detail: 'Ctrl+A', disabled: picked.length >= pickable, onClick: selectAll }, // i18n-ok
    {
      label: t('Delete'),
      icon: Trash2,
      danger: true,
      disabled: !pickedDeletable.length,
      hint: pickedDeletable.length ? undefined : t('A playlist’s videos stay in it'),
      onClick: deletePicked,
    },
  ]
  // 3 levels at most: no folder in the one Rewatch's page shows
  const shelfFull = shelves && shelfAt !== REWATCH && folderLevel(allFolders, shelfAt) >= MAX_LEVELS
  const empty = searching
    ? t('No videos match')
    : shelves && filter === 'rewatch'
    ? t('Nothing in Rewatch yet. Right-click a video, playlist or folder to add it.')
    : toc && filter === 'music'
      ? t('No new songs. New videos of music channels show here.')
    : (toc && filter !== 'all') || shelves
      ? t('Nothing here')
      : !follows?.length && !anyVideos ? t('No follows yet') : list === 'towatch' ? t('Nothing to watch') : t('No watched videos yet')

  // Nothing to show: placeholder rows while the first check runs, else why it's empty
  const emptyNote = !feed || !nothingShown ? null : shownLatest ? (
    latest.error || latestLoading ? null : <p className="games-empty">{searching ? t('No videos match') : t('No videos here')}</p>
  ) : toc && filter === 'sort' && !searching ? (
    <AllDone title={t('Everything is sorted')} text={t('New videos will show here.')} />
  ) : checking && list === 'towatch' && follows?.length && !anyVideos ? (
    <VideoPlaceholders className={listClass} />
  ) : (
    <p className="games-empty">{empty}</p>
  )

  // The search row, a line of its own in the pinned bar (user, 2026-11-19, from mockups): only the list
  // shown; Escape or ✕ clears and closes it. On Rewatch's page a box always there, at the end of its line.
  const searchBox = () => (
    <div className={`game-search-bar video-search${shelves ? ' always' : ''}`}>
      <Search size={15} />
      <input
        ref={searchRef}
        value={search ?? ''}
        autoFocus={!shelves}
        onChange={(e) => setSearch(e.target.value)}
        onKeyDown={(e) => {
          if (e.key !== 'Escape') return
          e.stopPropagation() // the picks stay
          setSearch(null)
          if (shelves) e.currentTarget.blur()
        }}
        placeholder={pageKey !== null ? t('Search these videos…') : shelves ? t('Search Rewatch…') : list === 'watched' ? t('Search Watched…') : t('Search To watch…')}
        spellCheck={false}
      />
      {(!shelves || !!search) && (
        <button className="game-search-clear" onClick={() => setSearch(null)} title={shelves ? t('Clear') : t('Close search')}>
          <X size={15} />
        </button>
      )}
    </div>
  )

  return (
    <main className="page games-page" ref={pageRef}>
      {/* As wide as Reminders' month grid in both layouts (the list too, unlike the calendars' lists) */}
      <div className="games video-column" ref={columnRef}>
        <div className={`games-views reminders-toolbar video-toolbar pinned-bar${barOnQueue ? ' on-queue' : ''}${pageKey !== null ? ' of-channel' : ''}${videoLifted ? ' over-list' : ''}`}>
          {shownLatest && channelHead(shownLatest)}
          <div className="reminders-tools">
            {shownLatest && follows && !follows.some((follow) => channelKey(follow) === pageKey) && (
              <button className="video-chip ghost" onClick={() => setFollowingShown(shownLatest)}>
                <UserPlus size={15} /> {t('Follow')}
              </button>
            )}
            <button className="reminders-new" onClick={(e) => openBarMenu('add', e.currentTarget)}>
              <Plus size={15} /> {t('Add')} <ChevronDown size={14} />
            </button>
            {/* Watched: a clock, lit while its page is open (user, 2026-12-25, mockup video-tab-redesign-2.html) */}
            <button
              className={`reminders-refresh${list === 'watched' ? ' on' : ''}`}
              aria-pressed={list === 'watched'}
              title={t('Watched|list')}
              onClick={() => setList(list === 'watched' ? 'towatch' : 'watched')}
            >
              <History size={15} />
            </button>
            {/* Rewatch: a page of its own too, long-term storage beside the Queue and the folders (user, 2026-12-31) */}
            <button
              className={`reminders-refresh${shelves ? ' on' : ''}`}
              aria-pressed={shelves}
              title={t('Rewatch')}
              onClick={() => (shelves ? setList('towatch') : setFilter('rewatch'))}
            >
              <Repeat size={15} />
            </button>
            {/* Checking for new videos is in it: it turns meanwhile. Music too: its new songs' dot, as
                they count on the tab */}
            <button className="reminders-refresh" title={checking ? t('Checking…') : newSongs ? t('More: new songs in Music') : t('More')} onClick={(e) => openBarMenu('more', e.currentTarget)}>
              {checking ? <Spinner label={t('Checking…')} /> : <Ellipsis size={15} />}
              {newSongs && <span className="video-new-mark video-more-mark" />}
            </button>
          </div>
          {search !== null && !shelves && searchBox()}
          {/* While a video is dragged, the bar is a place to drop it, from anywhere in the list: at the
              Queue's end if it can join it (user, 2026-11-18), and on its right in Rewatch (user,
              2026-12-31, mockup video-rewatch.html 3; videoDrag.ts) */}
          {videoLifted?.queue && (
            <div className="video-bar-place" data-queue-head="">
              <ListPlus size={15} /> <span className="long">{t('Drop here to add to the Queue')}</span><span className="short">{t('Queue')}</span>
            </div>
          )}
          {videoLifted?.rewatch && (
            <div className="video-bar-place of-rewatch" data-drop-folder={REWATCH}>
              {rewatchIcon} <span>{t('Rewatch')}</span>
            </div>
          )}
        </div>
        <CheckErrors errors={errors} checking={checking} />
        {/* The Queue, the folder buttons (Rewatch's or Watched's own line), then the list. Switching page or
            grid / list: it fades in, like Games' (a new list, so nothing else animates) */}
        <div key={`${list} ${layout}`} className={`video-toc${queueBox ? ' has-queue' : ''} games-tab-in`} ref={listRef}>
          <div className="video-main">
            {queueBox && <div className="video-tops">{queueBox}</div>}
            {pageKey === null && (toc ? folderButtons() : pageLine())}
            {keptOnPage}
            {shownLatest ? (
              <LoadedList key={latestKey} className={listClass} listRef={rowsRef} loading={latestLoading && nothingShown} rows={rows} />
            ) : (
              !nothingShown && <ul className={`${listClass}${shelves ? ' video-shelves' : ''}`} ref={rowsRef}>{rows}</ul>
            )}
            {emptyNote}
            {shownLatest && latest.error && (
              <ErrorBox title={t('Couldn’t read this channel’s videos')} detail={latest.error} action={{ label: t('Try again'), onClick: tryAgain }} />
            )}
            {shownLatest && !latest.error && !!latestVideos && !latest.ended && (!nothingShown || !latest.loading) && (
              <p className="video-latest-more">
                <button disabled={latest.loading} onClick={showOlder}>
                  {latest.loading ? <><Spinner size={13} /> {t('Loading…')}</> : t('Show older videos')}
                </button>
              </p>
            )}
          </div>
        </div>
      </div>
      {/* Videos picked: their actions in a bar floating at the bottom of the list, named buttons,
          only those that fit one of them at least; Delete in red, apart (user, 2026-11-25, from mockups).
          ✕, the count and Select all first (user, 2026-12-15, mockup video-selection-bar-2 1B) */}
      {picked.length > 0 && !videoLifted && (
        <div className="video-pick-place">
          <div ref={pickBar} className={pickCompact ? 'video-pick-bar compact' : 'video-pick-bar'}>
            <button className="video-pick-icon" title={t('Deselect all')} onClick={dropPicks}>
              <X size={15} />
            </button>
            <span className="video-pick-count">
              {decimal(picked.length, 0)} <span className="video-pick-label">{plural(picked.length, 'selected|one video', 'selected|several videos')}</span>
              <span className="video-pick-total video-pick-label">{t('of {total}', { total: decimal(pickable, 0) })}</span>
            </span>
            <button className="video-pick-icon" title={t('Select all (Ctrl+A)')} disabled={picked.length >= pickable} onClick={selectAll}>
              <ListChecks size={15} />
            </button>
            <span className="video-pick-divider" />
            {pickedUnwatched.length > 0 && (
              <button
                title={allSongs ? t('Done: remove from Music') : pickName(t('Mark as watched'))}
                onClick={watchPicked}
              >
                <Check size={15} /> <span className="video-pick-label">{allSongs ? t('Done') : t('Mark as watched')}</span>
              </button>
            )}
            {pickedToQueue.length > 0 && (
              <button title={pickName(t('Add to queue'))} onClick={queuePicked}>
                <ListPlus size={15} /> <span className="video-pick-label">{t('Add to queue')}</span>
              </button>
            )}
            {pickedInQueue.length > 0 && (
              <button title={pickName(t('Remove from queue'))} onClick={unqueuePicked}>
                <ListX size={15} /> <span className="video-pick-label">{t('Remove from queue')}</span>
              </button>
            )}
            {!pickedFolders && (
              <button
                title={pickName(t('Move to folder'))}
                onClick={(e) => {
                  // Over the bar, starting at the button
                  const bar = pickBar.current!.getBoundingClientRect()
                  setPickFolders({ x: e.currentTarget.getBoundingClientRect().left, y: bar.top - 6 })
                }}
              >
                <FolderInput size={15} /> <span className="video-pick-label">{t('Move to folder')}</span>
              </button>
            )}
            {pickedToRewatch.length > 0 && (
              <button className="video-pick-rewatch" title={pickName(t('Add to Rewatch'))} onClick={() => rewatchPicked()}>
                <Repeat size={15} /> <span className="video-pick-label">{t('Add to Rewatch')}</span>
              </button>
            )}
            {pickedInRewatch.length > 0 && (
              <button title={pickName(t('Remove from Rewatch'))} onClick={unrewatchPicked}>
                <FolderOutput size={15} /> <span className="video-pick-label">{t('Remove from Rewatch')}</span>
              </button>
            )}
            <span className="video-pick-divider" />
            <button
              className="video-pick-delete"
              disabled={!pickedDeletable.length}
              title={pickedDeletable.length ? pickName(t('Delete')) : t('A playlist’s videos stay in it')}
              onClick={deletePicked}
            >
              <Trash2 size={15} /> <span className="video-pick-label">{t('Delete')}</span>
            </button>
          </div>
        </div>
      )}
      {adding !== null && <FollowDialog startLink={adding} onClose={() => setAdding(null)} />}
      {followingShown && <FollowDialog channel={{ platform: followingShown.platform, id: followingShown.channelId, name: followingShown.name, icon: followingShown.icon }} onClose={() => setFollowingShown(null)} />}
      {editingFollow && <FollowDialog follow={editingFollow} onClose={() => setEditingFollow(null)} />}
      {addingVideos && <AddVideosDialog places={addPlaces()} start={addStart()} text={addingVideos.text} onAdded={showAddedVideos} onClose={() => setAddingVideos(null)} />}
      {addingPlaylist && <AddPlaylistDialog onAdded={showAdded} onClose={() => setAddingPlaylist(false)} />}
      {listOpen && <FollowsWindow onClose={() => setListOpen(false)} />}
      {picking && (picking.kind !== 'folder' || folderOf(picking.folder!)) && (
        <VideoPickList
          under={picking.under}
          lines={pickLines(picking)}
          lit={picking.kind === 'channels' ? `c:${oneChannel}` : lit}
          search={picking.kind === 'channels' ? { placeholder: t('Search channels'), none: t('No channel') } : undefined}
          onPick={(key) => {
            setPicking(null)
            if (key.startsWith('c:')) return storeChannel(key.slice(2))
            if (lit === key) storeChannel('') // as a button pressed again
            setFilter(key)
          }}
          onClose={closePicking}
        />
      )}
      {barMenu && (
        <ContextMenu
          x={barMenu.x}
          y={barMenu.y}
          alignRight
          onClose={() => setBarMenu(null)}
          items={
            barMenu.kind === 'add'
              ? [
                  { label: t('Add videos'), icon: Plus, onClick: () => setAddingVideos({}) },
                  { label: t('Add a playlist'), icon: ListPlus, onClick: () => setAddingPlaylist(true) },
                  { label: t('Add a follow'), icon: UserPlus, onClick: () => setAdding('') },
                  // Music picked: it goes there. On Rewatch's page: in the folder shown.
                  {
                    label: t('New folder'),
                    icon: FolderPlus,
                    divider: true,
                    disabled: shelfFull,
                    hint: shelfFull ? t('3 levels at most') : undefined,
                    onClick: () => setNaming(shelves ? { parentId: shelfAt, sub: shelfAt !== REWATCH } : { parentId: toc && filter === 'music' ? MUSIC : null }),
                  },
                ]
              : [
                  // What's rarely needed (user, 2026-12-25), how the list is laid out, what it shows, the settings
                  { label: checking ? t('Checking…') : t('Check for new videos'), icon: RefreshCw, disabled: checking || (!follows?.length && !feed?.playlists.length), hint: !follows?.length && !feed?.playlists.length ? t('No follows yet') : undefined, onClick: () => void checkVideosNow() },
                  { label: t('Follows'), icon: Users, disabled: !follows?.length, hint: follows?.length ? undefined : t('No follows yet'), onClick: () => setListOpen(true) },
                  { label: t('Search'), divider: true, icon: Search, detail: 'Ctrl+F', detailRight: true, onClick: openSearch }, // i18n-ok
                  ...(anyMusic ? [{ label: t('Music'), icon: Music, detail: decimal(feed?.music.length ?? 0, 0), detailRight: true, onClick: () => setFilter('music') }] : []),
                  groupByItem(),
                  // Where each month starts in the list: a click splits it by month and scrolls there
                  {
                    label: t('Months'),
                    icon: CalendarDays,
                    disabled: !months.length,
                    hint: months.length ? undefined : list === 'watched' || shownLatest ? t('Only in To watch') : t('Nothing here'),
                    submenu: { title: t('Months'), items: months.map((month) => ({ label: monthLabel(month.key), detail: decimal(month.videos.length, 0), detailRight: true, onClick: () => showMonth(month.key) })) },
                  },
                  { label: t('Grid'), icon: LayoutGrid, divider: true, checked: layout === 'grid', onClick: () => setLayout('grid') },
                  { label: t('List'), icon: ListIcon, checked: layout === 'list', onClick: () => setLayout('list') },
                  queueItem,
                  queueRewatchItem,
                  // What the list shows now (markable, or watchedShown to clear)
                  {
                    label: t('Mark all as watched'),
                    icon: CheckCheck,
                    divider: true,
                    disabled: !markable.length,
                    hint: list !== 'towatch' || shownLatest ? t('Only in To watch') : markable.length ? undefined : notMarked || (!searching && shownIds?.size) ? t('Not for Music or a playlist') : searching ? t('No videos match') : t('Nothing to watch'),
                    onClick: () => setMarkingAll(true),
                  },
                  {
                    label: t('Clear watched videos'),
                    icon: Trash2,
                    disabled: !watchedShown.length,
                    hint: list !== 'watched' ? t('Only in Watched') : watchedShown.length ? undefined : searching ? t('No videos match') : t('No watched videos yet'),
                    onClick: () => setClearingAll(true),
                  },
                  { label: t('Video settings'), icon: Settings, divider: true, onClick: () => openSettings('video') },
                ]
          }
        />
      )}
      {playlistMenu && (
        <ContextMenu
          x={playlistMenu.x}
          y={playlistMenu.y}
          onClose={() => setPlaylistMenu(null)}
          items={[
            // Moving first, then the order (the second line's name depends on the first), checking, starting over, then elsewhere
            { label: t('Move to folder'), icon: FolderInput, submenu: { title: t('Move to folder'), items: playlistFolderItems(playlistMenu.playlist) } },
            isRewatch(playlistMenu.playlist)
              ? removeFromRewatchItem(() => movePlaylist(playlistMenu.playlist, null, t('Moved to {name}', { name: t('Playlists') })))
              : addToRewatchItem((folderId) => playlistToRewatch(playlistMenu.playlist, folderId), { onNew: () => setNaming({ parentId: REWATCH, playlist: playlistMenu.playlist }) }),
            { label: t('YouTube’s order'), icon: ListOrdered, divider: true, checked: !!playlistMenu.playlist.youtubeOrder, onClick: () => void changePlaylist(playlistMenu.playlist.id, { youtubeOrder: !playlistMenu.playlist.youtubeOrder }) },
            { label: playlistMenu.playlist.youtubeOrder ? t('Reverse the order') : t('Newest first'), icon: ArrowDownUp, checked: !!playlistMenu.playlist.newestFirst, onClick: () => void changePlaylist(playlistMenu.playlist.id, { newestFirst: !playlistMenu.playlist.newestFirst }) },
            { label: t('Check for new videos once a day'), icon: CalendarClock, checked: playlistMenu.playlist.keepChecking, onClick: () => void changePlaylist(playlistMenu.playlist.id, { keepChecking: !playlistMenu.playlist.keepChecking }) },
            ...(isRewatch(playlistMenu.playlist)
              ? [startOverItem(startOverIds(playlists.find(({ playlist }) => playlist.id === playlistMenu.playlist.id)?.videos ?? []))]
              : []),
            { label: t('Open in browser'), icon: ExternalLink, onClick: () => openLink(playlistAddress(playlistMenu.playlist)) },
            { label: t('Delete'), icon: Trash2, danger: true, onClick: () => setRemovingPlaylist(playlistMenu.playlist) },
          ]}
        />
      )}
      {removingPlaylist && (
        <Dialog
          request={{
            title: t('Delete {name}?', { name: removingPlaylist.name }),
            message: t('Its videos leave the list. What you watched stays marked.'),
            confirmLabel: t('Delete'),
            danger: true,
            onConfirm: () => void removePlaylist(removingPlaylist.id),
          }}
          onClose={() => setRemovingPlaylist(null)}
        />
      )}
      {folderMenu && (
        <ContextMenu
          x={folderMenu.x}
          y={folderMenu.y}
          onClose={() => setFolderMenu(null)}
          items={
            folderMenu.folder.id === MUSIC
              ? [{ label: t('New folder inside'), icon: FolderPlus, onClick: () => newFolderInside(folderMenu.folder) }]
              : [
                  // The mockup's order (Edit, What goes here, New folder inside, Move out of …, Delete), with Rewatch's lines before Delete
                  { label: t('Edit…'), icon: Pencil, onClick: () => setNaming({ folder: folderMenu.folder }) },
                  ...sortingItem(folderMenu.folder.id, t('What goes here…')),
                  {
                    label: t('New folder inside'),
                    icon: FolderPlus,
                    disabled: folderLevel(allFolders, folderMenu.folder.id) >= MAX_LEVELS,
                    hint: folderLevel(allFolders, folderMenu.folder.id) >= MAX_LEVELS ? t('3 levels at most') : undefined,
                    onClick: () => newFolderInside(folderMenu.folder),
                  },
                  // Out of its folder, one level up; into Rewatch or out of it, at any level. Music's own stay in
                  // Music (songs only live in Music's folders).
                  ...[
                    ...(folderMenu.folder.parentId && !builtIn(folderMenu.folder.parentId)
                      ? [{ label: t('Move out of {name}', { name: placeLabel(folderOf(folderMenu.folder.parentId)) }), icon: FolderOutput, onClick: () => moveOut(folderMenu.folder) }]
                      : []),
                    ...(isInside(folderMenu.folder.id, MUSIC)
                      ? []
                      : rewatchIds.has(folderMenu.folder.id)
                      ? [removeFromRewatchItem(() => folderOutOfRewatch(folderMenu.folder))]
                      : [addToRewatchItem((folderId) => folderToRewatch(folderMenu.folder, folderId), { fits: (folderId) => canNestInto(folderMenu.folder, folderId) })]),
                  ].map((item, index) => (index === 0 ? { ...item, divider: true } : item)),
                  // Its playlists keep which videos you watched; its own videos always start over
                  ...(rewatchIds.has(folderMenu.folder.id) && allPlaylistsIn(folderMenu.folder).length ? [startOverItem(startOverIds(allPlaylistsIn(folderMenu.folder).flatMap(({ videos: episodes }) => episodes)))] : []),
                  { label: t('Delete'), icon: Trash2, danger: true, onClick: () => setDeleting(folderMenu.folder) },
                ]
          }
        />
      )}
      {channelMenu && (
        <ContextMenu
          x={channelMenu.x}
          y={channelMenu.y}
          onClose={() => setChannelMenu(null)}
          items={channelItems(channelMenu.key, channelMenu.follow)}
        />
      )}
      {moving && (
        <ContextMenu
          x={moving.x}
          y={moving.y}
          onClose={() => setMoving(null)}
          header={{ title: shortTitle(moving.video), subtitle: moving.video.channel }} // what was right-clicked, like Mail's
          // Its folder first (the suggested one, then the side list), then what to do with it, with
          // "Open in …" just above the red one, like every menu (mockup video-right-click-menus.html A)
          items={moving.latest && !moving.latest.inLists ? [
            latestQueueItem(moving.latest),
            { label: t('Open in browser'), icon: ExternalLink, onClick: () => openLink(moving.video.url) },
          ] : moving.episode ? [...watchVideoItem(moving.video), moving.latest ? latestQueueItem(moving.latest) : queueVideoItem(moving.video), ...openVideoItem(moving.video)] : [
            ...suggestedItem(moving.video),
            ...filedItems(moving.video),
            { label: t('Move to folder'), icon: FolderInput, divider: !!filedItems(moving.video).length, submenu: { title: t('Move to folder'), items: moveToItems(moving.video) } },
            ...rewatchVideoItem(moving.video),
            ...[...watchVideoItem(moving.video), moving.latest ? latestQueueItem(moving.latest) : queueVideoItem(moving.video), ...openVideoItem(moving.video)]
              .map((item, index) => (index === 0 ? { ...item, divider: true } : item)),
            // Gone for good, on every device, like Clear (adding it again by link brings it back)
            { label: t('Delete'), icon: Trash2, danger: true, onClick: () => void offerUndo(deletedNow([moving.video.id])) },
          ]}
        />
      )}
      {folderPick && (
        // Under the folder button, ending at its right edge
        <ContextMenu x={folderPick.x} y={folderPick.y} alignRight onClose={() => setFolderPick(null)} items={moveToItems(folderPick.video)} />
      )}
      {pickFolders && picked.length > 0 && (
        <ContextMenu
          x={pickFolders.x}
          y={pickFolders.y}
          above
          onClose={() => setPickFolders(null)}
          header={{ title: plural(picked.length, '{n} video', '{n} videos') }}
          items={pickFolderItems()}
        />
      )}
      {pickMenu && picked.length > 1 && (
        <ContextMenu x={pickMenu.x} y={pickMenu.y} onClose={() => setPickMenu(null)} header={{ title: plural(picked.length, '{n} video', '{n} videos') }} items={pickMenuItems()} />
      )}
      {naming && (
        <VideoFolderWindow
          // Says where a folder made inside another goes (New folder in Rewatch or Music isn't one: the list it's made from says it)
          title={'folder' in naming ? t('Edit folder') : naming.sub && naming.parentId ? t('New folder in {name}', { name: placeLabel(folderOf(naming.parentId)) }) : t('New folder')}
          confirmLabel={'folder' in naming ? t('Save') : t('Create')}
          name={'folder' in naming ? naming.folder.name : ''}
          look={'folder' in naming ? { ...naming.folder, icon: folderIconName(naming.folder) } : { icon: FOLDER_ICON }}
          onSave={(name, look) => {
            if ('folder' in naming) void editFolder(naming.folder.id, name, look)
            else {
              const { parentId, videos, playlist } = naming
              const added = parentId === REWATCH && ![...(videos ?? []), ...(playlist ? [playlist] : [])].some(isRewatch) // from Add to Rewatch's list
              void createFolder(name, parentId, look).then((id) => {
                if (videos && added) addToRewatch(videos, id, name)
                else if (videos) for (const video of videos) void moveToFolder(video, id)
                else if (playlist && added) playlistToRewatch(playlist, id, name)
                else if (playlist) void changePlaylist(playlist.id, { folderId: id })
              })
            }
          }}
          onClose={() => setNaming(null)}
        />
      )}
      {sorting && <VideoFolderSorting folderId={sorting} toSort={towatchBase.filter((video) => unsorted(video) && !video.gone)} onClose={() => setSorting(null)} />}
      {deleting && (
        <Dialog
          request={{
            title: t('Delete {name}?', { name: placeLabel(deleting) }),
            // Music's folders: back in Music's list; any other's videos: in To sort, playlists under Playlists
            // (Rewatch's stay in it)
            message: rewatchIds.has(deleting.id)
              ? foldersIn(deleting.id).length
                ? allPlaylistsIn(deleting).length
                  ? t('Its folders inside go too. Their videos and playlists stay in Rewatch.')
                  : t('Its folders inside go too. Their videos stay in Rewatch.')
                : playlistsIn(deleting.id).length
                  ? t('Its videos and playlists stay in Rewatch.')
                  : t('Its videos stay in Rewatch.')
              : inMusic(allFolders).has(deleting.id)
              ? foldersIn(deleting.id).length
                ? t('Its folders inside go too. All their videos go back to the main list.')
                : t('Its videos go back to the main list.')
              : foldersIn(deleting.id).length
                ? allPlaylistsIn(deleting).length
                  ? t('Its folders inside go too. Their videos go back to To sort, their playlists to Playlists.')
                  : t('Its folders inside go too. Their videos go back to To sort.')
                : playlistsIn(deleting.id).length
                  ? t('Its videos go back to To sort, its playlists to Playlists.')
                  : t('Its videos go back to To sort.'),
            confirmLabel: t('Delete'),
            danger: true,
            onConfirm: () => void deleteFolder(deleting.id),
          }}
          onClose={() => setDeleting(null)}
        />
      )}
      {deletingPicks && (
        <Dialog
          request={{
            title: plural(deletingPicks.videos.length, 'Delete {n} video?', 'Delete {n} videos?'),
            message:
              plural(deletingPicks.videos.length, 'It’s gone on every device.', 'They’re gone on every device.') +
              (deletingPicks.skipped ? ' ' + t('Playlist videos stay in their playlist.') : ''),
            confirmLabel: t('Delete'),
            danger: true,
            onConfirm: () => {
              void offerUndo(deletedNow(pickedIds(deletingPicks.videos)))
              dropPicks()
            },
          }}
          onClose={() => setDeletingPicks(null)}
        />
      )}
      {markingAll && (
        <Dialog
          request={{
            title: t('Mark all as watched?'),
            message: plural(markable.length, '{n} video moves to Watched.', '{n} videos move to Watched.'),
            confirmLabel: t('Mark as watched'),
            onConfirm: () => void offerUndo(watchedNow(pickedIds(markable))),
          }}
          onClose={() => setMarkingAll(false)}
        />
      )}
      {clearingAll && (
        <Dialog
          request={{
            title: t('Clear watched videos?'),
            message: plural(watchedShown.length, '{n} video leaves Watched for good.', '{n} videos leave Watched for good.'),
            confirmLabel: t('Clear'),
            danger: true,
            onConfirm: () => void offerUndo(outOfWatched(pickedIds(watchedShown))),
          }}
          onClose={() => setClearingAll(false)}
        />
      )}
      {/* A pasted link's line goes above the other message, which keeps its Undo */}
      {(undo || pasted) && (
        <div className="page-undo-spot">
          <div className={`page-undo-stack${picked.length > 0 && !videoLifted ? ' over-bar' : ''}`}>
            {pasted && (
              <UndoMessage kind={pasted.busy ? 'busy' : pasted.done ? 'done' : 'error'} label={pasted.message} />
            )}
            {undo && (
              <UndoMessage kind={undo.kind} label={undo.label} onUndo={undo.restore} onClose={undo.skipped && (() => setUndo(null))}>
                {undo.skipped && <SkippedList skipped={undo.skipped} />}
              </UndoMessage>
            )}
          </div>
        </div>
      )}
    </main>
  )
}

// What the last check couldn't read: the whole check, then the channels and playlists, in one box
function CheckErrors({ errors, checking }: { errors: CheckError[]; checking: boolean }) {
  const action = { label: t('Try again'), onClick: () => void checkVideosNow(), busy: checking }
  const whole = errors.find((error) => !error.name)
  const named = errors.filter((error) => error.name)
  return (
    <>
      {whole && <ErrorBox title={t('Couldn’t check for new videos')} detail={whole.reason} action={action} />}
      {named.length === 1 && <ErrorBox title={t('Couldn’t check {name}', { name: named[0].name! })} detail={named[0].reason} action={whole ? undefined : action} />}
      {named.length > 1 && (
        <ErrorBox
          title={t('Couldn’t check {n} channels or playlists', { n: named.length })}
          detail={named.map(({ name, reason }, i) => <div key={i}>{t('{name}: {error}', { name: name!, error: reason })}</div>)}
          action={whole ? undefined : action}
        />
      )}
    </>
  )
}

export default VideoView
