import { useEffect, useRef, useState } from 'react'
import { availableMonitors, primaryMonitor, type Monitor } from '@tauri-apps/api/window'
import InfoTip from './InfoTip'
import { withIcon } from './richText'
import { SpecialIcon } from './tabIcons'
import { SettingRow } from './SettingsCard'
import { t, textKey, type TextKey } from './i18n'
import { currentZoom } from './appearance'
import {
  findScreen,
  loadBackground,
  screenChange,
  screenChoice,
  screenSaved,
  screenSpot,
  type Background,
  type PopupCorner,
  type PopupSpot,
  type ScreenFor,
} from './desktop'
import { usePairing } from './phoneLink'
import { setPhoneMoving, usePhoneMoving } from './popupWindow'

// PC: where the pop-ups show, on a picture of all the screens as Windows arranges them (mockup
// .claude/mockups/popup-place-picture.html, A). The ✉ box = the other pop-ups (mail, reminders…),
// dragged to a corner of any screen to move them; the blue box = the phone's pop-up.
// Settings → Alerts: a click on a corner moves ✉ there (the phone shown, not clickable).
// Settings → Phone: a click on a spot of any screen = the phone's pop-up there; on ✉ = with them,
// same window. Move by hand…: the phone's window shows a frame to drag anywhere, Done saves where
// (popupWindow.ts); a blue box then shows that place on the picture.

type Change = (change: Partial<Background>) => void

// The 8 spots of a screen, where each sits on it (% of the work area). The other pop-ups use only
// the 4 corners.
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
const CORNERS: PopupSpot[] = ['top-left', 'top-right', 'bottom-left', 'bottom-right']
const isCorner = (spot: PopupSpot): spot is PopupCorner => CORNERS.includes(spot)

// The picture's largest size, and the gap between two screens (px)
const MAX_WIDTH = 300
const MAX_HEIGHT = 150
const GAP = 3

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

// Settings → Alerts → Pop-up
export function PopupPlace({ background, onChange }: { background: Background; onChange: Change }) {
  const paired = usePairing() !== null
  return (
    <SettingRow
      className="settings-row-tall settings-row-picture"
      label={
        <>
          {t('Place')}
          <InfoTip label={t('About the pop-up place')}>{withIcon(t('Click a corner of any screen, or drag {mail} there.'), 'mail', <SpecialIcon kind="mail" size={13} />)}</InfoTip>
        </>
      }
    >
      <ScreensPicture background={background} phone={paired ? 'shown' : 'none'} onChange={onChange} />
    </SettingRow>
  )
}

// Settings → Phone → Pop-up
export function PhonePopupPlace({ background, onChange }: { background: Background; onChange: Change }) {
  const moving = usePhoneMoving()
  return (
    <SettingRow
      className="settings-row-tall settings-row-picture"
      label={
        <>
          {t('Place')}
          <InfoTip label={t('About the pop-up place')}>
            {withIcon(t('Click a spot on any screen, or Move by hand… to drag it anywhere. {mail} is where the other pop-ups are: click it to show the phone’s notifications with them, or drag it to another corner to move them.'), 'mail', <SpecialIcon kind="mail" size={13} />)}
          </InfoTip>
          <button type="button" className="setting-button screen-move" disabled={moving} onClick={() => setPhoneMoving(true)}>
            {t('Move by hand…')}
          </button>
        </>
      }
    >
      <ScreensPicture background={background} phone="picked" onChange={onChange} />
    </SettingRow>
  )
}

// A screen as drawn: key = its Windows name ('' for a stand-in when Windows lists none), its place
// and size as parts of the picture, the work area's height as a part of the screen.
type Drawn = { key: string; monitor: Monitor | null; name: string; left: number; top: number; width: number; height: number; work: number }

function layout(monitors: Monitor[], main: Monitor | null): { screens: Drawn[]; ratio: number } {
  if (!monitors.length) {
    return { screens: [{ key: '', monitor: null, name: t('Main screen'), left: 0, top: 0, width: 1, height: 1, work: 0.95 }], ratio: 16 / 9 }
  }
  const left = Math.min(...monitors.map((m) => m.position.x))
  const top = Math.min(...monitors.map((m) => m.position.y))
  const width = Math.max(...monitors.map((m) => m.position.x + m.size.width)) - left
  const height = Math.max(...monitors.map((m) => m.position.y + m.size.height)) - top
  // Named like Windows' own order: the main screen, then the others from left to right
  const others = monitors.filter((m) => m.name !== main?.name).sort((a, b) => a.position.x - b.position.x)
  const screens = monitors.map((m) => ({
    key: m.name ?? '',
    monitor: m,
    name: m.name === main?.name ? t('Main screen') : t('Screen {n}', { n: others.indexOf(m) + 2 }),
    left: (m.position.x - left) / width,
    top: (m.position.y - top) / height,
    width: m.size.width / width,
    height: m.size.height / height,
    work: m.workArea.size.height / m.size.height,
  }))
  return { screens, ratio: width / height }
}

const percent = (part: number) => `${part * 100}%`

// All the screens drawn small, both pop-ups on them. phone: 'picked' = Settings → Phone (a click
// places the phone's pop-up), 'shown' = Settings → Alerts once paired (a click moves ✉), 'none' =
// no phone paired. ✉ can be dragged to a corner of any screen in both.
function ScreensPicture({ background, phone, onChange }: { background: Background; phone: 'picked' | 'shown' | 'none'; onChange: Change }) {
  const { monitors, main } = useScreens(onChange)
  const { screens, ratio } = layout(monitors, main)
  const [drag, setDrag] = useState<{ x: number; y: number; target: string | null } | null>(null)
  const dragFrom = useRef<{ x: number; y: number; id: number } | null>(null)
  const dragged = useRef(false)
  const pictureRef = useRef<HTMLDivElement>(null)

  // Where a choice shows now: its screen, or the main one when it's unplugged (unplugged: true)
  const mainKey = screens.find((s) => s.monitor?.name === main?.name)?.key ?? screens[0].key
  const shownOn = (of: ScreenFor) => {
    const choice = screenChoice(background, of)
    const found = findScreen(monitors, choice)
    return { key: found?.name ?? mainKey, unplugged: choice.screen !== null && monitors.length > 0 && !found }
  }
  const mail = { ...shownOn('popup'), spot: background.popupCorner as PopupSpot }
  const withOthers = background.phonePopupPlace === 'with-others'
  const byHand = background.phonePopupPlace === 'by-hand'
  const phoneAt = phone === 'none' ? null : withOthers ? mail : { ...shownOn('phone'), spot: background.phonePopupPlace as PopupSpot }
  const unpluggedTip = t("The chosen screen isn't plugged in: main screen meanwhile")

  // A screen saved as a choice: the main screen is saved as none (it may change)
  const choiceOf = (screen: Drawn) =>
    !screen.monitor || screen.monitor.name === main?.name ? { screen: null, spot: null } : { screen: screen.monitor.name, spot: screenSpot(screen.monitor) }

  // The other pop-ups to a corner. The phone with them follows; the phone on that very corner
  // joins them.
  function moveMail(screen: Drawn, corner: PopupCorner) {
    const change: Partial<Background> = { ...screenSaved(choiceOf(screen), 'popup'), popupCorner: corner }
    if (phoneAt && !withOthers && !byHand && phoneAt.key === screen.key && phoneAt.spot === corner) change.phonePopupPlace = 'with-others'
    onChange(change)
  }

  // Settings → Phone: the phone's pop-up to a spot; ✉'s spot = with them
  function placePhone(screen: Drawn, spot: PopupSpot) {
    if (screen.key === mail.key && spot === mail.spot) return onChange({ phonePopupPlace: 'with-others' })
    onChange({ phonePopupPlace: spot, ...screenSaved(choiceOf(screen), 'phone') })
  }

  // Dragging ✉: after 4 px it follows the mouse, the nearest corner within reach lights up; let go
  // there = the pop-ups move. Esc or let go elsewhere: back where it was.
  const target = (x: number, y: number) => {
    let best: { key: string; distance: number } | null = null
    for (const spot of pictureRef.current?.querySelectorAll<HTMLElement>('[data-corner]') ?? []) {
      const box = spot.getBoundingClientRect()
      const distance = Math.hypot(box.left + box.width / 2 - x, box.top + box.height / 2 - y)
      if (distance < 28 * currentZoom() && (!best || distance < best.distance)) best = { key: spot.dataset.corner!, distance }
    }
    return best?.key ?? null
  }
  useEffect(() => {
    if (!drag) return
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      event.stopPropagation() // not Settings closing
      dragFrom.current = null
      setDrag(null)
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [drag])

  const mailEvents = {
    onPointerDown(event: React.PointerEvent<HTMLElement>) {
      if (event.button !== 0) return
      event.currentTarget.setPointerCapture(event.pointerId)
      dragFrom.current = { x: event.clientX, y: event.clientY, id: event.pointerId }
      dragged.current = false
    },
    onPointerMove(event: React.PointerEvent<HTMLElement>) {
      const from = dragFrom.current
      if (!from || from.id !== event.pointerId) return
      if (!dragged.current && Math.hypot(event.clientX - from.x, event.clientY - from.y) < 4) return
      dragged.current = true
      setDrag({ x: event.clientX - from.x, y: event.clientY - from.y, target: target(event.clientX, event.clientY) })
    },
    onPointerUp(event: React.PointerEvent<HTMLElement>) {
      const from = dragFrom.current
      dragFrom.current = null
      if (!from || from.id !== event.pointerId || !dragged.current) return
      const key = target(event.clientX, event.clientY)
      setDrag(null)
      if (!key) return
      const [screenIndex, corner] = key.split(' ')
      moveMail(screens[Number(screenIndex)], corner as PopupCorner)
    },
    onPointerCancel() {
      dragFrom.current = null
      setDrag(null)
    },
  }

  const zoom = currentZoom()
  return (
    <div
      ref={pictureRef}
      className={`screens-picture${drag ? ' dragging' : ''}`}
      // The gap around each screen sticks out by GAP, so the screens' outer edges line up with the names
      style={{ aspectRatio: `${ratio}`, width: `calc(min(100%, ${MAX_WIDTH}px, ${MAX_HEIGHT * ratio}px) + ${2 * GAP}px)`, margin: -GAP }}
    >
      {screens.map((screen, index) => {
        const size = screen.monitor && `${screen.monitor.size.width} × ${screen.monitor.size.height}`
        return (
          <div
            key={screen.key}
            className="screen-picture"
            title={size ? `${screen.name} (${size})` : undefined}
            style={{
              left: `calc(${percent(screen.left)} + ${GAP}px)`,
              top: `calc(${percent(screen.top)} + ${GAP}px)`,
              width: `calc(${percent(screen.width)} - ${2 * GAP}px)`,
              height: `calc(${percent(screen.height)} - ${2 * GAP}px)`,
            }}
          >
            <div className="screen-picture-work" style={{ height: percent(screen.work) }}>
              <span className="screen-picture-name">{screen.name}</span>
              {SPOTS.map(({ id, name, x, y }) => {
                const isMail = screen.key === mail.key && id === mail.spot
                const isPhone = !!phoneAt && !byHand && screen.key === phoneAt.key && id === phoneAt.spot
                const corner = isCorner(id)
                const dropKey = `${index} ${id}`
                const style = { left: `${x}%`, top: `${y}%` }
                const classes = `screen-spot${isPhone ? ' chosen' : ''}${drag?.target === dropKey ? ' target' : ''}`
                if (isMail) {
                  const label = phone === 'picked' ? t('With the other pop-ups (drag it to move them)') : t('The pop-ups: drag to a corner of any screen')
                  return (
                    <button
                      key={id}
                      type="button"
                      className={`${classes} others${drag ? ' lifted' : ''}`}
                      style={drag ? { ...style, transform: `translate(${drag.x / zoom}px, ${drag.y / zoom}px)` } : style}
                      title={mail.unplugged ? `${label}\n${unpluggedTip}` : label}
                      aria-label={label}
                      aria-pressed={phone === 'picked' ? isPhone : undefined}
                      onClick={() => {
                        // The click that ends a drag isn't one
                        if (dragged.current) return void (dragged.current = false)
                        if (phone === 'picked') placePhone(screen, id)
                      }}
                      {...mailEvents}
                    >
                      <SpecialIcon kind="mail" size={10} />
                    </button>
                  )
                }
                // Settings → Alerts: only the corners, plus the phone's own spot (not clickable)
                if (phone !== 'picked' && !corner) {
                  return isPhone ? <span key={id} className={`${classes} still`} style={style} title={t('The phone’s pop-up (Settings → Phone)')} /> : null
                }
                const label = phone !== 'picked' && isPhone ? `${t(name)} · ${t('The phone’s pop-up (Settings → Phone)')}` : t(name)
                return (
                  <button
                    key={id}
                    type="button"
                    data-corner={corner ? dropKey : undefined}
                    className={classes}
                    style={style}
                    title={isPhone && phoneAt?.unplugged ? `${label}\n${unpluggedTip}` : label}
                    aria-label={`${screen.name}, ${t(name)}`}
                    aria-pressed={phone === 'picked' ? isPhone : undefined}
                    onClick={() => (phone === 'picked' ? placePhone(screen, id) : corner && moveMail(screen, id))}
                  />
                )
              })}
              {phoneAt && byHand && background.phonePopupHand && screen.key === phoneAt.key && (
                <span
                  className="screen-spot chosen still"
                  style={{
                    left: percent(background.phonePopupHand.x),
                    top: percent((background.phonePopupHand.top + background.phonePopupHand.bottom) / 2),
                  }}
                  title={t('Where you moved it')}
                />
              )}
            </div>
          </div>
        )
      })}
    </div>
  )
}
