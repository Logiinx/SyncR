import { useLayoutEffect, useRef } from 'react'
import { storedHardware, toFahrenheit } from './hardware'
import { decimal, percentText, t } from './i18n'
import { overlayWords, type PerformanceOverlaySettings } from './performanceOverlay'
import { Drawing } from './SettingsDrawings'

// Settings → Performance overlay's small drawings (user, 2026-12-24, mockup
// performance-overlay-drawings.html, A): the line or the unfolded box in Readings, its place and
// look in Look. Sizes and colors from performance_overlay.rs: change one here when it changes there.
// Made-up numbers, still.

export type ReadingsRow = 'line' | 'open'
export type LookRow = 'corner' | 'screen' | 'always'

type Settings = PerformanceOverlaySettings

const LOW1 = 128
const LOW01 = 91
const CPU = { celsius: 62, load: 41 }
const GPU = { celsius: 58, load: 97 }
const VERSION = '310.9'
const LETTER = 'L' // a DLSS preset

const degrees = (celsius: number) => Math.round(storedHardware().fahrenheit ? toFahrenheit(celsius) : celsius)

function dlssText({ dlssVersion, dlssPreset }: Settings, short: boolean) {
  const preset = short && dlssVersion ? LETTER : overlayWords().preset.replace('{letter}', LETTER)
  return [dlssVersion && VERSION, dlssPreset && preset].filter(Boolean).join(short ? ' ' : ' · ')
}

function Detail({ name, value }: { name?: string; value: string | number }) {
  return (
    <>
      <i />
      {name && <small>{name}</small>}
      <span className="drawn-overlay-value">{value}</span>
    </>
  )
}

function Line({ settings, detailed = false }: { settings: Settings; detailed?: boolean }) {
  const words = overlayWords()
  const dlss = dlssText(settings, true)
  return (
    <div className="drawn-overlay-line">
      <b>160</b>
      {settings.word && <small>FPS</small> /* i18n-ok: the same in every language */}
      {settings.real && <><i /><span className="drawn-overlay-real">80</span></>}
      {detailed && (
        <>
          <Detail name={words.short1} value={LOW1} />
          <Detail name={words.short01} value={LOW01} />
          <Detail value={frameTime()} />
          {dlss && <Detail name="DLSS" value={dlss} />}
          {settings.hardware && <><Detail name="CPU" value={`${degrees(CPU.celsius)}°`} /><Detail name="GPU" value={`${degrees(GPU.celsius)}°`} /></>}
        </>
      )}
    </div>
  )
}

const frameTime = () => `${decimal(6.3, 1)} ms`

// The last 10 s: an even game, and one stutter
const GRAPH = Array.from({ length: 100 }, (_, i) => `${((i / 99) * 226).toFixed(1)},${i === 71 ? 5 : (14.3 - Math.sin(i * 2.7) * 0.5).toFixed(1)}`).join(' ')

function Unfolded({ settings }: { settings: Settings }) {
  const words = overlayWords()
  const dlss = dlssText(settings, false)
  const hardware = ({ celsius, load }: typeof CPU) => `${words.degrees.replace('{n}', String(degrees(celsius)))} · ${percentText(load)}`
  const rows = [
    ...(dlss ? [['DLSS', dlss]] : []),
    ...(settings.hardware ? [['CPU', hardware(CPU)], ['GPU', hardware(GPU)]] : []),
  ]
  return (
    <>
      <Line settings={settings} />
      <div className="drawn-overlay-open">
        <div className="drawn-overlay-columns">
          {[[words.low1, LOW1], [words.low01, LOW01], [words.time, frameTime()]].map(([name, value]) => (
            <div key={name}><small>{name}</small>{value}</div>
          ))}
        </div>
        <svg width="226" height="22"><polyline points={GRAPH} /></svg>
        {rows.length > 0 && (
          <div className="drawn-overlay-rows">
            {rows.map(([name, value]) => (
              <div key={name}><span>{name}</span>{value}</div>
            ))}
          </div>
        )}
      </div>
    </>
  )
}

const box = (background: number) => ({ background: `rgb(22 22 22 / ${background}%)` })

// Readings: the line, or the box it unfolds to, whole: smaller when it's too big for the drawing
export function OverlayReadingsDrawing({ settings, row }: { settings: Settings; row: ReadingsRow }) {
  const boxRef = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const element = boxRef.current
    if (!element) return
    element.style.zoom = '1'
    const size = element.getBoundingClientRect()
    const room = element.parentElement!.getBoundingClientRect()
    if (size.width) element.style.zoom = String(Math.min(1, (room.width * 0.93) / size.width, (room.height * 0.91) / size.height))
  }) // after each change: its settings, the language
  return (
    <Drawing className="drawn-photo drawn-middle">
      <div ref={boxRef} className="drawn-overlay" style={box(settings.background)}>
        {row === 'open' ? <Unfolded settings={settings} /> : <Line settings={settings} detailed={settings.detailed} />}
      </div>
    </Drawing>
  )
}

// The short line in its corner. size: 1 = as big as at 100 %; edge: in px
function Placed({ settings, size, edge, real }: { settings: Settings; size: number; edge: number; real?: boolean }) {
  const [side, across] = settings.corner.split('-')
  return (
    <div
      className={`drawn-overlay drawn-overlay-placed${real ? ' real' : ''}${settings.edge === 0 ? ` against ${settings.corner}` : ''}`}
      style={{ ...box(settings.background), [side]: 0, [across]: 0, '--edge': `${edge}px`, '--size': size } as React.CSSProperties}
    >
      <Line settings={settings} />
    </div>
  )
}

// Look: the line at its real size in its corner, or, for the rows about screens and windows, whole
// screens in small. twoScreens: the PC has another screen than the game's.
export function OverlayLookDrawing({ settings, row, twoScreens }: { settings: Settings; row: LookRow; twoScreens: boolean }) {
  const onOther = twoScreens && settings.otherScreen
  if (row === 'corner') {
    return (
      <Drawing className={onOther ? 'drawn-desktop' : 'drawn-photo'}>
        <Placed settings={settings} size={settings.size / 100} edge={settings.edge} real />
      </Drawing>
    )
  }
  const covered = row === 'always' // by another window
  const two = twoScreens && (row === 'screen' || onOther)
  const line = (!covered || settings.always) && <Placed settings={settings} size={two ? 0.6 : 0.7} edge={settings.edge / 3} />
  const [side, across] = settings.corner.split('-')
  return (
    <Drawing className={`drawn-middle drawn-screens${two ? ' two' : ''}`}>
      <div className="drawn-screen drawn-photo">
        {covered ? <div className="drawn-window" style={{ [side]: 0, [across]: 0 }}>{t('Another window')}</div> : t('The game')}
        {!onOther && line}
      </div>
      {two && (
        <div className="drawn-screen drawn-desktop">
          {t('Your other screen')}
          {onOther && line}
        </div>
      )}
    </Drawing>
  )
}
