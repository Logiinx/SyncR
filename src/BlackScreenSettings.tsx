import { ModuleSwitch, RulerSlider, SettingRow } from './SettingsCard'
import { decimal, percentText, t } from './i18n'
import {
  DARKEN_AFTER_DEFAULT,
  DARKEN_AFTER_MAX,
  DARKEN_AFTER_MIN,
  DARKNESS_MAX,
  DARKNESS_MIN,
  MOVING_DARKNESS_MIN,
  MOVING_DEFAULT,
  SHORTCUT,
  saveBlackScreen,
  useBlackScreen,
} from './blackScreen'
import { ScreenNames, layout, pictureStyle, screenStyle, screenTitle, useMonitors, workStyle } from './ScreensDrawing'

// Settings → Black screen (PC): on or off, the screens to cover (clicked on the picture of the
// screens, like Alerts → Pop-up), how dark, and click-through (blackScreen.ts)
export default function BlackScreenSection() {
  const settings = useBlackScreen()
  const { monitors, main, names } = useMonitors()
  const { screens, ratio } = layout(monitors, main, names)

  // The first time it's turned on, every screen but the main one is picked
  function toggle(on: boolean) {
    const first = on && !settings.picked && monitors.length > 0
    const others = screens.filter((s) => s.monitor && s.monitor.name !== main?.name).map((s) => s.path)
    saveBlackScreen(first ? { on, picked: true, screens: others } : { on })
  }

  function pick(path: string, covered: boolean) {
    const others = settings.screens.filter((s) => s !== path)
    saveBlackScreen({ picked: true, screens: covered ? [...others, path] : others })
  }

  return (
    <>
      <ModuleSwitch
        name={t('Black screen')}
        about={t('Covers the screens you pick with black, so a video or game full screen on another one has no light around it. The screens stay on, so your windows keep their place.')}
        on={settings.on}
        onChange={toggle}
      />
      <fieldset className="settings-part" disabled={!settings.on}>
        <SettingRow label={t('Shortcut')} about={t('Turns the black on or off from anywhere in Windows, even while a video or game is full screen. Works while SyncR runs.')}>
          <span className="settings-status">{SHORTCUT}</span>
        </SettingRow>
        <SettingRow className="settings-row-tall settings-row-picture" label={t('Screens to cover')} about={t('Click a screen to cover it with black, click it again to leave it as it is.')}>
          <div className="screens-picture" style={pictureStyle(ratio)}>
            {screens.map((screen) => {
              const covered = settings.screens.includes(screen.path)
              return (
                <button
                  key={screen.key}
                  type="button"
                  className={`screen-picture screen-pick${covered ? ' covered' : ''}`}
                  title={screenTitle(screen)}
                  aria-label={screen.name}
                  aria-pressed={covered}
                  disabled={!screen.monitor}
                  style={screenStyle(screen)}
                  onClick={() => pick(screen.path, !covered)}
                >
                  <span className="screen-picture-work" style={workStyle(screen)}>
                    <ScreenNames screen={screen} />
                  </span>
                </button>
              )
            })}
          </div>
        </SettingRow>
        <SettingRow label={t('Darkness')} value={percentText(settings.darkness)} about={t('At 100%, pure black. Lower, you can still make out what’s under it.')}>
          <RulerSlider
            min={DARKNESS_MIN}
            max={DARKNESS_MAX}
            step={10}
            mark={DARKNESS_MAX}
            value={settings.darkness}
            aria-label={t('Darkness')}
            onChange={(e) => saveBlackScreen({ darkness: Number(e.target.value) })}
          />
        </SettingRow>
        <SettingRow
          label={t('Click through')}
          about={t('Clicks go through the black to the windows under it, so you can use that screen without turning the black off. While the mouse moves over the black, it gets lighter, to see what you click. The first click after the pointer hides only brings it back.')}
        >
          <input type="checkbox" checked={settings.clickThrough} onChange={(e) => saveBlackScreen({ clickThrough: e.target.checked })} />
        </SettingRow>
        <fieldset className="settings-part" disabled={!settings.clickThrough}>
          <SettingRow
            sub
            label={t('Darkness while the mouse moves')}
            value={percentText(Math.min(settings.movingDarkness, settings.darkness))}
            about={t('With click-through: while the mouse moves over the black, it gets this light, then dark again a moment after the mouse stops. Never darker than the darkness above.')}
          >
            <RulerSlider
              min={MOVING_DARKNESS_MIN}
              max={DARKNESS_MAX}
              step={10}
              mark={MOVING_DEFAULT}
              value={settings.movingDarkness}
              aria-label={t('Darkness while the mouse moves')}
              onChange={(e) => saveBlackScreen({ movingDarkness: Number(e.target.value) })}
            />
          </SettingRow>
          <SettingRow
            sub
            label={t('Back to dark after')}
            value={settings.darkenAfter === 0 ? t('Instant') : t('{n} s', { n: decimal(settings.darkenAfter / 1000, settings.darkenAfter % 1000 ? 1 : 0) })}
            about={t('How long the mouse stays still before the black gets dark again.')}
          >
            <RulerSlider
              min={DARKEN_AFTER_MIN}
              max={DARKEN_AFTER_MAX}
              step={500}
              mark={DARKEN_AFTER_DEFAULT}
              value={settings.darkenAfter}
              aria-label={t('Back to dark after')}
              onChange={(e) => saveBlackScreen({ darkenAfter: Number(e.target.value) })}
            />
          </SettingRow>
        </fieldset>
      </fieldset>
    </>
  )
}
