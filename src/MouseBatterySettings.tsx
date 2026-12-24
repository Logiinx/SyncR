import { useState } from 'react'
import { X } from 'lucide-react'
import Dialog from './Dialog'
import { ModuleSwitch, SettingRow } from './SettingsCard'
import { clockTime, lineTime } from './dates'
import { loadBackground } from './desktop'
import { STRIP_SIZES, type StripSize } from './hardware'
import { percentText, t } from './i18n'
import { withIcon } from './richText'
import { EVENINGS, LOW_LEVELS, STRIP_LOOKS, saveMouseBattery, type StripLook, useMouseBattery, useMouseBatteryStatus } from './mouseBattery'

// Settings → Mouse battery (a click on the taskbar strip opens it): on or off, what it shows now,
// the low level and the evening warning (mouseBattery.ts)
export default function MouseBatterySection() {
  const settings = useMouseBattery()
  // Turning it on while ✕ quits SyncR warns once: the battery only shows while SyncR runs
  const [quitWarning, setQuitWarning] = useState(false)
  function toggle(on: boolean) {
    const warn = on && !settings.warned && !loadBackground().closeToTray
    saveMouseBattery(warn ? { on, warned: true } : { on })
    if (warn) setQuitWarning(true)
  }
  const status = useMouseBatteryStatus(settings.on)
  const last = status?.last
  const battery = !last
    ? status ? t('No answer yet') : '…'
    : last.charging && status?.answering ? t('{percent}, charging', { percent: percentText(last.percent) }) : percentText(last.percent)

  return (
    <>
      <ModuleSwitch
        name={t('Mouse battery')}
        desc={t('Your mouse’s battery in the taskbar, by the clock.')}
        about={t('For a Teevolution Terra Pro mouse (8K receiver).')}
        on={settings.on}
        onChange={toggle}
      />
      <fieldset className="settings-part" disabled={!settings.on}>
        <SettingRow
          label={t('Battery')}
          desc={t('Checked every minute through the receiver.')}
          about={t('While the mouse sleeps, the last level stays.')}
        >
          <span className={`settings-status${status?.answering ? ' ok' : ''}`}>{settings.on ? battery : '—'}</span>
        </SettingRow>
        {last && settings.on && (
          <SettingRow label={t('Last reading')} desc={status?.answering ? undefined : t('Asleep or out of reach')}>
            <span className="settings-status">{lineTime(last.at)}</span>
          </SettingRow>
        )}
        <SettingRow
          label={t('Low battery')}
          desc={t('The number turns red and the pop-up warns you.')}
          about={t('At or below this level, once. It warns again only after the mouse has charged above it.')}
        >
          <select value={settings.low} onChange={(e) => saveMouseBattery({ low: Number(e.target.value) })}>
            {LOW_LEVELS.map((level) => (
              <option key={level} value={level}>
                {percentText(level)}
              </option>
            ))}
          </select>
        </SettingRow>
        <SettingRow
          label={t('Evening warning')}
          desc={t('To charge it tonight, only if it needs it.')}
          about={t('From this time, once, when the battery would get to the low level before the end of the next day.')}
        >
          <select value={settings.evening} onChange={(e) => saveMouseBattery({ evening: Number(e.target.value) })}>
            <option value={0}>{t('Off|alert')}</option>
            {EVENINGS.map((hour) => (
              <option key={hour} value={hour}>
                {clockTime(new Date().setHours(hour, 0, 0, 0))}
              </option>
            ))}
          </select>
        </SettingRow>
        <SettingRow label={t('Strip size')}>
          <select value={settings.size} onChange={(e) => saveMouseBattery({ size: e.target.value as StripSize })}>
            {STRIP_SIZES.map(([id, name]) => (
              <option key={id} value={id}>
                {name()}
              </option>
            ))}
          </select>
        </SettingRow>
        <SettingRow label={t('Strip look')} desc={t('The percent, a ring around the mouse, or both.')}>
          <select value={settings.look} onChange={(e) => saveMouseBattery({ look: e.target.value as StripLook })}>
            {STRIP_LOOKS.map(([id, name]) => (
              <option key={id} value={id}>
                {name()}
              </option>
            ))}
          </select>
        </SettingRow>
      </fieldset>
      {quitWarning && (
        <Dialog
          request={{
            title: t('The battery only shows while SyncR runs'),
            message: withIcon(t('Closing SyncR with {close} quits it, and the battery goes too. To keep it, turn on “Close to the tray” in Settings → App.'), 'close', <X size={13} aria-label={t('Close')} />),
            confirmLabel: 'OK',
            noCancel: true,
            onConfirm: () => {},
          }}
          onClose={() => {
            setQuitWarning(false)
          }}
        />
      )}
    </>
  )
}
