import { useEffect, useRef, useState } from 'react'
import { t } from './i18n'
import { X } from 'lucide-react'
import { currentZoom } from './appearance'
import { useBack } from './backStack'
import { useCoversPage } from './openWindows'
import ContextMenu from './ContextMenu'
import { imageMenuItems } from './image'

// Opens the full-screen view of an image (an image clicked in a note, image.ts, or in an
// email, MailReader.tsx)
export function openImageViewer(url: string) {
  window.dispatchEvent(new CustomEvent('open-image', { detail: url }))
}

// Full-screen image view, fitted to the window (never bigger than its real size). The scroll
// wheel zooms around the mouse (fitted up to 8× real size); zoomed in, drag to move it. Click
// the image: fit ↔ real size (around the click). Close: click the dark area, ✕, Escape, or the
// phone's back button. Right-click (long press on a phone) the image: Copy image, Save image…. Mounted once per window (App.tsx, ReminderPopup.tsx).
// Sizes are in screen pixels (mouse, window), divided by the app scaling when drawn. In the PC's pop-up
// it only covers the open email (index.css).

const MARGIN = 16 // screen px around the fitted image
const MAX_SCALE = 8

interface View {
  scale: number // screen px per image px
  x: number // the image's top left corner, screen px from the viewer's
  y: number
}

interface Press {
  x: number
  y: number
  from: View
  onImage: boolean
  moved: boolean
}

function ImageViewer() {
  const [url, setUrl] = useState<string | null>(null)
  const [size, setSize] = useState<{ w: number; h: number } | null>(null) // the image's real size
  const [view, setViewState] = useState<View | null>(null)
  // The latest view at once: wheel steps can come faster than the screen redraws
  const viewNow = useRef<View | null>(null)
  const setView = (next: View | null) => {
    viewNow.current = next
    setViewState(next)
  }
  const overlay = useRef<HTMLDivElement>(null)
  const press = useRef<Press | null>(null)
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null)

  useEffect(() => {
    const onOpen = (e: Event) => {
      setUrl((e as CustomEvent<string>).detail)
      setMenu(null)
      setSize(null)
      setView(null)
    }
    window.addEventListener('open-image', onOpen)
    return () => window.removeEventListener('open-image', onOpen)
  }, [])
  // Back (phone gesture, mouse button: backStack.ts) closes it instead of leaving the app
  useBack(() => setUrl(null), url !== null)
  useCoversPage(url !== null)

  // Escape closes it, before anything else gets it (an open email would go back to the list).
  // The viewer takes the keyboard, which may be inside an email's frame after the click.
  useEffect(() => {
    if (!url) return
    overlay.current?.focus()
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || document.querySelector('.image-viewer .context-menu')) return // the menu's own
      e.preventDefault()
      e.stopPropagation()
      close()
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [url])

  function close() {
    setUrl(null)
    setMenu(null)
  }

  // The menu's backdrop sits inside the viewer: its clicks and wheel are the menu's, not the viewer's
  const inMenu = (e: React.SyntheticEvent) => !!(e.target as Element).closest('.menu-backdrop')

  // Fitted and centered in the window
  function fitted({ w, h } = size!): View {
    const { width, height } = overlay.current!.getBoundingClientRect()
    const scale = Math.min(1, (width - MARGIN * 2) / w, (height - MARGIN * 2) / h)
    return { scale, x: (width - w * scale) / 2, y: (height - h * scale) / 2 }
  }

  // Zoomed to `scale` (kept between fitted and the maximum), the spot under the mouse staying put
  function zoomTo(scale: number, mouse: { clientX: number; clientY: number }) {
    const view = viewNow.current
    if (!size || !view) return
    const { left, top } = overlay.current!.getBoundingClientRect()
    const x = mouse.clientX - left
    const y = mouse.clientY - top
    const fit = fitted()
    scale = Math.min(MAX_SCALE, Math.max(fit.scale, scale))
    if (scale === fit.scale) return setView(fit) // back to fitted: centered again
    const k = scale / view.scale
    setView({ scale, x: x - (x - view.x) * k, y: y - (y - view.y) * k })
  }

  function onPointerDown(e: React.PointerEvent) {
    if (e.button !== 0 || !view || inMenu(e) || (e.target as Element).closest('.image-viewer-close')) return
    press.current = { x: e.clientX, y: e.clientY, from: view, onImage: e.target instanceof HTMLImageElement, moved: false }
    overlay.current?.setPointerCapture(e.pointerId)
  }

  function onPointerMove(e: React.PointerEvent) {
    const p = press.current
    if (!p || !size) return
    const dx = e.clientX - p.x
    const dy = e.clientY - p.y
    if (!p.moved && Math.hypot(dx, dy) < 4) return
    p.moved = true
    // Only a zoomed-in image moves
    if (p.from.scale > fitted().scale) setView({ ...p.from, x: p.from.x + dx, y: p.from.y + dy })
  }

  function onPointerUp(e: React.PointerEvent) {
    const p = press.current
    press.current = null
    if (!p || p.moved || !view) return
    if (!p.onImage) return close()
    // A click on the image: real size around the click, or back to fitted
    zoomTo(view.scale > fitted().scale ? 0 : 1, e)
  }

  if (!url) return null
  const zoom = currentZoom()
  const zoomed = !!size && !!view && view.scale > fitted().scale
  return (
    <div
      ref={overlay}
      className={zoomed ? 'image-viewer zoomed' : 'image-viewer'}
      tabIndex={-1}
      onWheel={(e) => !inMenu(e) && viewNow.current && zoomTo(viewNow.current.scale * Math.exp(-e.deltaY * 0.0015), e)}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={() => (press.current = null)}
      onContextMenu={(e) => {
        e.preventDefault()
        if (inMenu(e) || !(e.target instanceof HTMLImageElement) || !size) return
        press.current = null // a phone's long press: lifting the finger doesn't zoom
        setMenu({ x: e.clientX, y: e.clientY })
      }}
    >
      <div className="image-viewer-stage">
        <img
          src={url}
          alt=""
          draggable={false}
          onLoad={(e) => {
            const { naturalWidth: w, naturalHeight: h } = e.currentTarget
            setSize({ w, h })
            setView(fitted({ w, h }))
          }}
          style={
            size && view
              ? {
                  width: size.w,
                  height: size.h,
                  transform: `translate(${view.x / zoom}px, ${view.y / zoom}px) scale(${view.scale / zoom})`,
                }
              : { visibility: 'hidden' }
          }
        />
      </div>
      <button className="image-viewer-close" aria-label={t('Close')} title={t('Close (Esc)')} onClick={close}>
        <X size={18} />
      </button>
      {menu && <ContextMenu x={menu.x} y={menu.y} items={imageMenuItems(url, { save: true })} onClose={() => setMenu(null)} />}
    </div>
  )
}

export default ImageViewer
