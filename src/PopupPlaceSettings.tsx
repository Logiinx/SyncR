import { useEffect, useState } from 'react'
import { availableMonitors, primaryMonitor, type Monitor } from '@tauri-apps/api/window'
import InfoTip from './InfoTip'
import { SettingRow } from './SettingsCard'
import { t, textKey, type TextKey } from './i18n'
import {
  findScreen,
  loadBackground,
  sameScreen,
  screenChange,
  screenChoice,
  screenSaved,
  screenSpot,
  type Background,
  type HandPlace,
  type PopupCorner,
  type PopupSpot,
  type ScreenFor,
} from './desktop'
import { setPhoneMoving, usePhoneMoving } from './popupWindow'

// PC: where the pop-ups show. Settings → Alerts: the pop-up's screen + corner (e.g. on a second
// screen, away from a game). Settings → Phone: the phone pop-up's place, with the other pop-ups or
// a spot of its own (mockup .claude/mockups/phone-link-status.html, 3B).

type Change = (change: Partial<Background>) => void

const CORNERS: { id: PopupCorner; name: TextKey }[] = [
  { id: 'top-left', name: textKey('Top left') },
  { id: 'top-right', name: textKey('Top right') },
  { id: 'bottom-left', name: textKey('Bottom left') },
  { id: 'bottom-right', name: textKey('Bottom right') },
]

// The 8 spots of the screen picture, where each sits on it (% of the work area)
const SPOTS: { id: PopupSpot; name: TextKey; x: number; y: number }[] = [
  { id: 'top-left', name: textKey('Top left'), x: 13, y: 13 },
  { id: 'top-middle', name: textKey('Top middle'), x: 50, y: 13 },
  { id: 'top-right', name: textKey('Top right'), x: 87, y: 13 },
  { id: 'middle-left', name: textKey('Middle left'), x: 13, y: 50 },
  { id: 'middle-right', name: textKey('Middle right'), x: 87, y: 50 },
  { id: 'bottom-left', name: textKey('Bottom left'), x: 13, y: 87 },
  { id: 'bottom-middle', name: textKey('Bottom middle'), x: 50, y: 87 },
  { id: 'bottom-right', name: textKey('Bottom right'), x: 87, y: 87 },
]

// The screens, read from Windows when Settings opens; the chosen ones' names and spots brought up
// to date then (desktop.ts)
function useScreens(onChange: Change) {
  const [monitors, setMonitors] = useState<Monitor[]>([])
  const [main, setMain] = useState<Monitor | null>(null)
  useEffect(() => {
    Promise.all([availableMonitors(), primaryMonitor()])
      .then(([monitors, main]) => {
        setMonitors(monitors)
        setMain(main)
        const change = {
          ...screenChange(monitors, main, loadBackground(), 'popup'),
          ...screenChange(monitors, main, loadBackground(), 'phone'),
        }
        if (Object.keys(change).length) onChange(change)
      })
      .catch((error) => console.error(error))
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once, when Settings opens
  }, [])
  return { monitors, main }
}

// A screen dropdown. A chosen screen that isn't plugged in is kept, and the pop-up uses the main
// screen meanwhile. One that Windows renamed is found by its place and size (desktop.ts); one
// that's the main screen by now shows as Main screen. of: which choice it shows (the phone's
// shows the other pop-ups' while it's with them); onPick: what picking one saves.
function ScreenRow({ label, background, of, monitors, main, onPick }: {
  label: string
  background: Background
  of: ScreenFor
  monitors: Monitor[]
  main: Monitor | null
  onPick: (monitor: Monitor | null) => void
}) {
  const size = (m: Monitor) => `${m.size.width} × ${m.size.height}`
  const others = monitors.filter((m) => m.name !== main?.name).sort((a, b) => a.position.x - b.position.x)
  const choice = screenChoice(background, of)
  const chosen = findScreen(monitors, choice)
  const unplugged = choice.screen !== null && monitors.length > 0 && !chosen
  const isMain = !chosen || chosen.name === main?.name
  const current = unplugged ? null : isMain ? main : chosen
  // The chosen one without its size (on the row's tooltip), so it fits the dropdown; the others with it
  const screenName = (name: string, screen: Monitor | null) => (!screen || screen === current ? name : `${name} (${size(screen)})`)
  return (
    <SettingRow
      label={label}
      title={unplugged ? t("The chosen screen isn't plugged in: main screen meanwhile") : current ? size(current) : undefined}
    >
      <select
        value={unplugged ? choice.screen! : isMain ? '' : (chosen.name ?? '')}
        onChange={(e) => onPick(others.find((m) => m.name === e.target.value) ?? null)}
      >
        {unplugged && <option value={choice.screen!}>{t('Unplugged screen')}</option>}
        <option value="">{screenName(t('Main screen'), main)}</option>
        {others.map((screen, i) => (
          <option key={screen.name} value={screen.name ?? ''}>
            {screenName(t('Screen {n}', { n: i + 2 }), screen)}
          </option>
        ))}
      </select>
    </SettingRow>
  )
}

const pickedChoice = (monitor: Monitor | null) => ({ screen: monitor?.name ?? null, spot: monitor ? screenSpot(monitor) : null })

// Settings → Alerts → Pop-up
export function PopupPlace({ background, onChange }: { background: Background; onChange: Change }) {
  const { monitors, main } = useScreens(onChange)
  return (
    <>
      <ScreenRow
        label={t('Pop-up screen')}
        background={background}
        of="popup"
        monitors={monitors}
        main={main}
        onPick={(monitor) => onChange(screenSaved(pickedChoice(monitor), 'popup'))}
      />
      <SettingRow label={t('Pop-up corner')}>
        <select value={background.popupCorner} onChange={(e) => onChange({ popupCorner: e.target.value as PopupCorner })}>
          {CORNERS.map(({ id, name }) => (
            <option key={id} value={id}>
              {t(name)}
            </option>
          ))}
        </select>
      </SettingRow>
    </>
  )
}

// Settings → Phone → Pop-up: its screen, then a picture of that screen with 8 spots. The dashed
// ✉ spot (only on the other pop-ups' screen) is their corner: picking it = with them, same window.
// While with them, the dropdown shows their screen; picking another screen gives the phone its own
// window there, in the same corner. Move by hand…: the phone's window shows a frame to drag anywhere,
// Done saves where (popupWindow.ts); a blue box then shows that place on the picture.
export function PhonePopupPlace({ background, onChange }: { background: Background; onChange: Change }) {
  const { monitors, main } = useScreens(onChange)
  const moving = usePhoneMoving()
  const withOthers = background.phonePopupPlace === 'with-others'
  const popupScreen = screenChoice(background, 'popup')
  const phoneScreen = withOthers ? popupScreen : screenChoice(background, 'phone')
  const othersHere = sameScreen(monitors, main, phoneScreen, popupScreen)

  function pickScreen(monitor: Monitor | null) {
    const picked = pickedChoice(monitor)
    const saved = screenSaved(picked, 'phone')
    const onOthers = sameScreen(monitors, main, picked, popupScreen)
    if (withOthers) onChange(onOthers ? saved : { ...saved, phonePopupPlace: background.popupCorner })
    // Its own spot, now on the other pop-ups' screen at their corner: with them
    else if (onOthers && background.phonePopupPlace === background.popupCorner) onChange({ ...saved, phonePopupPlace: 'with-others' })
    else onChange(saved)
  }

  function pickSpot(spot: PopupSpot) {
    if (othersHere && spot === background.popupCorner) return onChange({ phonePopupPlace: 'with-others' })
    // From "with them": its own window on the screen shown (theirs)
    onChange({ phonePopupPlace: spot, ...(withOthers && screenSaved(popupScreen, 'phone')) })
  }

  const shown = findScreen(monitors, phoneScreen) ?? main
  return (
    <>
      <ScreenRow
        label={t('Screen')}
        background={background}
        of={withOthers ? 'popup' : 'phone'}
        monitors={monitors}
        main={main}
        onPick={pickScreen}
      />
      <SettingRow
        className="settings-row-tall"
        label={
          <>
            {t('Place')}
            <InfoTip label={t('About the pop-up place')}>
              {t('Click a spot on the screen, or Move by hand… to drag it anywhere. The dashed ✉ spot is where the other pop-ups are: picking it shows the phone’s notifications with them.')}
            </InfoTip>
            <button type="button" className="setting-button screen-move" disabled={moving} onClick={() => setPhoneMoving(true)}>
              {t('Move by hand…')}
            </button>
          </>
        }
      >
        <ScreenPicture
          monitor={shown}
          chosen={withOthers ? background.popupCorner : background.phonePopupPlace}
          hand={background.phonePopupPlace === 'by-hand' ? background.phonePopupHand : null}
          others={othersHere ? background.popupCorner : null}
          onPick={pickSpot}
        />
      </SettingRow>
    </>
  )
}

// The chosen screen drawn small (its own shape, the taskbar at the bottom) with 8 spots to click.
// chosen: the phone's spot ('by-hand': none of them, a box where it was dropped: hand); others: the
// other pop-ups' corner, if they're on this screen.
function ScreenPicture({ monitor, chosen, hand, others, onPick }: {
  monitor: Monitor | null
  chosen: string
  hand: HandPlace | null
  others: PopupCorner | null
  onPick: (spot: PopupSpot) => void
}) {
  const width = monitor?.size.width ?? 16
  const height = monitor?.size.height ?? 9
  const work = monitor ? monitor.workArea.size.height / height : 0.95
  return (
    <div className="screen-picture" style={{ aspectRatio: `${width} / ${height}` }}>
      <div className="screen-picture-work" style={{ height: `${work * 100}%` }}>
        {SPOTS.map(({ id, name, x, y }) => {
          const isOthers = id === others
          const label = isOthers ? t('With the other pop-ups') : t(name)
          return (
            <button
              key={id}
              type="button"
              className={`screen-spot${id === chosen ? ' chosen' : ''}${isOthers ? ' others' : ''}`}
              style={{ left: `${x}%`, top: `${y}%` }}
              title={label}
              aria-label={label}
              aria-pressed={id === chosen}
              onClick={() => onPick(id)}
            >
              {isOthers && <span aria-hidden>✉</span>}
            </button>
          )
        })}
        {hand && (
          <span
            className="screen-spot chosen hand"
            style={{ left: `${hand.x * 100}%`, top: `${((hand.top + hand.bottom) / 2) * 100}%` }}
            title={t('Where you moved it')}
          />
        )}
      </div>
    </div>
  )
}
