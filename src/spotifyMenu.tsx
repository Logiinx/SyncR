import { AppWindow, MoveHorizontal, PictureInPicture2, Pipette, Settings, SunDim } from 'lucide-react'
import ContextMenu, { type MenuItem } from './ContextMenu'
import { t } from './i18n'
import { BACKGROUNDS, FRAMES, SHOW_AS, type SpotifyMenuChoice, THEMES, storedSpotify } from './spotify'
import type { MenuProps } from './widgetMenu'
import { useWidgetMenu } from './widgetMenuItems'

// The Spotify strip's and widget's right-click menu, in the widgets' menu page (widgetMenu.tsx).
// The strip's: Show as, Use the other screen in full screen and Spotify settings…; also on the widget while it
// floats for the strip (Rust tells "spotify-widget", the settings say "strip"). The widget's adds its own options in titled groups
// (Window, Appearance: .claude/mockups/spotify-menu.html, B), with the Hardware widget's words and
// order where they match. Each change goes to the main window, which saves it
// (spotify.ts).
export default function SpotifyMenu({ x, y, send, onClose, widget, monitors }: MenuProps<SpotifyMenuChoice> & { widget: boolean; monitors: number }) {
  const menu = useWidgetMenu(storedSpotify, send)
  const { settings, change } = menu

  const showAs = menu.list(t('Show as'), AppWindow, 'showAs', SHOW_AS, false)
  const spotifySettings: MenuItem = { label: t('Spotify settings…'), icon: Settings, divider: true, onClick: () => void send('settings') }
  const float: MenuItem = {
    label: t('Use the other screen in full screen'),
    icon: PictureInPicture2,
    divider: true,
    disabled: monitors < 2,
    hint: monitors < 2 ? t('Needs 2 screens') : undefined,
    checked: settings.floatFullScreen,
    onClick: () => change({ floatFullScreen: !settings.floatFullScreen }),
  }
  const items: MenuItem[] = !widget || settings.showAs !== 'widget'
    ? [showAs, float, spotifySettings]
    : [
        showAs,
        ...menu.windowItems(true),
        { label: t('Fade when paused'), icon: SunDim, checked: settings.fadePaused, onClick: () => change({ fadePaused: !settings.fadePaused }) },
        { ...menu.theme(THEMES), divider: true, section: t('Appearance') },
        menu.frame(FRAMES),
        { label: t('Colors from the cover'), icon: Pipette, checked: settings.coverColors, onClick: () => change({ coverColors: !settings.coverColors }) },
        { label: t('Scroll long names'), icon: MoveHorizontal, checked: settings.scrollNames, onClick: () => change({ scrollNames: !settings.scrollNames }) },
        menu.opacity(BACKGROUNDS),
        menu.size(),
        spotifySettings,
        menu.hide(),
      ]
  return <ContextMenu x={x} y={y} items={items} onClose={onClose} />
}
