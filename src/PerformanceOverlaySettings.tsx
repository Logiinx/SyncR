import { useAdminHelper } from './adminHelper'
import { AdminHelperRow } from './AdminHelperSettings'
import { ModuleSwitch, SettingRow } from './SettingsCard'
import { decimal, percentText, t } from './i18n'
import {
  BACKGROUNDS, CORNERS, SIZES, SPEEDS, savePerformanceOverlay, togglePerformanceOverlay, usePerformanceOverlay,
  type PerformanceOverlaySettings,
} from './performanceOverlay'

// Settings → Performance overlay (PC): on or off, the admin helper it needs, what its
// line shows and how it looks (performanceOverlay.ts)
export default function PerformanceOverlaySection({ onShowHelper }: { onShowHelper: () => void }) {
  const settings = usePerformanceOverlay()
  const { state } = useAdminHelper()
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
        <h4 className="settings-card-sub">{t('Readings')}</h4>
        <SettingRow label={t('Real frames')} desc={t('A second number, when a game generates frames.')}>
          <input type="checkbox" checked={settings.real} onChange={(e) => savePerformanceOverlay({ real: e.target.checked })} />
        </SettingRow>
        <SettingRow label={t('Refresh every')} desc={t('Slower is calmer to look at.')}>
          <select value={settings.everyMs} onChange={(e) => savePerformanceOverlay({ everyMs: Number(e.target.value) })}>
            {SPEEDS.map((ms) => (
              <option key={ms} value={ms}>{t('{n} s', { n: decimal(ms / 1000, ms < 1000 ? 2 : 0) })}</option>
            ))}
          </select>
        </SettingRow>
        <h4 className="settings-card-sub">{t('Look')}</h4>
        <SettingRow label={t('Size')}>
          <select value={settings.size} onChange={(e) => savePerformanceOverlay({ size: Number(e.target.value) })}>
            {SIZES.map((size) => (
              <option key={size} value={size}>{percentText(size)}</option>
            ))}
          </select>
        </SettingRow>
        <SettingRow label={t('Show “FPS”')} desc={t('After the number.')}>
          <input type="checkbox" checked={settings.word} onChange={(e) => savePerformanceOverlay({ word: e.target.checked })} />
        </SettingRow>
        <SettingRow label={t('Opacity')} desc={t('Of the box behind the numbers.')}>
          <select value={settings.background} onChange={(e) => savePerformanceOverlay({ background: Number(e.target.value) })}>
            {BACKGROUNDS.map((background) => (
              <option key={background} value={background}>{percentText(background)}</option>
            ))}
          </select>
        </SettingRow>
        <SettingRow label={t('Corner')} desc={t('Of the screen the game is on.')}>
          <select value={settings.corner} onChange={(e) => savePerformanceOverlay({ corner: e.target.value as PerformanceOverlaySettings['corner'] })}>
            {CORNERS.map(([corner, label]) => (
              <option key={corner} value={corner}>{label()}</option>
            ))}
          </select>
        </SettingRow>
        <SettingRow label={t('Hide from recordings')} desc={t('Videos and screenshots don’t show it.')}>
          <input type="checkbox" checked={settings.hideFromCapture} onChange={(e) => savePerformanceOverlay({ hideFromCapture: e.target.checked })} />
        </SettingRow>
      </fieldset>
    </>
  )
}
