import { useEffect, useState, useSyncExternalStore } from 'react'
import { invoke } from '@tauri-apps/api/core'
import { listen } from '@tauri-apps/api/event'
import { animationsOn } from './animations'
import { read, write } from './localState'
import { subscribe as onLanguageChange, t } from './i18n'
import { type HardwareSettings, type StripSize, THEMES as HARDWARE_THEMES, FRAMES as HARDWARE_FRAMES, fullScreenOffOnce, nextSize } from './hardware'
import { isPcApp } from './platform'

// Spotify module (PC, Settings → Spotify): what Spotify plays, as a strip in the taskbar or a
// floating widget. Its settings are kept on this device, never synced. The reading is in Rust
// (spotify.rs, from Windows' media info: no Spotify sign-in): this sends it the settings, at start
// and on every change. Off: Rust reads nothing.

export type ShowAs = 'strip' | 'widget'
export type Room = 'grow' | 'keep' | 'none'

export interface SpotifySettings {
  on: boolean
  showAs: ShowAs // in the taskbar, left of the mouse battery, or floating on the desktop
  room: Room // the strip's room for ⏮ ⏭: made on hover (it grows to the left), always kept, or no ⏮ ⏭ at all (just ⏯)
  stripSize: StripSize // the strip's cover and text (.claude/mockups/spotify-strip-bigger.html)
  warned: boolean // "✕ quits SyncR, and Spotify's song with it" was shown once
  // The floating widget's: its top left on screen (pixels) once moved, above other windows or on
  // the desktop, can't be dragged, size (%) and how solid its box is (%)
  place: [number, number] | null
  onTop: boolean
  locked: boolean
  size: number
  background: number
  theme: Exclude<HardwareSettings['theme'], 'blue'> // the widget's colors, as the Hardware widget's but without SyncR blue
  coverColors: boolean // the widget's box takes a dark tint of the cover's main color
  frame: HardwareSettings['frame'] | 'cover' | 'coverFading' // the line around the widget's box; the cover's color all around, or fading into gray under the text
  scrollNames: boolean // a name too long for its room scrolls (strip and widget)
  hideFullScreen: boolean // the widget, when on top, steps aside while a full-screen app is in front on its monitor
  fadePaused: boolean // the widget fades to faint after 2 min paused
  floatFullScreen: boolean // shown as the strip: the widget stands in for it on another monitor while a full-screen app hides the taskbar
  pauseForVideos: boolean // Spotify pauses when a video is heard in SyncR's players, and goes on once they're closed
}

// Names of the choices, for Settings → Spotify and the strip's right-click menu (spotifyMenu.tsx)
export const SHOW_AS: [ShowAs, () => string][] = [
  ['strip', () => t('Taskbar strip')],
  ['widget', () => t('Floating widget')],
]

// The widget's Background › list (its menu); Size › is the Hardware widget's (SIZES)
export const BACKGROUNDS = [100, 80, 60, 40, 20, 0]
// The widget's themes: the Hardware widget's names (Dark gray, OLED), its SyncR blue left out
export const THEMES = HARDWARE_THEMES.filter((item): item is [SpotifySettings['theme'], () => string] => item[0] !== 'blue')
// The widget's frames: the Hardware widget's, then the cover's color (.claude/mockups/spotify-frame.html, A and C)
export const FRAMES: [SpotifySettings['frame'], () => string][] = [
  ...HARDWARE_FRAMES,
  ['cover', () => t('Cover color')],
  ['coverFading', () => t('Cover color, fading')],
]

const KEY = 'syncr.spotify'
const DEFAULTS: SpotifySettings = {
  on: false,
  showAs: 'strip',
  room: 'grow',
  stripSize: 'large',
  warned: false,
  place: null,
  onTop: true,
  locked: false,
  size: 100,
  background: 60,
  theme: 'dark',
  coverColors: true,
  frame: 'coverFading',
  scrollNames: true,
  hideFullScreen: false,
  fadePaused: true,
  floatFullScreen: true,
  pauseForVideos: true,
}

// As saved on this device, also for the right-click menu (its own page, spotifyMenu.tsx)
export const storedSpotify = (): SpotifySettings => ({ ...DEFAULTS, ...fullScreenOffOnce(KEY, read<Partial<SpotifySettings>>(KEY, {})) })

let current: SpotifySettings = storedSpotify()
let preview: Partial<SpotifySettings> | null = null // a background or size under the mouse in the widget's menu
const listeners = new Set<() => void>()

export function saveSpotify(change: Partial<SpotifySettings>) {
  current = { ...current, ...change }
  write(KEY, current)
  listeners.forEach((listener) => listener())
  send()
}

function subscribe(listener: () => void) {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

export function useSpotify() {
  return useSyncExternalStore(subscribe, () => current)
}

function send() {
  if (!isPcApp()) return
  const { on, showAs, room, stripSize, place, onTop, locked, size, background, theme, coverColors, frame, scrollNames, hideFullScreen, fadePaused, floatFullScreen, pauseForVideos } = { ...current, ...preview }
  const config = { on, showAs, room, stripSize, animations: animationsOn(), place, onTop, locked, size, background, theme, coverColors, frame, scrollNames, hideFullScreen, fadePaused, floatFullScreen, pauseForVideos }
  invoke('spotify_config', { config }).catch(console.error)
}

// Main window only (main.tsx), once at start
export function startSpotify() {
  if (!isPcApp()) return
  // The taskbar strip's words, in the app's language: the volume as it shows while the wheel turns
  // (Rust puts the number in). Its tooltip is the song's own title and artist, made in Rust.
  const sendWords = () => void invoke('spotify_words', { volumeLine: t('Volume {percent}%') }).catch(console.error)
  sendWords()
  onLanguageChange(sendWords)
  if (current.on) send()
  // The strip's and the widget's right-click menu (widget_menu.rs): a changed option, a background
  // or size shown while pointed at, or "Hide widget" (the module off). "Spotify settings…" is
  // App's (listenSpotifyOpen). A choice draws the widget once, with it: not first with the saved
  // setting, which would flash it between the preview and the choice.
  void listen<SpotifyMenuChoice>('spotify-menu', ({ payload }) => {
    if (payload.change) {
      preview = null
      saveSpotify(payload.change)
    } else if (payload.preview !== undefined) {
      preview = payload.preview ?? null
      if (current.on) send()
    }
    if (payload.hide) saveSpotify({ on: false })
  })
  // Ctrl + mouse wheel over the widget: one size up or down per notch (Rust ignores it when locked)
  void listen<number>('spotify-widget-zoom', ({ payload: step }) => {
    const size = nextSize(current.size, step)
    if (size !== current.size) saveSpotify({ size })
  })
  // The widget was dragged: kept here; Rust knows it already
  void listen<[number, number]>('spotify-widget-moved', ({ payload: place }) => {
    current = { ...current, place }
    write(KEY, current)
  })
  // Settings → Animations changed (appearance.ts sets a class on the page): the buttons' fade too
  let animations = animationsOn()
  new MutationObserver(() => {
    if (animationsOn() === animations) return
    animations = animationsOn()
    if (current.on) send()
  }).observe(document.documentElement, { attributes: true, attributeFilter: ['class'] })
}

export interface SpotifyMenuChoice {
  change?: Partial<SpotifySettings>
  hide?: boolean
  preview?: Partial<SpotifySettings> | null // shown on the widget, not saved (null: back to the saved one)
}

// "Spotify settings…" in the strip's and the widget's menu: App opens Settings on the Spotify section
export function listenSpotifyOpen(open: () => void) {
  if (!isPcApp()) return () => {}
  const stop = listen('spotify-open', open)
  return () => void stop.then((unlisten) => unlisten())
}

// As spotify.rs sends it (null: Spotify closed, or nothing loaded)
export interface Song {
  title: string
  artist: string
  album: string
  playing: boolean
  cover: string | null // a data: address
}

// The song now, for Settings → Spotify (undefined: not known yet; null: nothing playing)
export function useSpotifySong(on: boolean) {
  const [song, setSong] = useState<Song | null | undefined>(undefined)
  useEffect(() => {
    setSong(undefined)
    if (!isPcApp() || !on) return
    let gone = false
    // Listening first, then asking: a change in between can't be missed (just turned on, the
    // first reading comes as an event)
    const stop = listen<Song | null>('spotify', (event) => setSong(event.payload))
    void stop.then(() => invoke<Song | null>('spotify_status')).then((now) => !gone && setSong((was) => (was === undefined ? now : was)), console.error)
    return () => {
      gone = true
      void stop.then((unlisten) => unlisten())
    }
  }, [on])
  return song
}
