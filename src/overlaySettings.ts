import { validIcons, type Icons } from './appIcons'
import type { PopupCorner } from './desktop'
import { t } from './i18n'
import { read } from './localState'

// The Performance overlay's settings kept on this device, and the names of what it can show: for its
// module (performanceOverlay.ts), its page in Settings and its right-click menu (overlayMenu.tsx). Apart
// from the module: the menu's page doesn't load the notes' database.

// What it can show besides the frames per second, always there (performance_overlay.rs has the same
// names). The last 10 seconds: unfolded only.
export const READINGS = ['real', 'low1', 'low01', 'time', 'limitedBy', 'graph', 'dlssVersion', 'dlssPreset', 'cpuTemp', 'cpuLoad', 'gpuTemp', 'gpuLoad', 'gpuMemUsed'] as const
export type Reading = (typeof READINGS)[number]
export type OverlayPlace = 'line' | 'unfolded'

export interface PerformanceOverlaySettings {
  on: boolean
  size: number // in %, on top of Windows' scaling of the screen (SIZES)
  word: boolean // "FPS" after the number
  line: Reading[] // ticked for the line
  unfolded: Reading[] // ticked for the unfolded box
  everyMs: number // between two numbers (SPEEDS)
  otherScreen: boolean // on another screen than the game's: no delay added to the game
  corner: PopupCorner
  edge: number // from the screen's sides, in px (EDGES)
  always: boolean // also while other windows cover the game, or it's minimized
  background: number // how solid its box is, in % (BACKGROUNDS)
  hideFromCapture: boolean // recordings and screenshots don't see it
  record: boolean // what the coach sees and says is saved (recordings.ts)
  neverRecord: LeftOutGame[] // but not in these games
}

// A game left out of the recordings (RecordingSettings.tsx)
export interface LeftOutGame {
  exe: string // the program's file name
  name: string
  icons: Icons
}

// A choice in its right-click menu, saved by the main window
export interface OverlayMenuChoice {
  change?: Partial<PerformanceOverlaySettings>
  preview?: Partial<PerformanceOverlaySettings> | null // shown, not saved (null: back to the saved ones)
  never?: { exe: string; name: string } // off over this app from now on
  highest?: { exe: string; on: boolean } // what matters most in this game: the highest FPS
  recorded?: { exe: string; name: string; on: boolean } // this game's recordings
}

export const SIZES = [100, 125, 150, 175, 200]
export const SPEEDS = [250, 500, 1000, 2000]
export const EDGES = [0, 4, 8, 12]
export const BACKGROUNDS = [100, 80, 60, 40, 20] // no 0: the text couldn't be read over a bright game
export const CORNERS: [PopupCorner, () => string][] = [
  ['top-left', () => t('Top left')],
  ['top-right', () => t('Top right')],
  ['bottom-left', () => t('Bottom left')],
  ['bottom-right', () => t('Bottom right')],
]

export const KEY = 'syncr.performanceOverlay'
const DEFAULTS: PerformanceOverlaySettings = {
  on: false,
  size: 125,
  word: true,
  line: ['real', 'limitedBy'],
  unfolded: [...READINGS],
  everyMs: 1000,
  otherScreen: false,
  corner: 'top-left',
  edge: 12,
  always: false,
  background: 80,
  hideFromCapture: false,
  record: false,
  neverRecord: [],
}

// The switches there were before each reading had its two checkboxes (2026-12-24)
interface Before {
  real?: boolean
  detailed?: boolean
  hardware?: boolean
  dlssVersion?: boolean
  dlssPreset?: boolean
}

function fromSwitches({ real, detailed, hardware, dlssVersion, dlssPreset }: Before): Record<OverlayPlace, string[]> {
  if ([real, detailed, hardware, dlssVersion, dlssPreset].every((saved) => saved === undefined)) return DEFAULTS
  const first = real === false ? [] : ['real']
  const both = [...first, 'low1', 'low01', 'time', ...(dlssVersion ? ['dlssVersion'] : []), ...(dlssPreset ? ['dlssPreset'] : []), ...(hardware ? ['cpuTemp', 'gpuTemp', 'gpuMemUsed'] : [])]
  return { line: detailed ? both : first, unfolded: [...both, 'graph', ...(hardware ? ['cpuLoad', 'gpuLoad'] : [])] }
}

// What was saved, without anything Rust wouldn't know (an older or newer version)
export function savedOverlay(saved: Partial<PerformanceOverlaySettings> & Before): PerformanceOverlaySettings {
  const { real, detailed, hardware, dlssVersion, dlssPreset, ...rest } = saved
  const before = fromSwitches({ real, detailed, hardware, dlssVersion, dlssPreset })
  const known = (list: unknown, otherwise: string[]) => READINGS.filter((reading) => (Array.isArray(list) ? list : otherwise).includes(reading))
  const neverRecord = (Array.isArray(rest.neverRecord) ? rest.neverRecord : [])
    .filter((game) => typeof game?.exe === 'string')
    .map(({ exe, name, icons }) => ({ exe, name: typeof name === 'string' ? name : exe, icons: validIcons(icons) }))
  return { ...DEFAULTS, ...rest, neverRecord, line: known(rest.line, before.line).filter((reading) => reading !== 'graph'), unfolded: known(rest.unfolded, before.unfolded) }
}

export const storedOverlay = () => savedOverlay(read(KEY, {}))

// Every reading by its group, with its name and what the ⓘ says. A function: the texts follow the language.
export const readingGroups = (): { name?: string; rows: { reading: Reading | 'fps'; label: string; about?: string }[] }[] => [
  {
    rows: [
      { reading: 'fps', label: t('Frames per second'), about: t('Always shown: it’s the overlay’s main number.') },
      { reading: 'real', label: t('Real frames'), about: t('A second number, when a game generates frames.') },
      { reading: 'low1', label: t('1% low'), about: t('How low it drops: the slowest 1% of the last minute.') },
      { reading: 'low01', label: t('0.1% low'), about: t('The slowest 0.1% of the last minute: the worst stutters. “–” until there are 1000 frames.') },
      { reading: 'time', label: t('Frame time'), about: t('The time between two frames.') },
      { reading: 'limitedBy', label: t('Limited by'), about: t('What holds the frames per second back. “GPU”: the graphics card, so lower graphics settings give more. “CPU”: the processor, so lowering them barely helps, and raising them often costs little. “FPS”: a frame limit or V-Sync. “–” for the first seconds. Needs an NVIDIA card.') },
      { reading: 'graph', label: t('Last 10 seconds'), about: t('The time between frames, drawn as a line: a spike is a stutter. Only unfolded.') },
    ],
  },
  {
    name: 'DLSS',
    rows: [
      { reading: 'dlssVersion', label: t('DLSS version'), about: t('“Off” when the game has DLSS but isn’t using it. Nothing shows for a game without DLSS. Needs an NVIDIA card.') },
      { reading: 'dlssPreset', label: t('DLSS preset'), about: t('Its letter, when you chose one in the NVIDIA app. When the game chooses, NVIDIA doesn’t say which: “game’s preset”. “DLSS RR” is Ray Reconstruction, which has presets of its own.') },
    ],
  },
  {
    name: t('CPU and GPU'),
    rows: [
      { reading: 'cpuTemp', label: t('CPU temperature') },
      { reading: 'cpuLoad', label: t('CPU load') },
      { reading: 'gpuTemp', label: t('GPU temperature'), about: t('Needs an NVIDIA card.') },
      { reading: 'gpuLoad', label: t('GPU load'), about: t('Needs an NVIDIA card.') },
      { reading: 'gpuMemUsed', label: t('GPU memory'), about: t('What all your apps use together, not the game alone. Needs an NVIDIA card.') },
    ],
  },
]
