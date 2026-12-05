import { useLayoutEffect, useRef } from 'react'
import { Gamepad2 } from 'lucide-react'
import { coverUrl } from './igdb'
import { imageMenuItems } from './image'

// A cover image that fades in when it arrives (index.css, img[data-fade]); one already loaded
// (seen before, in the browser's memory) shows at once, so going back to a list doesn't flicker.
// Used by every cover: GameCover below, the game window and the search preview.
export function CoverImage({ src, className, lazy, onContextMenu }: { src: string; className: string; lazy?: boolean; onContextMenu?: (e: React.MouseEvent) => void }) {
  const ref = useRef<HTMLImageElement>(null)
  const arriving = useRef(false)
  useLayoutEffect(() => {
    const img = ref.current
    arriving.current = !img?.complete
    if (img && arriving.current) delete img.dataset.fade // a new cover in the same place fades again
  }, [src])
  return (
    <img
      ref={ref}
      className={className}
      src={src}
      alt=""
      loading={lazy ? 'lazy' : undefined}
      onContextMenu={onContextMenu}
      onLoad={(e) => {
        if (!arriving.current) return
        arriving.current = false
        e.currentTarget.dataset.fade = ''
      }}
    />
  )
}

// "Copy image" for a game's cover, wherever it's right-clicked (game menu, Board card, game
// window): always the big one, even from a small list cover
export const coverMenuItems = (coverId: string) => imageMenuItems(coverUrl(coverId, 'cover_big'))

// A right-click (long press on a phone) on a list cover's picture (GameCover below), not a gamepad
export const onCover = (event: React.MouseEvent) => (event.target as Element).matches('img.game-cover')

// The big cover of the game window and the preview (className sets its size), or a gamepad when
// IGDB has none. Right-click on the PC: onMenu (the window shows coverMenuItems, so Escape closes
// that menu first).
export function WindowCover({ coverId, className, onMenu }: { coverId?: string; className: string; onMenu: (x: number, y: number) => void }) {
  return coverId ? (
    <CoverImage
      className={className}
      src={coverUrl(coverId, 'cover_big')}
      onContextMenu={(e) => {
        e.preventDefault()
        if (!matchMedia('(pointer: coarse)').matches) onMenu(e.clientX, e.clientY)
      }}
    />
  ) : (
    <span className={`${className} gd-cover-none`}>
      <Gamepad2 size={28} />
    </span>
  )
}

// A game's cover: small in list rows, big in the My games grid (or a gamepad when IGDB has none)
function GameCover({ coverId, big }: { coverId?: string; big?: boolean }) {
  return coverId ? (
    <CoverImage className="game-cover" src={coverUrl(coverId, big ? 'cover_big' : 'cover_small')} lazy />
  ) : (
    <span className="game-cover game-cover-none">
      <Gamepad2 size={big ? 28 : 14} />
    </span>
  )
}

export default GameCover
