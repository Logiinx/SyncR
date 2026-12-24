import { useEffect, useState } from 'react'
import { Trash2 } from 'lucide-react'
import AddAppRow from './AddAppRow'
import { useAdminHelper } from './adminHelper'
import { AdminHelperRow } from './AdminHelperSettings'
import { ICON_SIZES } from './appIcons'
import AppRuleLine, { AppIcon, appColor } from './AppRuleLine'
import ContextMenu from './ContextMenu'
import { OverlayLookDrawing, OverlayReadingsDrawing, type LookRow, type ReadingsRow } from './PerformanceOverlayDrawings'
import ShortcutRow from './ShortcutRow'
import { ModuleSwitch, SettingRow } from './SettingsCard'
import { DrawnGroup } from './SettingsDrawings'
import { percentText, secondsText, t } from './i18n'
import {
  BACKGROUNDS, CORNERS, EDGES, SIZES, SPEEDS, addOverlayApp, addOverlayFile, deleteOverlayApp, readAppsToAdd, savePerformanceOverlay, switchOverlayApp,
  togglePerformanceOverlay, useOverlayApps, usePerformanceOverlay,
  type PerformanceOverlaySettings,
} from './performanceOverlay'
import { useMonitorCount } from './useMonitorCount'

// Settings → Performance overlay (PC): on or off, the admin helper it needs, what its
// line shows and how it looks, then the apps added by hand (performanceOverlay.ts; mockup
// .claude/mockups/performance-overlay-apps.html). Its drawings: PerformanceOverlayDrawings.tsx.
export default function PerformanceOverlaySection({ onShowHelper }: { onShowHelper: () => void }) {
  const settings = usePerformanceOverlay()
  const { state } = useAdminHelper()
  const monitors = useMonitorCount()
  // The helper can't be set up here, and its row is hidden then: said under the switch
  const impossible = state === 'unsupported' || state === 'noPawnio'

  return (
    <>
      <ModuleSwitch
        name={t('Performance overlay')}
        desc={impossible ? t('Needs the admin helper, which can’t run on this PC.') : t('Frames per second, over your full screen games.')}
        about={t('Two numbers when a game generates frames (DLSS and others): all of them, then the real ones. It can’t show over a game in exclusive full screen: choose borderless in the game’s settings.')}
        on={settings.on}
        onChange={togglePerformanceOverlay}
      />
      <fieldset className="settings-part" disabled={!settings.on}>
        <AdminHelperRow page="overlay" onShow={onShowHelper} />
        <h4 className="settings-card-sub">{t('Shortcuts')}</h4>
        <ShortcutRow id="unfoldOverlay" label={t('Unfold it')} desc={t('Or Ctrl + click on it.')} about={t('Shows more for a moment: how low it drops (the slowest 1% and 0.1% of the last minute), the time between two frames, and the last 10 seconds as a line, where a spike is a stutter. Again: folded. Ctrl + click works while the mouse pointer shows.')} />
        <ShortcutRow id="hideOverlay" label={t('Hide it')} desc={t('Until you press again, or the next game.')} />
        <h4 className="settings-card-sub">{t('Readings')}</h4>
        <DrawnGroup<ReadingsRow> first="line" draw={(row) => <OverlayReadingsDrawing settings={settings} row={row} />}>
          <SettingRow label={t('Real frames')} draws="line" desc={t('A second number, when a game generates frames.')}>
            <input type="checkbox" checked={settings.real} onChange={(e) => savePerformanceOverlay({ real: e.target.checked })} />
          </SettingRow>
          <SettingRow label={t('Detailed line')} draws="line" desc={t('A longer line, with the 1% and 0.1% low and the frame time.')}>
            <input type="checkbox" checked={settings.detailed} onChange={(e) => savePerformanceOverlay({ detailed: e.target.checked })} />
          </SettingRow>
          <SettingRow label={t('CPU and GPU')} draws="open" desc={t('When unfolded, and on the detailed line.')} about={t('Unfolded: their temperature and load. On the detailed line: the temperature only. The GPU needs an NVIDIA card.')}>
            <input type="checkbox" checked={settings.hardware} onChange={(e) => savePerformanceOverlay({ hardware: e.target.checked })} />
          </SettingRow>
          <SettingRow label={t('DLSS version')} draws="open" desc={t('When unfolded, and on the detailed line.')} about={t('“Off” when the game has DLSS but isn’t using it. Nothing shows for a game without DLSS. Needs an NVIDIA card.')}>
            <input type="checkbox" checked={settings.dlssVersion} onChange={(e) => savePerformanceOverlay({ dlssVersion: e.target.checked })} />
          </SettingRow>
          <SettingRow label={t('DLSS preset')} draws="open" desc={t('When unfolded, and on the detailed line.')} about={t('Its letter, when you chose one in the NVIDIA app. When the game chooses, NVIDIA doesn’t say which: “game’s preset”. “DLSS RR” is Ray Reconstruction, which has presets of its own.')}>
            <input type="checkbox" checked={settings.dlssPreset} onChange={(e) => savePerformanceOverlay({ dlssPreset: e.target.checked })} />
          </SettingRow>
          <SettingRow label={t('Refresh every')} desc={t('Slower is calmer to look at.')}>
            <select value={settings.everyMs} onChange={(e) => savePerformanceOverlay({ everyMs: Number(e.target.value) })}>
              {SPEEDS.map((ms) => (
                <option key={ms} value={ms}>{secondsText(ms)}</option>
              ))}
            </select>
          </SettingRow>
        </DrawnGroup>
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
            about={t('With anything over a full screen game, Windows may need a little longer to show each frame: about 10 ms on some screens. On your other screen, it adds no delay, and it sits in that screen’s corner, also for an app in a window.')}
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
          <SettingRow label={t('Hide from recordings')} desc={t('Videos and screenshots don’t show it.')}>
            <input type="checkbox" checked={settings.hideFromCapture} onChange={(e) => savePerformanceOverlay({ hideFromCapture: e.target.checked })} />
          </SettingRow>
        </DrawnGroup>
        <h4 className="settings-card-sub">{t('Apps')}</h4>
        <OverlayApps />
      </fieldset>
    </>
  )
}

// The exceptions, both ways: a line per app, its switch, and Add. Right-click: Delete (no question:
// quickly added again).
function OverlayApps() {
  const apps = useOverlayApps()
  const [menu, setMenu] = useState<{ id: string; x: number; y: number } | null>(null)
  // The apps open now give the list the icon sizes it misses (SyncR's scale or a screen changed)
  useEffect(() => void readAppsToAdd().catch(console.error), [])
  return (
    <>
      {apps.map((app, index) => (
        <AppRuleLine
          key={app.id}
          icon={<AppIcon app={app} size={ICON_SIZES.list} letter />}
          name={app.name}
          detail={app.on ? t('Shows, even in a window') : t('Never shows')}
          on={app.on}
          onChange={(on) => switchOverlayApp(app.id, on)}
          onMenu={(e) => {
            e.preventDefault()
            setMenu({ id: app.id, x: e.clientX, y: e.clientY })
          }}
          color={appColor(index)}
        />
      ))}
      <AddAppRow
        desc={t('To always show it there, or never.')}
        about={t('Full screen games are found on their own: this list is for the others, and for games where you don’t want it (switch off). In a window, it sits in the window’s corner. For a file, choose the game’s own program, not its launcher. The list is synced, as a backup.')}
        read={readAppsToAdd}
        onPick={addOverlayApp}
        onFile={() => void addOverlayFile().catch(console.error)}
      />
      {menu && (
        <ContextMenu
          x={menu.x}
          y={menu.y}
          onClose={() => setMenu(null)}
          items={[{ label: t('Delete'), icon: Trash2, danger: true, onClick: () => deleteOverlayApp(menu.id) }]}
        />
      )}
    </>
  )
}
