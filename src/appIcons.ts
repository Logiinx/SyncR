import { currentZoom } from './appearance'

// Other apps' icons in Settings' lists of apps (Window Layout, Keyboard language): taken by Rust
// (window_layout.rs), kept with each app at exactly the screen pixels they're drawn at

export type Icons = Record<string, string> // a PNG data URL per pixel size

// The sizes they're drawn at, in the page's pixels
export const ICON_SIZES = { list: 20, picture: 12 }

// The icon to draw at size (page pixels): the one saved at exactly that many screen pixels (the
// same sum as window_layout.rs sizes_on_screens), else the closest bigger, else the biggest
export function iconFor(icons: Icons, size: number): string | undefined {
  const wanted = Math.round(size * currentZoom() * window.devicePixelRatio)
  const sizes = Object.keys(icons).map(Number).sort((a, b) => a - b)
  const best = sizes.includes(wanted) ? wanted : (sizes.find((saved) => saved > wanted) ?? sizes.at(-1))
  return best === undefined ? undefined : icons[best]
}

// An icon's pixels from Rust (red green blue alpha, base64) as a PNG data URL
export interface Icon {
  size: number
  pixels: string
}

export function pngs(icons: Icon[]): Icons {
  const found: Icons = {}
  for (const { size, pixels } of icons) {
    const bytes = Uint8ClampedArray.from(atob(pixels), (c) => c.charCodeAt(0))
    if (bytes.length !== size * size * 4) continue
    const canvas = document.createElement('canvas')
    canvas.width = canvas.height = size
    canvas.getContext('2d')?.putImageData(new ImageData(bytes, size, size), 0, 0)
    found[size] = canvas.toDataURL('image/png') // i18n-ok
  }
  return found
}

// What was saved, without anything broken
export function validIcons(value: unknown): Icons {
  if (!value || typeof value !== 'object') return {}
  return Object.fromEntries(Object.entries(value).filter(([size, url]) => Number(size) > 0 && typeof url === 'string' && url.startsWith('data:image/png'))) // i18n-ok
}
