import { Ban, CircleDot, EyeOff, ListChecks, Settings, SquareArrowUpLeft, Trophy } from 'lucide-react'
import ContextMenu, { type MenuItem } from './ContextMenu'
import { gameLook, storedCoach, storedGames } from './coachGames'
import { t } from './i18n'
import { sameExe } from './openApps'
import { BACKGROUNDS, CORNERS, READINGS, SIZES, readingGroups, storedOverlay, type OverlayMenuChoice } from './overlaySettings'
import type { MenuProps } from './widgetMenu'
import { useMenuLists } from './widgetMenuItems'

// The performance overlay's menu (Ctrl + right-click on it; user, 2026-12-30, mockup
// .claude/mockups/performance-overlay-menu.html, B), in the widgets' menu page (widgetMenu.tsx): what
// goes for the game or app under it, then for all of them. The main window saves each choice
// (performanceOverlay.ts).

// What the line is over (open_menu in performance_overlay.rs)
export interface OverlayAbout {
  exe: string | null // null: a game whose anti-cheat hides its name
  name: string | null // its program's own name
  game: boolean // no browser or video player
  unfolded: boolean
  hideKeys: string // the shortcut that hides it (empty: none)
}

export default function OverlayMenu({ x, y, send, onClose, about }: MenuProps<OverlayMenuChoice> & { about: OverlayAbout }) {
  const menu = useMenuLists(storedOverlay, send)
  const { settings, change } = menu
  const { game, hideKeys } = about
  const coachOn = storedCoach().on
  const exe = about.exe ?? ''
  const own = about.name ?? exe
  const games = storedGames()
  const unknown = exe ? undefined : t('This game hides its name from SyncR.')
  const highest = !!games.find((known) => sameExe(known.exe, exe))?.highest
  const recorded = !settings.neverRecord.some((left) => sameExe(left.exe, exe))
  const aim = (highest: boolean) => () => void send('choice', { highest: { exe, on: highest } })

  const ofGame: MenuItem[] = [
    {
      label: t('What matters most'),
      icon: Trophy,
      disabled: !exe || !coachOn,
      hint: unknown ?? (coachOn ? undefined : t('The game coach is off in Settings.')),
      submenu: {
        title: t('What matters most'),
        items: [
          { label: t('Looks and FPS'), checked: !highest, onClick: aim(false) },
          { label: t('Highest FPS'), checked: highest, onClick: aim(true) },
        ],
      },
    },
    {
      label: t('Record performance'),
      icon: CircleDot,
      checked: !!exe && settings.record && recorded,
      disabled: !exe || !settings.record,
      hint: unknown ?? (settings.record ? undefined : t('“Record performance” is off in Settings.')),
      onClick: () => void send('choice', { recorded: { exe, name: own, on: !recorded } }),
    },
  ]

  // The ticks of what is on screen now: the line's, or the unfolded box's
  const place = about.unfolded ? 'unfolded' : 'line'
  const shown = readingGroups().flatMap(({ name, rows }, group) =>
    rows
      .filter(({ reading }) => reading !== 'fps' && (about.unfolded || reading !== 'graph'))
      .map(({ reading, label, about }, index): MenuItem => ({
        label,
        section: index > 0 ? undefined : group > 0 ? name : place === 'line' ? t('Line') : t('Unfolded'),
        hint: about,
        checked: settings[place].some((ticked) => ticked === reading),
        stayOpen: true, // several are often ticked in a row
        onClick: () => change({ [place]: READINGS.filter((other) => settings[place].includes(other) !== (other === reading)) }),
      })),
  )

  const items: MenuItem[] = [
    {
      label: t('Never show over it'),
      icon: Ban,
      section: exe ? gameLook(exe, games, { name: own, icons: {} }).name : t('This game'),
      disabled: !exe,
      hint: unknown ?? t('To bring it back: Settings → Performance overlay → Apps.'),
      onClick: () => void send('choice', { never: { exe, name: own } }),
    },
    ...(game ? ofGame : []),
    { ...menu.list(t('Corner'), SquareArrowUpLeft, 'corner', CORNERS), divider: true, section: game ? t('Every game') : t('Every app') },
    menu.size(SIZES),
    menu.opacity(BACKGROUNDS),
    { label: t('What to show'), icon: ListChecks, submenu: { title: t('What to show'), items: shown } },
    { label: t('Hide until the next game'), icon: EyeOff, divider: true, hint: hideKeys ? t('{keys} shows it again.', { keys: hideKeys }) : undefined, onClick: () => void send('hide') },
    { label: t('Performance overlay settings…'), icon: Settings, onClick: () => void send('settings') },
  ]

  return <ContextMenu x={x} y={y} items={items} onClose={onClose} />
}
