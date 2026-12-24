import { useEffect, useRef, useState } from 'react'
import { locale, percentText, plural, t } from './i18n'
import { useLiveQuery } from 'dexie-react-hooks'
import { ChevronDown, CircleCheck, CirclePause, CircleX, Clock, ExternalLink, PackageCheck, Heart, Sparkles, Star, Trash2, Trophy } from 'lucide-react'
import CloseButton from './CloseButton'
import Window from './Window'
import { canWatch, db, setGameStatus, setPreordered, updateGame, type CalendarEvent, type Game, type SteamStats } from './db'
import { allPlatforms, releaseAndPlatforms, endingChange, endingOf, isFavoriteTab, isPlayed, isReleased, priorityLabel, releaseEventId, releaseText, STATUSES } from './games'
import { ENDINGS, upcomingClosed } from './gameMenu'
import EndingMenu from './EndingMenu'
import { openLink } from './links'
import { formatDue } from './reminders'
import { GameExtrasInfo, GamePlaytimeInfo, GamePricesInfo, GameSaleRow, TrailerButton, TrailerPanel, TrailerTheater } from './GameExtrasView'
import { useNarrow } from './useNarrow'
import { PriceWatchView } from './PriceWatchView'
import { isHundred, playedTime, updateSteamStats } from './steam'
import { coverMenuItems, WindowCover } from './GameCover'
import ContextMenu from './ContextMenu'
import { FillSwitch } from './tabLines'

// A game's details (click a game in the Games tab, the Board or the Reminders tab). PC: the
// cover with the actions under it on the left; title, status, rating, review and note on the
// right. Phone: stacked (CSS). Rating and review only for finished or dropped games.
// Changes save right away; ✕, Escape or a click outside closes it.

// focusWatch: opened by "Watch price…" (Games tab menu): shows the price alert settings
function GameDialog({ id, focusWatch, onClose, onRemove }: { id: string; focusWatch?: boolean; onClose: () => void; onRemove: () => void }) {
  const game = useLiveQuery(() => db.games.get(id), [id])
  // Its release event in Google Calendar (games.ts), shown under the release date while it exists
  const releaseEvent = useLiveQuery(async () => (game ? db.events.get(releaseEventId(game)) : undefined), [game?.igdbId])
  // Removed on the other device while it's open: closes, or what's typed here would be lost
  const removed = !!game?.deleted
  useEffect(() => {
    if (removed) onClose()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [removed])
  if (!game || removed) return null
  return <GameDetails game={game} releaseEvent={releaseEvent} focusWatch={focusWatch} onClose={onClose} onRemove={onRemove} />
}

function GameDetails(props: { game: Game; releaseEvent?: CalendarEvent; focusWatch?: boolean; onClose: () => void; onRemove: () => void }) {
  const { game, releaseEvent, focusWatch, onClose, onRemove } = props
  const played = isPlayed(game)
  const [trailerOpen, setTrailerOpen] = useState(false) // PC: the trailer view; phone: a panel below
  const [endingAt, setEndingAt] = useState<{ x: number; y: number } | null>(null) // "How did it end?" (Playing → Library)
  const [coverMenu, setCoverMenu] = useState<{ x: number; y: number } | null>(null) // right-click on the cover: Copy image
  const narrow = useNarrow()
  // The box (Window focuses it on opening, also back from the trailer view: a new window)
  const dialogRef = useRef<HTMLDivElement>(null)
  // Fresh hours and achievements from Steam when it opens (steam.ts)
  useEffect(() => {
    if (played) updateSteamStats([game])
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [game.id, played])

  if (trailerOpen && !narrow) {
    return (
      <TrailerTheater
        igdbId={game.igdbId}
        title={game.name}
        release={releaseText(game, 'full')}
        platforms={allPlatforms(game.platforms)}
        onBack={() => setTrailerOpen(false)}
        onClose={onClose}
      />
    )
  }

  return (
    <Window
      className="dialog game-dialog"
      label={game.name}
      onClose={onClose}
      escapeCloses={!endingAt && !coverMenu} // Escape closes an open menu first
      ref={dialogRef}
      inRow
      beside={trailerOpen && <TrailerPanel igdbId={game.igdbId} />}
    >
      {/* Left (PC): the cover and the actions. Phone: the cover beside the title, actions as icons */}
      <div className="gd-side">
        <WindowCover coverId={game.coverId} className="gd-cover" onMenu={(x, y) => setCoverMenu({ x, y })} />
        <div className="gd-actions">
          {/* The main action, in blue, first */}
          <TrailerButton
            igdbId={game.igdbId}
            open={trailerOpen}
            onToggle={() => setTrailerOpen(!trailerOpen)}
          />
          <button
            className={game.priority ? 'gd-action on' : 'gd-action'}
            onClick={() => updateGame(game.id, { priority: !game.priority })}
            title={priorityLabel(game)}
            aria-pressed={game.priority}
          >
            {isFavoriteTab(game)
              ? <><Heart size={15} fill={game.priority ? 'currentColor' : 'none'} /> <span>{t('Favorite')}</span></>
              : <><Sparkles size={15} /> <span>{t('Priority')}</span></>}
          </button>
          {/* No "Pin to Board" here: it's in the Games tab's right-click menu (user) */}
          {/* Its release event (made by SyncR for Waiting games, games.ts) */}
          {releaseEvent && (
            <button className="gd-action" title={t('Open in Google Calendar')} onClick={() => openLink(releaseEvent.link)}>
              <ExternalLink size={15} /> <span>{t('Google Calendar')}</span>
            </button>
          )}
          <button className="gd-action gd-remove" onClick={onRemove} title={t('Remove from list')}>
            <Trash2 size={15} /> <span>{t('Remove from list')}</span>
          </button>
        </div>
      </div>

      <div className="gd-main">
        <div className="dialog-head gd-head">
          <div className="gd-title">
            <h2>{game.name}</h2>
            <p>{releaseAndPlatforms(releaseText(game, 'full'), game.platforms)}</p>
            {releaseEvent && releaseEvent.alerts.length > 0 && (
              <p>{t('Alert: {when}', { when: formatDue(releaseEvent.start - releaseEvent.alerts[0] * 60 * 1000) })}</p>
            )}
            <GameExtrasInfo igdbId={game.igdbId} />
            <GamePlaytimeInfo game={game} place="title" />
            <GamePricesInfo igdbId={game.igdbId} name={game.name} released={isReleased(game)} />
          </div>
          <CloseButton onClick={onClose} />
        </div>
        <GamePlaytimeInfo game={game} place="row" />
        <GameSaleRow igdbId={game.igdbId} />

        <FillSwitch
          className="gd-status"
          options={STATUSES.map(({ status, label }) => ({
            value: status,
            label: t(label),
            ...(upcomingClosed(game, status) && { disabled: true, title: t('Already out') }),
          }))}
          value={game.status}
          onChange={(status) => {
            if (status === game.status) return
            // Playing → Library: asks how it ended, in a menu under the Library button
            const library = status === 'library' && game.status === 'playing' && dialogRef.current?.querySelector('.gd-status button:last-child')
            if (!library) return setGameStatus(game.id, status)
            const box = library.getBoundingClientRect()
            setEndingAt({ x: box.left, y: box.bottom + 4 })
          }}
          label={t('Status')}
        />
        {endingAt && (
          <EndingMenu game={game} x={endingAt.x} y={endingAt.y} onClose={() => setEndingAt(null)} />
        )}

        {/* Upcoming: a pre-order is owned (no price alerts; Not started on release day) */}
        {game.status === 'waiting' && (
          <div className="game-endings">
            <button
              className={game.preordered ? 'game-ending completed on' : 'game-ending completed'}
              onClick={() => setPreordered(game.id, !game.preordered)}
              aria-pressed={!!game.preordered}
            >
              <PackageCheck size={16} />
              {t('Pre-ordered')}
            </button>
          </div>
        )}

        {canWatch(game) && <PriceWatchView key={game.id} game={game} focus={focusWatch} />}

        {played && (
          <>
            <div className="gd-field">
              <span>{t('Your rating')}</span>
              <div className="game-rating">
                <Stars value={game.rating} onChange={(rating) => updateGame(game.id, { rating })} />
                {!!game.rating && <span className="game-rating-number">{ratingText(game.rating)} / 5</span>}
                {/* Playing: just Completed here; the Library has its "How it ended" row below */}
                {game.status === 'playing' && (
                  <button
                    className={game.completed ? 'game-ending completed on' : 'game-ending completed'}
                    onClick={() => updateGame(game.id, { completed: !game.completed })}
                    aria-pressed={!!game.completed}
                  >
                    <CircleCheck size={16} />
                    {t('Completed')}
                  </button>
                )}
              </div>
            </div>
            {/* Library: Completed, Paused or Dropped (one at a time; click again for none) */}
            {game.status === 'library' && (
              <div className="gd-field">
                <span>{t('How it ended')}</span>
                <div className="game-endings">
                  {ENDINGS.filter((e) => e.ending).map(({ ending, label, icon: Icon }) => {
                    const on = endingOf(game) === ending
                    return (
                      <button
                        key={label}
                        className={on ? `game-ending ${ending} on` : `game-ending ${ending}`}
                        onClick={() => updateGame(game.id, endingChange(on ? undefined : ending))}
                        aria-pressed={on}
                      >
                        <Icon size={16} />
                        {t(label)}
                      </button>
                    )
                  })}
                </div>
              </div>
            )}
            {/* From Steam: hours played and achievements (gold at 100%) */}
            {game.steamStats && <SteamStatsView stats={game.steamStats} />}
            <HiddenText
              label={t('Review')}
              rows={3}
              saved={game.review}
              placeholder={t('What did you think?')}
              onChange={(review) => updateGame(game.id, { review })}
            />
          </>
        )}

        <HiddenText
          label={t('Note')}
          rows={2}
          saved={game.note}
          placeholder={t('Optional')}
          onChange={(note) => updateGame(game.id, { note })}
        />
      </div>
      {coverMenu && game.coverId && <ContextMenu x={coverMenu.x} y={coverMenu.y} items={coverMenuItems(game.coverId)} onClose={() => setCoverMenu(null)} />}
    </Window>
  )
}

// Review and note: an empty one is only a small "Note ⌄" button (keeps the window calm); a click
// shows the box and puts the cursor in it. One with text shows open.
// The text is kept here while typing (the saved one comes back a moment later). Not typing: a new
// saved text comes from the other device and shows, or the next key would erase it.
const TYPING_MS = 2000 // the saved text is surely back this long after a key
function HiddenText({ label, rows, saved, placeholder, onChange }: {
  label: string
  rows: number
  saved: string
  placeholder: string
  onChange: (text: string) => void
}) {
  const [open, setOpen] = useState(false)
  const [text, setText] = useState(saved)
  const typedAt = useRef(0)
  useEffect(() => {
    if (Date.now() - typedAt.current > TYPING_MS) setText(saved)
  }, [saved])
  if (!open && !text.trim()) {
    return (
      <button className="gd-reveal" onClick={() => setOpen(true)} aria-expanded={false}>
        {label} <ChevronDown size={14} />
      </button>
    )
  }
  return (
    <label className="gd-field">
      <span>{label}</span>
      <textarea
        rows={rows}
        value={text}
        placeholder={placeholder}
        autoFocus={open}
        onChange={(e) => {
          setOpen(true) // stays when emptied
          typedAt.current = Date.now()
          setText(e.target.value)
          onChange(e.target.value)
        }}
        onBlur={() => {
          typedAt.current = 0
          setText(saved)
        }}
      />
    </label>
  )
}

// 5 stars in halves: the left half of a star gives a half star. Clicking the current value
// clears the rating. Hovering shows what a click would give.
function Stars({ value, onChange }: { value?: number; onChange: (value: number | undefined) => void }) {
  const [hover, setHover] = useState<number | null>(null)
  const shown = hover ?? value ?? 0
  return (
    <div className="stars" onMouseLeave={() => setHover(null)} role="group" aria-label={t('Rating')}>
      {[1, 2, 3, 4, 5].map((star) => {
        const fill = shown >= star ? 100 : shown >= star - 0.5 ? 50 : 0
        return (
          <span key={star} className="star">
            <Star size={28} className="star-back" />
            <span className="star-front" style={{ width: `${fill}%` }}>
              <Star size={28} />
            </span>
            {[star - 0.5, star].map((half) => (
              <button
                key={half}
                className={half % 1 ? 'star-half left' : 'star-half right'}
                aria-label={plural(half, '{count} star', '{count} stars', { count: ratingText(half) })}
                onMouseEnter={() => setHover(half)}
                onClick={() => onChange(half === value ? undefined : half)}
              />
            ))}
          </span>
        )
      })}
    </div>
  )
}

// Steam achievements bar (game window, Playing cards): blue turning green as it fills, gold at
// 100% (CSS, .hundred), so 14 / 27 doesn't look like 0 / 66
export function AchievementBar({ stats }: { stats: SteamStats }) {
  const percent = stats.total ? Math.round(((stats.done ?? 0) / stats.total) * 100) : 0
  const color = isHundred(stats) ? undefined : `color-mix(in oklab, var(--text-green) ${percent}%, var(--text-blue))`
  return (
    <div className="gd-bar" role="progressbar" aria-label={t('Achievements')} aria-valuenow={percent}>
      <div style={{ width: `${percent}%`, background: color }} />
    </div>
  )
}

// Game window: two blocks, hours played and achievements with a bar (gold at 100%)
function SteamStatsView({ stats }: { stats: SteamStats }) {
  const percent = stats.total ? Math.round(((stats.done ?? 0) / stats.total) * 100) : 0
  return (
    <div className="gd-steam">
      <div className="gd-stat">
        <Clock size={18} />
        <div>
          <strong>{playedTime(stats.minutes)}</strong>
          <span>{t('played')}</span>
        </div>
      </div>
      {!!stats.total && (
        <div className={isHundred(stats) ? 'gd-stat gd-achievements hundred' : 'gd-stat gd-achievements'}>
          <Trophy size={18} />
          <div>
            <div className="gd-stat-top">
              <strong>
                {stats.done ?? 0} / {stats.total}
              </strong>
              <span>{t('achievements')}</span>
              <span className="gd-percent">{percentText(percent)}</span>
            </div>
            <AchievementBar stats={stats} />
          </div>
        </div>
      )}
    </div>
  )
}

// 4.5 → "4,5" in French
const ratingText = (rating: number) => rating.toLocaleString(locale())

// A played game's rating in the Games grid and list: "★ 4.5" (only when rated: showsRated)
export const showsRated = (game: Game) => isPlayed(game) && !!game.rating
export function GameRated({ game }: { game: Game }) {
  return (
    <span className="game-rated" aria-label={plural(game.rating!, '{count} star', '{count} stars', { count: ratingText(game.rating!) })}>
      <Star size={12} /> {ratingText(game.rating!)}
    </span>
  )
}

// A played game's mark under the cover, a plain colored icon (its word on hover): Paused (blue) or
// Dropped (red) in the Library, else a green check when Completed. Grid: before "★ 4.5" (or the
// year); list rows: after the name; Playing cards: before the stars. Favorites need none: the
// frame shows them.
// 100% Steam achievements, Library: also a gold ring around the cover (the check still shows, so
// Completed stays visible). The ring wins over the favorite mark, which then only puts the game
// first (user's choice). Playing: neither ring nor badge, its gold achievements bar says it.
export const hasGoldRing = (game: Game) => game.status === 'library' && isHundred(game.steamStats)
// A game's tile, row or Playing card class: base + "hundred" (gold ring) or "priority" (blue)
export const gameClass = (base: string, game: Game) =>
  hasGoldRing(game) ? `${base} hundred` : game.priority ? `${base} priority` : base

export function GameBadge({ game }: { game: Game }) {
  if (!isPlayed(game)) return null
  if (game.ending === 'paused') return <span className="game-mark paused" title={t('Paused')}><CirclePause aria-label={t('Paused')} /></span>
  if (game.ending === 'dropped') return <span className="game-mark dropped" title={t('Dropped')}><CircleX aria-label={t('Dropped')} /></span>
  if (game.status === 'playing' && isHundred(game.steamStats)) return null // the gold bar says it
  if (game.completed) return <span className="game-mark done" title={t('Completed')}><CircleCheck aria-label={t('Completed')} /></span>
  return null
}

export default GameDialog
