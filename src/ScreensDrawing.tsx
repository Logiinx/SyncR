import { useEffect, useState } from 'react'
import { invoke } from '@tauri-apps/api/core'
import { availableMonitors, primaryMonitor, type Monitor } from '@tauri-apps/api/window'
import { t } from './i18n'
import { isPcApp } from './platform'

// Settings' pictures of all the screens, drawn small as Windows arranges them (their own shapes,
// the taskbar at the bottom): Alerts / Phone → Pop-up (PopupPlaceSettings.tsx) and Black screen
// (BlackScreenSettings.tsx). Each screen shows "Main screen" / "Screen 2", and under it, dim, the
// name the monitor gives itself ("AOC Q27G3XMN", screens.rs).

// What Rust tells about a screen (screen_names)
type ScreenName = { device: string; path: string; name: string }

// The screens, read from Windows when the page opens. onRead: once they're known.
export function useMonitors(onRead?: (monitors: Monitor[], main: Monitor | null) => void) {
  const [monitors, setMonitors] = useState<Monitor[]>([])
  const [main, setMain] = useState<Monitor | null>(null)
  const [names, setNames] = useState<ScreenName[]>([])
  useEffect(() => {
    // All together: a screen clicked before its own name is known would be saved under the wrong one
    const screenNames = isPcApp()
      ? invoke<ScreenName[]>('screen_names').catch((error): ScreenName[] => {
          console.error(error)
          return []
        })
      : []
    Promise.all([availableMonitors(), primaryMonitor(), screenNames])
      .then(([monitors, main, names]) => {
        setNames(names)
        setMonitors(monitors)
        setMain(main)
        onRead?.(monitors, main)
      })
      .catch((error) => console.error(error))
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once, when the page opens
  }, [])
  return { monitors, main, names }
}

// A screen as drawn: key = its Windows name ('' for a stand-in when Windows lists none), its place
// and size as parts of the picture, the work area's height as a part of the screen. path: the
// monitor's device path (stays the same when Windows renumbers the screens), else its Windows name.
export type Drawn = {
  key: string
  monitor: Monitor | null
  name: string
  model: string
  path: string
  left: number
  top: number
  width: number
  height: number
  work: number
}

export function layout(monitors: Monitor[], main: Monitor | null, names: ScreenName[]): { screens: Drawn[]; ratio: number } {
  if (!monitors.length) {
    return { screens: [{ key: '', monitor: null, name: t('Main screen'), model: '', path: '', left: 0, top: 0, width: 1, height: 1, work: 0.95 }], ratio: 16 / 9 }
  }
  const left = Math.min(...monitors.map((m) => m.position.x))
  const top = Math.min(...monitors.map((m) => m.position.y))
  const width = Math.max(...monitors.map((m) => m.position.x + m.size.width)) - left
  const height = Math.max(...monitors.map((m) => m.position.y + m.size.height)) - top
  // Named like Windows' own order: the main screen, then the others from left to right
  const others = monitors.filter((m) => m.name !== main?.name).sort((a, b) => a.position.x - b.position.x)
  const screens = monitors.map((m) => {
    const known = names.find((n) => n.device === m.name)
    return {
      key: m.name ?? '',
      monitor: m,
      name: m.name === main?.name ? t('Main screen') : t('Screen {n}', { n: others.indexOf(m) + 2 }),
      model: known?.name ?? '',
      path: known?.path || (m.name ?? ''),
      left: (m.position.x - left) / width,
      top: (m.position.y - top) / height,
      width: m.size.width / width,
      height: m.size.height / height,
      work: m.workArea.size.height / m.size.height,
    }
  })
  return { screens, ratio: width / height }
}

// The picture's largest size, and the gap between two screens (px)
const MAX_WIDTH = 300
const MAX_HEIGHT = 150
const GAP = 3

const percent = (part: number) => `${part * 100}%`

// The whole picture's box. The gap around each screen sticks out by GAP, so the screens' outer
// edges line up with the names. wide: as wide as the row allows (Window Layout's, where windows are
// drawn on it), still at most MAX_HEIGHT tall.
export function pictureStyle(ratio: number, wide = false): React.CSSProperties {
  const width = wide ? '100%' : `min(100%, ${MAX_WIDTH}px)`
  return { aspectRatio: `${ratio}`, width: `calc(min(${width}, ${MAX_HEIGHT * ratio}px) + ${2 * GAP}px)`, margin: -GAP }
}

// One screen's place in the picture. --work: where its taskbar starts (filled below it, index.css)
export function screenStyle(screen: Drawn): React.CSSProperties {
  return {
    left: `calc(${percent(screen.left)} + ${GAP}px)`,
    top: `calc(${percent(screen.top)} + ${GAP}px)`,
    width: `calc(${percent(screen.width)} - ${2 * GAP}px)`,
    height: `calc(${percent(screen.height)} - ${2 * GAP}px)`,
    '--work': percent(screen.work),
  } as React.CSSProperties
}

// Its part above the taskbar (where the names and spots sit)
export function workStyle(screen: Drawn): React.CSSProperties {
  return { height: percent(screen.work) }
}

// Its tooltip: "Main screen · AOC Q27G3XMN (2560 × 1440)"
export function screenTitle(screen: Drawn) {
  if (!screen.monitor) return undefined
  const name = screen.model ? `${screen.name} · ${screen.model}` : screen.name
  return `${name} (${screen.monitor.size.width} × ${screen.monitor.size.height})`
}

// Its names, dim in its middle: ours, and the monitor's own under it
export function ScreenNames({ screen }: { screen: Drawn }) {
  return (
    <span className="screen-picture-name">
      <span>{screen.name}</span>
      {screen.model && <span className="screen-picture-model">{screen.model}</span>}
    </span>
  )
}
