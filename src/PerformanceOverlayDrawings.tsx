import { useLayoutEffect, useRef } from 'react'
import { storedHardware, toFahrenheit } from './hardware'
import { decimal, percentText, t } from './i18n'
import type { OverlayPlace, PerformanceOverlaySettings, Reading } from './overlaySettings'
import { overlayWords } from './performanceOverlay'
import { Drawing } from './SettingsDrawings'

// Settings → Performance overlay's small drawings (user, 2026-12-24, mockup
// performance-overlay-drawings.html, A): the line or the unfolded box in Readings, with what's
// ticked (performance-overlay-choose-readings.html, A), its place and
// look in Look. Sizes and colors from performance_overlay.rs: change one here when it changes there.
// Made-up numbers, still.

export type LookRow = 'corner' | 'screen' | 'always'

type Settings = PerformanceOverlaySettings

const LOW1 = 128
const LOW01 = 91
const CPU = { celsius: 62, load: 41 }
const GPU = { celsius: 58, load: 97 }
const MEMORY = { used: 11.2, total: 15.9 } // GB
const VERSION = '310.9'
const LETTER = 'L' // a DLSS preset

const degrees = (celsius: number) => Math.round(storedHardware().fahrenheit ? toFahrenheit(celsius) : celsius)

// The readings of a list that are ticked, with their value
const pick = (ticked: Reading[], values: [Reading, string | number][]) => values.filter(([reading]) => ticked.includes(reading)).map(([, value]) => value)

function dlssValues(ticked: Reading[], short: boolean) {
  const preset = short && ticked.includes('dlssVersion') ? LETTER : overlayWords().preset.replace('{letter}', LETTER)
  return pick(ticked, [['dlssVersion', VERSION], ['dlssPreset', preset]])
}

function hardwareValues(ticked: Reading[], short: boolean) {
  const words = overlayWords()
  const temperature = (celsius: number) => (short ? `${degrees(celsius)}°` : words.degrees.replace('{n}', String(degrees(celsius))))
  const used = decimal(MEMORY.used, 1)
  const memory = short ? words.memory.replace('{n}', used) : words.memoryOf.replace('{used}', used).replace('{total}', decimal(MEMORY.total, 1))
  return {
    cpu: pick(ticked, [['cpuTemp', temperature(CPU.celsius)], ['cpuLoad', percentText(CPU.load)]]),
    gpu: pick(ticked, [['gpuTemp', temperature(GPU.celsius)], ['gpuLoad', percentText(GPU.load)], ['gpuMemUsed', memory]]),
  }
}

function Detail({ name, values }: { name?: string; values: (string | number)[] }) {
  if (values.length === 0) return null
  return (
    <>
      <i />
      {name && <small>{name}</small>}
      <span className="drawn-overlay-value">{values.join(' ')}</span>
    </>
  )
}

// short: only the frames per second and the real ones
function Line({ settings, ticked, short = true }: { settings: Settings; ticked: Reading[]; short?: boolean }) {
  const words = overlayWords()
  const { cpu, gpu } = hardwareValues(ticked, true)
  return (
    <div className="drawn-overlay-line">
      <b>160</b>
      {settings.word && <small>FPS</small> /* i18n-ok: the same in every language */}
      {ticked.includes('real') && <><i /><span className="drawn-overlay-real">80</span></>}
      {!short && (
        <>
          <Detail name={words.limit} values={pick(ticked, [['limitedBy', 'GPU']])} />
          <Detail name={words.short1} values={pick(ticked, [['low1', LOW1]])} />
          <Detail name={words.short01} values={pick(ticked, [['low01', LOW01]])} />
          <Detail values={pick(ticked, [['time', frameTime()]])} />
          <Detail name="DLSS" values={dlssValues(ticked, true)} />
          <Detail name="CPU" values={cpu} />
          <Detail name="GPU" values={gpu} />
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
  const ticked = settings.unfolded
  const { cpu, gpu } = hardwareValues(ticked, false)
  const columns = ([['low1', words.low1, LOW1], ['low01', words.low01, LOW01], ['time', words.time, frameTime()]] as const).filter(([reading]) => ticked.includes(reading))
  const limit = (values: string[]) => pick(ticked, values.map((value) => ['limitedBy', value]))
  const rows = ([[words.limitedBy, limit(['GPU'])], [words.lastMinute, limit([`GPU ${percentText(91)}`, `CPU ${percentText(9)}`])], ['DLSS', dlssValues(ticked, false)], ['CPU', cpu], ['GPU', gpu]] as const).filter(([, values]) => values.length > 0)
  const graph = ticked.includes('graph')
  return (
    <>
      <Line settings={settings} ticked={ticked} />
      {(columns.length > 0 || graph || rows.length > 0) && (
        <div className="drawn-overlay-open">
          {columns.length > 0 && (
            <div className="drawn-overlay-columns">
              {columns.map(([reading, name, value]) => (
                <div key={reading}><small>{name}</small>{value}</div>
              ))}
            </div>
          )}
          {graph && <svg width="226" height="22"><polyline points={GRAPH} /></svg>}
          {rows.length > 0 && (
            <div className="drawn-overlay-rows">
              {rows.map(([name, values]) => (
                <div key={name}><span>{name}</span>{values.join(' · ')}</div>
              ))}
            </div>
          )}
        </div>
      )}
    </>
  )
}

const box = (background: number) => ({ background: `rgb(22 22 22 / ${background}%)` })

// Readings: the line, or the box it unfolds to, whole: smaller when it's too big for the drawing
export function OverlayReadingsDrawing({ settings, row }: { settings: Settings; row: OverlayPlace }) {
  const boxRef = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const element = boxRef.current
    if (!element) return
    element.style.zoom = '1'
    const size = element.getBoundingClientRect()
    const room = element.parentElement!.getBoundingClientRect()
    if (size.width) element.style.zoom = String(Math.min(1, (room.width * 0.93) / size.width, (room.height * 0.91) / size.height))
  }) // after each change: its settings, the language
  const [side, across] = settings.corner.split('-')
  return (
    <Drawing className="drawn-photo drawn-middle">
      <div ref={boxRef} className={`drawn-overlay at-${side} at-${across}`} style={box(settings.background)}>
        {row === 'unfolded' ? <Unfolded settings={settings} /> : <Line settings={settings} ticked={settings.line} short={false} />}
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
      <Line settings={settings} ticked={settings.line} />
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
