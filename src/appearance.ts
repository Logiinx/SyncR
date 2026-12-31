import { invoke } from './invoke'
import { t } from './i18n'
import { isAndroidApp } from './platform'
import { read, write } from './localState'
import { COLORS } from './cardColors'

// How the app looks on this device (Settings dialog). Stored per device, never synced.

export interface Appearance {
  scale: number // whole app, in % (like a browser's zoom)
  font: FontId // note text only
  fontSize: number // note text only, in px
  showDates: boolean // dates in the note list
  animations: boolean // slides and fades (off: things just appear)
  // A short sign that a sync sent or received changes (syncSign.ts): a line sweeping under the
  // tabs, a glow around the edge, or none. Never with animations off.
  syncSign: SyncSign
  syncSignColor: string // a palette color id (cardColors.ts COLORS): var(--text-<id>)
  // Black for OLED screens (their pixels are off there): the page black with menus and windows a
  // touch lighter, or those black too (index.css, .oled-black / .oled-all-black)
  background: Background
}

export type Background = 'gray' | 'black' | 'all-black'

export type SyncSign = 'off' | 'sweep' | 'edge'

// Fonts for the note text. The four named ones are built into the app (fonts.css),
// so they look the same on every device.
export const FONTS = {
  system: { name: '', css: 'system-ui, sans-serif' },
  'sans-serif': { name: 'Sans-serif', css: 'sans-serif' },
  inter: { name: 'Inter', css: "'Inter Variable', sans-serif" },
  'google-sans-flex': { name: 'Google Sans Flex', css: "'Google Sans Flex Variable', sans-serif" },
  literata: { name: 'Literata', css: "'Literata Variable', serif" },
  'jetbrains-mono': { name: 'JetBrains Mono', css: "'JetBrains Mono Variable', monospace" },
}
export type FontId = keyof typeof FONTS
export const fontName = (id: FontId) => (id === 'system' ? t('Default font') : FONTS[id].name)

export const SCALE_MIN = 80
export const SCALE_MAX = 150
export const FONT_SIZE_MIN = 12
export const FONT_SIZE_MAX = 24

const KEY = 'syncr.appearance'
export const DEFAULTS: Appearance = { scale: 100, font: 'system', fontSize: 16, showDates: true, animations: true, syncSign: 'off', syncSignColor: 'green', background: 'gray' }

export function loadAppearance(): Appearance {
  const saved = { ...DEFAULTS, ...read<Partial<Appearance>>(KEY, {}) }
  if (!(saved.font in FONTS)) saved.font = DEFAULTS.font
  if (!['off', 'sweep', 'edge'].includes(saved.syncSign)) saved.syncSign = DEFAULTS.syncSign // i18n-ok
  if (!COLORS.some(({ id }) => id === saved.syncSignColor)) saved.syncSignColor = DEFAULTS.syncSignColor
  if (!['gray', 'black', 'all-black'].includes(saved.background)) saved.background = DEFAULTS.background // i18n-ok
  return saved
}

export function saveAppearance(appearance: Appearance) {
  write(KEY, appearance)
  applyAppearance(appearance)
}

// The current app scaling as a factor (1.1 = 110 %). Mouse positions (clientX, …) are in
// screen pixels; divide them by this to place something at that spot in the zoomed page.
export function currentZoom() {
  return Number(document.documentElement.style.getPropertyValue('--zoom')) || 1
}

// An element's exact height in the page's own pixels. offsetHeight rounds it (a 33.2 px bar gives
// 33), so things pinned under a pinned bar from it slid a fraction of a pixel on the first scroll.
export function exactHeight(element: HTMLElement) {
  return element.getBoundingClientRect().height / currentZoom()
}

// One screen pixel in the page's own pixels (app scaling × Windows' display scaling), as
// --device-px: the windows' rise stops on whole screen pixels only (index.css, window-rise).
// Followed when the window moves to a screen with another scaling. The pop-ups set it too (main.tsx).
export function setDevicePixel() {
  document.documentElement.style.setProperty('--device-px', `${1 / (currentZoom() * devicePixelRatio)}px`)
}
function followDevicePixel() {
  matchMedia(`(resolution: ${devicePixelRatio}dppx)`).addEventListener(
    'change',
    () => {
      setDevicePixel()
      followDevicePixel()
    },
    { once: true },
  )
}
followDevicePixel()

// The background, and animations on or off (also in the pop-up, which takes nothing else from here). The phone's bars
// follow: through theme-color for the web app (index.html reads the setting too, so the start is
// black already), through the Android side for the Android app (it keeps it for the next start,
// with Animations, for its own lock page).
export function applyBackground({ background, animations }: Appearance) {
  const root = document.documentElement
  root.classList.toggle('oled-black', background === 'black')
  root.classList.toggle('oled-all-black', background === 'all-black')
  // Animations off (see .no-animations in index.css, animations.ts)
  root.classList.toggle('no-animations', !animations)
  const color = getComputedStyle(root).getPropertyValue('--bg').trim()
  if (!color) return
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', color)
  if (isAndroidApp()) invoke('phone_background', { color, animations }).catch((error) => console.error('Background:', error))
}

// The colors as they are with the dark gray background, whatever the setting: for the video
// player's controls and chat, which keep their own look (they have their own black switches).
// Taking the classes off and back in the same moment draws nothing in between.
export function grayColors(names: string[]) {
  const root = document.documentElement
  const classes = ['oled-black', 'oled-all-black'].filter((name) => root.classList.contains(name)) // i18n-ok
  root.classList.remove(...classes)
  const css = getComputedStyle(root)
  const colors = Object.fromEntries(names.map((name) => [name, css.getPropertyValue(name).trim()]))
  root.classList.add(...classes)
  return colors
}

export function applyAppearance(appearance: Appearance) {
  const { scale, font, fontSize, showDates } = appearance
  applyBackground(appearance)
  const root = document.documentElement
  // Scaling: CSS zoom on the whole page. --zoom lets heights based on the window (100vh)
  // be divided back, otherwise the app would be taller than the window (see index.css).
  const zoom = String(scale / 100)
  root.style.zoom = zoom
  root.style.setProperty('--zoom', zoom)
  setDevicePixel()
  // Font and size of the note text (see .editor .tiptap in index.css)
  root.style.setProperty('--note-font', FONTS[font].css)
  root.style.setProperty('--note-size', `${fontSize}px`)
  // Dates in the note list (see .hide-note-dates in index.css)
  root.classList.toggle('hide-note-dates', !showDates)
}
