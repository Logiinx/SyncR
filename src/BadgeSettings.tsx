import { SettingRow } from './SettingsCard'
import type { PopupCorner } from './desktop'
import { STRIP_SIZES, type StripSize } from './hardware'
import { decimal, t, textKey, type TextKey } from './i18n'
import { BADGE_HOLDS, saveBadge, useBadge } from './badge'
import { ScreenNames, layout, pictureStyle, screenStyle, screenTitle, useMonitors, workStyle, type Drawn } from './ScreensDrawing'

// Settings → Alerts → Badges (PC): where the badges of Keyboard language and Window Layout show:
// which screen (the chosen one or the one with the window in front), then on the picture of the
// screens (like the pop-up's) a corner of any screen, or just the corner when it follows the window
// in front; and their size (badge.ts)

// The 4 corners, where each sits on a screen (% of the work area, like the pop-ups' spots)
const CORNERS: { id: PopupCorner; name: TextKey; x: number; y: number }[] = [
  { id: 'top-left', name: textKey('Top left'), x: 13, y: 13 },
  { id: 'top-right', name: textKey('Top right'), x: 87, y: 13 },
  { id: 'bottom-left', name: textKey('Bottom left'), x: 13, y: 87 },
  { id: 'bottom-right', name: textKey('Bottom right'), x: 87, y: 87 },
]

export default function BadgeSection() {
  const settings = useBadge()
  const { monitors, main, names } = useMonitors()
  const { screens, ratio } = layout(monitors, main, names)

  // Where they show now: the chosen screen, or the main one (also when the chosen one is unplugged)
  const isMain = (screen: Drawn) => !screen.monitor || screen.monitor.name === main?.name
  const chosen = settings.screen === null ? undefined : screens.find((s) => s.monitor && s.path === settings.screen)
  const unplugged = settings.screen !== null && monitors.length > 0 && !chosen
  const shownOn = (screen: Drawn) => settings.follow || (chosen ? screen === chosen : isMain(screen))

  // The main screen is saved as none (it may change). Following the window in front, a click picks
  // only the corner: the chosen screen stays for when "Chosen screen" is picked again.
  const pick = (screen: Drawn, corner: PopupCorner) =>
    saveBadge(settings.follow ? { corner } : { screen: isMain(screen) ? null : screen.path, corner })

  return (
    <>
      <h4 className="settings-card-sub">{t('Badges')}</h4>
      <SettingRow
        label={t('Screen')}
        desc={t('A screen you choose, or the one with the window in front.')}
        about={t('For Keyboard language and Window Layout. Chosen screen: the corner of the screen you click on the picture below. Active window: that corner of the screen where the window in front is.')}
      >
        <select value={settings.follow ? 'typing' : 'chosen'} onChange={(e) => saveBadge({ follow: e.target.value === 'typing' })}>
          <option value="chosen">{t('Chosen screen')}</option>
          <option value="typing">{t('Active window')}</option>
        </select>
      </SettingRow>
      <SettingRow
        className="settings-row-tall settings-row-picture"
        label={settings.follow ? t('Corner') : t('Position')}
        desc={t('Click a corner on the picture.')}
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
        <select value={settings.size} onChange={(e) => saveBadge({ size: e.target.value as StripSize })}>
          {STRIP_SIZES.map(([id, name]) => (
            <option key={id} value={id}>
              {name()}
            </option>
          ))}
        </select>
      </SettingRow>
      <SettingRow label={t('Duration')} desc={t('How long they stay before fading away.')} about={t('The mouse over a badge keeps it there.')}>
        <select value={settings.hold} onChange={(e) => saveBadge({ hold: Number(e.target.value) })}>
          {BADGE_HOLDS.map((ms) => (
            <option key={ms} value={ms}>
              {t('{n} s', { n: decimal(ms / 1000, 0) })}
            </option>
          ))}
        </select>
      </SettingRow>
    </>
  )
}
