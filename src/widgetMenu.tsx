import { StrictMode, useEffect, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { invoke } from './invoke'
import { Power, Settings } from 'lucide-react'
import './index.css'
import { animationsOn, startClosingAnimations, TIMING } from './animations'
import { applyAppearance, loadAppearance } from './appearance'
import ContextMenu, { type MenuItem } from './ContextMenu'
import CrashBoundary from './CrashBoundary'
import { onFocusLost } from './focusLost'
import { startMenuPresses } from './menuPress'
import { t, useLanguage } from './i18n'
import HardwareGraph from './HardwareGraph'
import HardwareMenu from './hardwareMenu'
import SpotifyMenu from './spotifyMenu'
import OverlayMenu, { type OverlayAbout } from './overlayMenu'
import MouseBatteryPopup from './MouseBatteryPopup'
import PurifierRemote from './PurifierRemote'
import { isPcApp } from './platform'
import { startProblemLog } from './problemLog'
import { loadLive } from './airPurifier'

// The right-click menu of SyncR's windows outside the app (the Hardware widget, the Spotify
// strip and widget, the performance overlay): a page of its own in a see-through window over the whole monitor (widget_menu.rs). The
// window is made hidden as soon as the mouse is over one of them, so a right-click shows the menu
// at once; it's removed when the menu closes, or a few seconds after the mouse leaves without a
// right-click. The app's own menu (ContextMenu), so it looks and behaves the same. Whose menu it
// is comes with each right-click: one window serves them all.
// The mouse battery strip's left click shows its pop-up here too (MouseBatteryPopup), above the strip.
// Its right-click shows a one-item menu (its settings…). The air purifier strip's right-click:
// Turn off / Turn on (grayed before any reading) and its settings…; its left click, its remote
// (PurifierRemote). The Hardware widget's left click, or "Graph" in its menu: its graph (HardwareGraph).

// Whose menu, where to open: the mouse, and the window's size, in screen pixels
interface OpenAt {
  for: 'hardware' | 'spotify-strip' | 'spotify-widget' | 'mouse-battery' | 'air-purifier' | 'performance-overlay'
  popup?: boolean // its pop-up (mouse battery, air purifier's remote, hardware graph), not a menu
  anchor?: { left: number; top: number; right: number; bottom: number } | null // the pop-up's owner, screen pixels
  x: number
  y: number
  w: number
  h: number
  about?: OverlayAbout | null // what the performance overlay is over: always there for its menu
  monitors: number // how many monitors (the Spotify strip's "Use the other screen in full screen" needs two)
}
declare global {
  interface Window {
    openWidgetMenu?: (at: OpenAt) => void // called by Rust on a right-click (show in widget_menu.rs)
  }
}

// What each owner's menu gets: where to open (CSS pixels), a way to tell Rust (and through it the
// main window) a choice, and closing
export interface MenuProps<Choice> {
  x: number
  y: number
  send: (action: 'choice' | 'settings' | 'hide', choice?: Choice) => Promise<void> // hide: the performance overlay's
  onClose: () => void
}

const send = async (action: string, choice?: unknown) => {
  if (isPcApp()) await invoke('widget_menu', { action, choice }).catch(console.error)
}

// The window may still be getting the monitor's size: the menu is placed once it has it (it keeps
// itself inside the window), or after a second whatever happens, so it always shows
const sized = (at: OpenAt) => Math.abs(innerWidth * devicePixelRatio - at.w) <= 2 && Math.abs(innerHeight * devicePixelRatio - at.h) <= 2

function WidgetMenu() {
  useLanguage()
  const [at, setAt] = useState<OpenAt | null>(null)
  const [ready, setReady] = useState(false)

  // Loaded and waiting, hidden. Right-clicked: the app's look is read again (it may have changed
  // while it waited), and the owner's menu is made fresh, so it reads its settings again too
  useEffect(() => {
    window.openWidgetMenu = (next) => {
      applyAppearance(loadAppearance())
      setAt(next)
    }
    void send('loaded')
    return () => {
      window.openWidgetMenu = undefined
    }
  }, [])

  useEffect(() => {
    if (!at || ready) return
    const check = () => sized(at) && setReady(true)
    check()
    const late = setTimeout(() => setReady(true), 1000)
    addEventListener('resize', check)
    return () => {
      clearTimeout(late)
      removeEventListener('resize', check)
    }
  }, [at, ready])
  // Shown once drawn (the next frame; a hidden page may get none, so at most 100 ms later)
  useEffect(() => {
    if (!ready) return
    let shown = false
    const show = () => {
      if (!shown) void send('ready')
      shown = true
    }
    requestAnimationFrame(show)
    const late = setTimeout(show, 100)
    return () => clearTimeout(late)
  }, [ready])

  // Closing: the menu's closing animation, then the window goes. Another window taking the
  // focus (a click on another monitor, Alt+Tab) closes it too.
  const [closing, setClosing] = useState(false)
  useEffect(() => {
    if (!closing) return
    const done = setTimeout(() => void send('close'), animationsOn() ? TIMING.closeSmall : 0)
    return () => clearTimeout(done)
  }, [closing])
  useEffect(() => {
    if (at) return onFocusLost(() => setClosing(true))
  }, [at])

  if (!at || !ready || closing) return null
  const props = { x: at.x / devicePixelRatio, y: at.y / devicePixelRatio, send, onClose: () => setClosing(true) }
  const settings = () => {
    void send('settings')
    setClosing(true)
  }
  if (at.for === 'air-purifier' && at.popup)
    return <PurifierRemote anchor={at.anchor ?? null} {...props} onSettings={settings} />
  if (at.for === 'air-purifier') {
    // Its state as the main window last saved it (it may have changed while the menu waited)
    const status = loadLive().status
    const items: MenuItem[] = [
      {
        label: status?.on ? t('Turn off|purifier') : t('Turn on|purifier'),
        icon: Power,
        disabled: !status,
        onClick: () => void send('choice', { power: !status?.on }),
      },
      { label: t('Air purifier settings…'), icon: Settings, onClick: () => void send('settings') },
    ]
    return <ContextMenu x={props.x} y={props.y} items={items} onClose={props.onClose} />
  }
  if (at.for === 'mouse-battery') {
    if (!at.popup) {
      const items: MenuItem[] = [{ label: t('Mouse battery settings…'), icon: Settings, onClick: () => void send('settings') }]
      return <ContextMenu x={props.x} y={props.y} items={items} onClose={props.onClose} />
    }
    return <MouseBatteryPopup anchor={at.anchor ?? null} x={props.x} y={props.y} onSettings={settings} onClose={props.onClose} />
  }
  if (at.for === 'performance-overlay') return <OverlayMenu {...props} about={at.about!} />
  if (at.for === 'hardware' && at.popup) return <HardwareGraph anchor={at.anchor ?? null} {...props} onSettings={settings} />
  // Its menu closes as "Graph" is pressed (onClose first): the window stays, for the graph
  const graph = () => {
    setClosing(false)
    setAt({ ...at, popup: true })
  }
  return at.for === 'hardware' ? <HardwareMenu {...props} onGraph={graph} /> : <SpotifyMenu {...props} widget={at.for === 'spotify-widget'} monitors={at.monitors ?? 1} />
}

// It crashed: the window goes. Left there, see-through over the whole monitor, it would take every click.
function Crashed() {
  useEffect(() => void send('close'), [])
  return null
}

startProblemLog()
applyAppearance(loadAppearance()) // the app's scale, font and animations setting
startClosingAnimations()
startMenuPresses()
createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <CrashBoundary fallback={() => <Crashed />}>
      <WidgetMenu />
    </CrashBoundary>
  </StrictMode>,
)
