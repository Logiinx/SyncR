import { ModuleSwitch, SettingRow } from './SettingsCard'
import { t, textKey, type TextKey } from './i18n'
import type { PopupCorner } from './desktop'
import { STRIP_SIZES, type StripSize } from './hardware'
import { saveKeyboardLanguage, useKeyboardLanguage } from './keyboardLanguage'
import { ScreenNames, layout, pictureStyle, screenStyle, screenTitle, useMonitors, workStyle, type Drawn } from './ScreensDrawing'

// Settings → Keyboard language (PC): on or off, which screen (the chosen one or the one you're typing
// in), then on the picture of the screens (like Alerts → Pop-up) a corner of any screen, or just the
// corner when it follows your typing; and its size (keyboardLanguage.ts)

// The 4 corners, where each sits on a screen (% of the work area, like the pop-ups' spots)
const CORNERS: { id: PopupCorner; name: TextKey; x: number; y: number }[] = [
  { id: 'top-left', name: textKey('Top left'), x: 13, y: 13 },
  { id: 'top-right', name: textKey('Top right'), x: 87, y: 13 },
  { id: 'bottom-left', name: textKey('Bottom left'), x: 13, y: 87 },
  { id: 'bottom-right', name: textKey('Bottom right'), x: 87, y: 87 },
]

export default function KeyboardLanguageSection() {
  const settings = useKeyboardLanguage()
  const { monitors, main, names } = useMonitors()
  const { screens, ratio } = layout(monitors, main, names)

  // Where it shows now: the chosen screen, or the main one (also when the chosen one is unplugged)
  const isMain = (screen: Drawn) => !screen.monitor || screen.monitor.name === main?.name
  const chosen = settings.screen === null ? undefined : screens.find((s) => s.monitor && s.path === settings.screen)
  const unplugged = settings.screen !== null && monitors.length > 0 && !chosen
  const shownOn = (screen: Drawn) => settings.follow || (chosen ? screen === chosen : isMain(screen))

  // The main screen is saved as none (it may change). Following your typing, a click picks only the
  // corner: the chosen screen stays for when "Chosen screen" is picked again.
  const pick = (screen: Drawn, corner: PopupCorner) =>
    saveKeyboardLanguage(settings.follow ? { corner } : { screen: isMain(screen) ? null : screen.path, corner })

  return (
    <>
      <ModuleSwitch
        name={t('Keyboard language')}
        about={t('Each time the keyboard language changes, a small FR or EN badge shows for a moment in a corner of a screen. A click on it switches to the next language. Off: nothing shows. This device only.')}
        on={settings.on}
        onChange={(on) => saveKeyboardLanguage({ on })}
      />
      <fieldset className="settings-part" disabled={!settings.on}>
        <SettingRow
          label={t('Screen')}
          about={t('Chosen screen: the corner of the screen you click on the picture below. The one you’re typing in: that corner of the screen where the window you type in is.')}
        >
          <select value={settings.follow ? 'typing' : 'chosen'} onChange={(e) => saveKeyboardLanguage({ follow: e.target.value === 'typing' })}>
            <option value="chosen">{t('Chosen screen')}</option>
            <option value="typing">{t('The one you’re typing in')}</option>
          </select>
        </SettingRow>
        <SettingRow
          className="settings-row-tall settings-row-picture"
          label={settings.follow ? t('Corner') : t('Position')}
          about={settings.follow ? t('Click a corner to show the badge there, on the screen you’re typing in.') : t('Click a corner of any screen to show the badge there.')}
        >
          <div className="screens-picture" style={pictureStyle(ratio)}>
            {screens.map((screen) => (
              <div key={screen.key} className="screen-picture" title={screenTitle(screen)} style={screenStyle(screen)}>
                <div className="screen-picture-work" style={workStyle(screen)}>
                  <ScreenNames screen={screen} />
                  {CORNERS.map(({ id, name, x, y }) => {
                    const isChosen = id === settings.corner && shownOn(screen)
                    const label = t(name)
                    const tip = isChosen && unplugged && !settings.follow ? `${label}\n${t('The chosen screen isn’t connected: using the main screen for now')}` : label
                    return (
                      <button
                        key={id}
                        type="button"
                        className={`screen-spot${isChosen ? ' chosen' : ''}`}
                        style={{ left: `${x}%`, top: `${y}%` }}
                        title={tip}
                        aria-label={`${screen.name}, ${label}`}
                        aria-pressed={isChosen}
                        disabled={!screen.monitor}
                        onClick={() => pick(screen, id)}
                      />
                    )
                  })}
                </div>
              </div>
            ))}
          </div>
        </SettingRow>
        <SettingRow label={t('Size')}>
          <select value={settings.size} onChange={(e) => saveKeyboardLanguage({ size: e.target.value as StripSize })}>
            {STRIP_SIZES.map(([id, name]) => (
              <option key={id} value={id}>
                {name()}
              </option>
            ))}
          </select>
        </SettingRow>
      </fieldset>
    </>
  )
}
