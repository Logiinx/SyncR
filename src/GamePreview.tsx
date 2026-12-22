import { useEffect, useRef, useState } from 'react'
import { t } from './i18n'
import { ChevronDown, Plus } from 'lucide-react'
import CloseButton from './CloseButton'
import Window from './Window'
import { ADD_PLACES, addGame, allPlatforms, isReleased, releaseAndPlatforms, statusLabel } from './games'
import type { FoundGame } from './igdb'
import { coverMenuItems, WindowCover } from './GameCover'
import type { GameStatus } from './db'
import { GameExtrasInfo, GamePricesInfo, GameSaleRow, TrailerButton, TrailerPanel, TrailerTheater } from './GameExtrasView'
import { useNarrow } from './useNarrow'
import ContextMenu from './ContextMenu'

// A game that isn't in your list yet (Calendar, search results): the cover; on the right the
// name, release, all platforms, where it is in your list, the extras (developer, publisher,
// modes), then the add button and "Trailer" (PC: the trailer view in place of the window;
// phone: a panel below it). Not out yet: "Add to Upcoming"; out: "Add to list", a menu of statuses.
// ✕, Escape or a click outside closes it.
function GamePreview(props: { game: FoundGame; release: string; status?: GameStatus; onClose: () => void }) {
  const { game, release, status, onClose } = props
  const label = statusLabel(status)
  const [trailerOpen, setTrailerOpen] = useState(false)
  const [menu, setMenu] = useState<{ x: number; y: number; cover?: boolean } | null>(null) // "Add to list", or Copy image (cover: right-clicked on it)
  const narrow = useNarrow() // PC: the trailer opens in its own view; phone: below the window
  const popupRef = useRef<HTMLDivElement>(null)
  // So Escape still works once added: the clicked button is gone (Window focuses it on opening,
  // also back from the trailer view: a new window)
  useEffect(() => popupRef.current?.focus({ preventScroll: true }), [status])

  // Only the list's own fields are saved (not the calendar's rank etc.). Its release date follows
  // the usual rule (PC first); a vague date keeps its label ("Q1 2027") and sorts last.
  function add(to: GameStatus, completed?: boolean) {
    const { igdbId, name, coverId, platforms, releaseDate, releaseLabel } = game
    addGame({ igdbId, name, coverId, platforms, releaseDate, releaseLabel }, to, completed)
  }

  if (trailerOpen && !narrow) {
    return (
      <TrailerTheater
        igdbId={game.igdbId}
        title={game.name}
        release={release}
        platforms={allPlatforms(game.platforms)}
        onBack={() => setTrailerOpen(false)}
        onClose={onClose}
      />
    )
  }
  const released = isReleased(game)
  // PC: under the details. Phone: a row of its own under the cover (too wide beside it in French)
  const actions = (
    <div className="calendar-popup-actions">
      {!status && !released && (
        <button className="gd-action calendar-popup-pin" onClick={() => add('waiting')}>
          <Plus size={15} /> <span>{t('Add to Upcoming')}</span>
        </button>
      )}
      {!status && released && (
        <button
          className="gd-action calendar-popup-pin"
          onClick={(e) => {
            const box = e.currentTarget.getBoundingClientRect()
            setMenu({ x: box.left, y: box.bottom + 4 })
          }}
        >
          <Plus size={15} /> <span>{t('Add to list')}</span> <ChevronDown size={14} />
        </button>
      )}
      <TrailerButton
        igdbId={game.igdbId}
        open={trailerOpen}
        onToggle={() => setTrailerOpen(!trailerOpen)}
      />
    </div>
  )
  return (
    <Window
      className="dialog calendar-popup"
      label={game.name}
      onClose={onClose}
      escapeCloses={!menu} // Escape first closes the menu
      ref={popupRef}
      inRow
      beside={trailerOpen && <TrailerPanel igdbId={game.igdbId} />}
    >
      <div className="calendar-popup-head">
        <WindowCover coverId={game.coverId} className="calendar-popup-cover" onMenu={(x, y) => setMenu({ x, y, cover: true })} />
        <div className="calendar-popup-main">
          <div className="dialog-head gd-head">
            <h2>{game.name}</h2>
            <CloseButton onClick={onClose} />
          </div>
          {/* One line, like the game window: "12 Mar 2027 · in 4 months · PC, Android" */}
          <p className="calendar-popup-info">{releaseAndPlatforms(release, game.platforms)}</p>
          {label && <p className="calendar-popup-info">{t('In {place}', { place: label })}</p>}
          <GameExtrasInfo igdbId={game.igdbId} />
          <GamePricesInfo igdbId={game.igdbId} name={game.name} released={released} />
          {!narrow && actions}
        </div>
      </div>
      {narrow && actions}
      {/* Phone only: too wide for the column beside the cover */}
      <div className="calendar-popup-sales"><GameSaleRow igdbId={game.igdbId} /></div>
      {menu && (
        <ContextMenu
          x={menu.x}
          y={menu.y}
          items={menu.cover && game.coverId ? coverMenuItems(game.coverId) : ADD_PLACES.map((place) => ({ label: t(place.label), icon: Plus, onClick: () => add(place.status, place.completed) }))}
          onClose={() => setMenu(null)}
        />
      )}
    </Window>
  )
}

export default GamePreview
