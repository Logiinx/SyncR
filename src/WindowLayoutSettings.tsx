import { ModuleSwitch, SettingRow } from './SettingsCard'
import { t } from './i18n'
import { setWindowLayoutOn, useWindowLayout } from './windowLayout'

// Settings → Window Layout (PC; mockup .claude/mockups/window-layout.html, option C): on or off,
// the three shortcuts, then the saved windows (windowLayout.ts)

// Set in window_layout.rs; the same names in every language
const SAVE_KEY = 'Ctrl+Alt+S' // i18n-ok
const RESTORE_KEY = 'Ctrl+Alt+R' // i18n-ok
const RESTORE_ALL_KEY = 'Ctrl+Alt+Shift+R' // i18n-ok

export default function WindowLayoutSection() {
  const settings = useWindowLayout()
  return (
    <>
      <ModuleSwitch
        name={t('Window Layout')}
        desc={t('Puts your windows back where you want them.')}
        about={t('Save a window’s place with Ctrl+Alt+S: it goes back there by itself each time the app opens. Off: windows are left alone.')}
        on={settings.on}
        onChange={setWindowLayoutOn}
      />
      <fieldset className="settings-part" disabled={!settings.on}>
        <h4 className="settings-card-sub">{t('Shortcuts')}</h4>
        <SettingRow label={t('Save the window in front')} desc={t('Works in any app.')}>
          <kbd className="settings-key">{SAVE_KEY}</kbd>
        </SettingRow>
        <SettingRow label={t('Put it back')}>
          <kbd className="settings-key">{RESTORE_KEY}</kbd>
        </SettingRow>
        <SettingRow label={t('Put back every saved window')} desc={t('One window of each saved app.')}>
          <kbd className="settings-key">{RESTORE_ALL_KEY}</kbd>
        </SettingRow>
      </fieldset>
    </>
  )
}
