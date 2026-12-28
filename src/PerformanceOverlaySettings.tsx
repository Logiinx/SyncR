import { Fragment, useEffect } from 'react'
import AddAppRow from './AddAppRow'
import { useAdminHelper } from './adminHelper'
import { HelperMark } from './AdminHelperButton'
import { ICON_SIZES } from './appIcons'
import AppRuleLine, { AppIcon, appColor, useDeleteMenu } from './AppRuleLine'
import { OverlayLookDrawing, OverlayReadingsDrawing, type LookRow } from './PerformanceOverlayDrawings'
import { gameLook, useCoachGames } from './coach'
import CoachSettings from './CoachSettings'
import RecordingSettings from './RecordingSettings'
import ShortcutRow from './ShortcutRow'
import { Column, ModuleSwitch, SettingRow, SettingsPart } from './SettingsCard'
import { DrawnGroup } from './SettingsDrawings'
import { percentText, secondsText, t } from './i18n'
import {
  BACKGROUNDS, CORNERS, EDGES, SIZES, SPEEDS, addOverlayApp, addOverlayFile, deleteOverlayApp, readAppsToAdd, savePerformanceOverlay, switchOverlayApp,
  tickReading, togglePerformanceOverlay, useOverlayApps, usePerformanceOverlay,
  type OverlayPlace, type PerformanceOverlaySettings, type Reading,
} from './performanceOverlay'
import { useMonitorCount } from './useMonitorCount'

// Settings → Performance overlay (PC): on or off, what its
// line shows and how it looks, then the apps added by hand (performanceOverlay.ts; mockup
// .claude/mockups/performance-overlay-apps.html). Its drawings: PerformanceOverlayDrawings.tsx.
export default function PerformanceOverlaySection() {
  const settings = usePerformanceOverlay()
  const { state } = useAdminHelper()
  const monitors = useMonitorCount()
  // The helper can't be set up here, and its button is hidden then: said under the switch
  const impossible = state === 'unsupported' || state === 'noPawnio'

  return (
    <>
      <ModuleSwitch
        name={t('Performance overlay')}
        mark={<HelperMark on={settings.on} />}
        desc={impossible ? t('Needs the admin helper, which can’t run on this PC.') : t('Frames per second, over your full screen games.')}
        about={t('Two numbers when a game generates frames (DLSS and others): all of them, then the real ones. It can’t show over a game in exclusive full screen: choose borderless in the game’s settings.')}
        on={settings.on}
        onChange={togglePerformanceOverlay}
      />
      <SettingsPart disabled={!settings.on}>
        <Column />
        <CoachSettings />
        <RecordingSettings />
        <h4 className="settings-card-sub">{t('Shortcuts')}</h4>
        <ShortcutRow id="unfoldOverlay" label={t('Unfold it')} desc={t('Or Ctrl + click on it.')} about={t('Shows more for a moment: what is ticked under “Unfolded” below. Again: folded. Ctrl + click works while the mouse pointer shows.')} />
        <ShortcutRow id="hideOverlay" label={t('Hide it')} desc={t('Until you press again, or the next game.')} />
        <h4 className="settings-card-sub">{t('Readings')}</h4>
        <DrawnGroup<OverlayPlace> first="line" draw={(row) => <OverlayReadingsDrawing settings={settings} row={row} />}>
          <ReadingTicks settings={settings} />
          <SettingRow label={t('Refresh every')} desc={t('Slower is calmer to look at.')}>
            <select value={settings.everyMs} onChange={(e) => savePerformanceOverlay({ everyMs: Number(e.target.value) })}>
              {SPEEDS.map((ms) => (
                <option key={ms} value={ms}>{secondsText(ms)}</option>
              ))}
            </select>
          </SettingRow>
        </DrawnGroup>
        <Column />
        <h4 className="settings-card-sub">{t('Look')}</h4>
        <DrawnGroup<LookRow> first="corner" draw={(row) => <OverlayLookDrawing settings={settings} row={row} twoScreens={monitors > 1} />}>
          <SettingRow label={t('Size')} draws="corner">
            <select value={settings.size} onChange={(e) => savePerformanceOverlay({ size: Number(e.target.value) })}>
              {SIZES.map((size) => (
                <option key={size} value={size}>{percentText(size)}</option>
              ))}
            </select>
          </SettingRow>
          <SettingRow label={t('Show “FPS”')} draws="corner" desc={t('After the number.')}>
            <input type="checkbox" checked={settings.word} onChange={(e) => savePerformanceOverlay({ word: e.target.checked })} />
          </SettingRow>
          <SettingRow label={t('Opacity')} draws="corner" desc={t('Of the box behind the numbers.')}>
            <select value={settings.background} onChange={(e) => savePerformanceOverlay({ background: Number(e.target.value) })}>
              {BACKGROUNDS.map((background) => (
                <option key={background} value={background}>{percentText(background)}</option>
              ))}
            </select>
          </SettingRow>
          <SettingRow
            off={monitors < 2}
            label={t('Screen')}
            draws={monitors < 2 ? undefined : 'screen'}
            value={monitors < 2 ? t('Needs 2 screens') : undefined}
            desc={t('Over the game, it can add a small delay.')}
            about={t('With anything over a full screen game, Windows may need a little longer to show each frame: about 10 ms on some screens, or while a video plays with NVIDIA’s RTX Video Super Resolution. On your other screen, it adds no delay, and it sits in that screen’s corner, also for an app in a window.')}
          >
            <select value={settings.otherScreen ? 'other' : 'game'} disabled={monitors < 2} onChange={(e) => savePerformanceOverlay({ otherScreen: e.target.value === 'other' })}>
              <option value="game">{t('The game’s')}</option>
              <option value="other">{t('Your other screen')}</option>
            </select>
          </SettingRow>
          <SettingRow label={t('Corner')} draws="corner" desc={settings.otherScreen && monitors > 1 ? t('Of your other screen.') : t('Of the screen the game is on.')}>
            <select value={settings.corner} onChange={(e) => savePerformanceOverlay({ corner: e.target.value as PerformanceOverlaySettings['corner'] })}>
              {CORNERS.map(([corner, label]) => (
                <option key={corner} value={corner}>{label()}</option>
              ))}
            </select>
          </SettingRow>
          <SettingRow label={t('Distance from the edge')} draws="corner" desc={t('0: right in the corner.')}>
            <select value={settings.edge} onChange={(e) => savePerformanceOverlay({ edge: Number(e.target.value) })}>
              {EDGES.map((edge) => (
                <option key={edge} value={edge}>{t('{n} px', { n: edge })}</option>
              ))}
            </select>
          </SettingRow>
          <SettingRow label={t('Always visible')} draws="always" desc={t('Also when another window covers the game.')} about={t('From the game’s first frames until it closes, over any window. A minimized game often draws nothing: “–”.')}>
            <input type="checkbox" checked={settings.always} onChange={(e) => savePerformanceOverlay({ always: e.target.checked })} />
          </SettingRow>
          <SettingRow label={t('Hide from screen captures')} desc={t('Videos and screenshots don’t show it.')}>
            <input type="checkbox" checked={settings.hideFromCapture} onChange={(e) => savePerformanceOverlay({ hideFromCapture: e.target.checked })} />
          </SettingRow>
        </DrawnGroup>
        <h4 className="settings-card-sub">{t('Apps')}</h4>
        <OverlayApps />
      </SettingsPart>
    </>
  )
}

// Each reading's two checkboxes: on the line, in the unfolded box (user, 2026-12-24, mockup
// performance-overlay-choose-readings.html, A). A function: the texts follow the language.
const readingGroups = (): { name?: string; rows: { reading: Reading | 'fps'; label: string; about?: string }[] }[] => [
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

function ReadingTicks({ settings }: { settings: PerformanceOverlaySettings }) {
  const places: [OverlayPlace, string][] = [['line', t('Line')], ['unfolded', t('Unfolded')]]
  return (
    <div>
      <div className="ticks-head" aria-hidden="true">
        {places.map(([place, name]) => <span key={place}>{name}</span>)}
      </div>
      {readingGroups().map(({ name, rows }, index) => (
        <Fragment key={index}>
          {name && <div className="ticks-group">{name}</div>}
          {rows.map(({ reading, label, about }) => (
            <SettingRow key={reading} className="ticks-row" label={label} about={about}>
              {places.map(([place, placeName]) =>
                reading === 'graph' && place === 'line' ? <span key={place} /> : (
                  <label key={place} data-draws={place} className={reading === 'fps' ? 'ticks-locked' : undefined} onClick={reading === 'fps' ? (e) => e.preventDefault() : undefined}>
                    <input
                      type="checkbox"
                      aria-label={`${label}, ${placeName}`}
                      checked={reading === 'fps' || settings[place].includes(reading)}
                      aria-disabled={reading === 'fps' || undefined} // not `disabled`: the browser would draw it gray
                      tabIndex={reading === 'fps' ? -1 : undefined}
                      onChange={(e) => reading !== 'fps' && tickReading(place, reading, e.target.checked)}
                    />
                    <span>{placeName}</span>
                  </label>
                ),
              )}
            </SettingRow>
          ))}
        </Fragment>
      ))}
    </div>
  )
}

// The exceptions, both ways: a line per app, its switch, and Add
function OverlayApps() {
  const apps = useOverlayApps()
  const games = useCoachGames()
  const { onMenu, deleteMenu } = useDeleteMenu(deleteOverlayApp)
  // The apps running now give the list the icon sizes it misses (SyncR's scale or a screen changed)
  useEffect(() => void readAppsToAdd().catch(console.error), [])
  return (
    <>
      {apps.map((app, index) => {
        const look = gameLook(app.exe, games, app) // named as in "Your games"
        return (
          <AppRuleLine
            key={app.id}
            icon={<AppIcon app={look} size={ICON_SIZES.list} letter />}
            name={look.name}
            detail={app.on ? t('Shows, even in a window') : t('Never shows')}
            on={app.on}
            onChange={(on) => switchOverlayApp(app.id, on)}
            onMenu={onMenu(app.id)}
            color={appColor(index)}
          />
        )
      })}
      <AddAppRow
        desc={t('To always show it there, or never.')}
        about={t('Full screen games are found on their own: this list is for the others, and for games where you don’t want it (switch off). In a window, it sits in the window’s corner. For a file, choose the game’s own program, not its launcher. The list is synced, as a backup.')}
        read={readAppsToAdd}
        onPick={addOverlayApp}
        onFile={() => void addOverlayFile().catch(console.error)}
      />
      {deleteMenu}
    </>
  )
}
