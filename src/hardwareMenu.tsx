import { ChartLine, Flame, LayoutList, ListChecks, MousePointerClick, Settings, Thermometer, Timer } from 'lucide-react'
import ContextMenu, { type MenuItem } from './ContextMenu'
import { secondsText, t } from './i18n'
import { BACKGROUNDS, CLICK_THROUGH, FRAMES, LOOKS, type MenuChoice, SPEEDS, THEMES, WIDGET_GROUPS, clickThroughAbout, groupName, sensorLabel, storedHardware } from './hardware'
import type { MenuProps } from './widgetMenu'
import { useWidgetMenu } from './widgetMenuItems'

// The Hardware widget's right-click menu, in the widgets' menu page (widgetMenu.tsx). It reads the
// settings saved on this device (same origin as the main window) and sends each change to the
// main window, which saves it (hardware.ts).
export default function HardwareMenu({ x, y, send, onGraph, onClose }: MenuProps<MenuChoice> & { onGraph: () => void }) {
  const menu = useWidgetMenu(storedHardware, send)
  const { settings, change } = menu

  // Every reading, under its hardware's name, as in Settings → Hardware
  const shown = WIDGET_GROUPS.flatMap(({ icon, sensors }) =>
    sensors.map((sensor, index): MenuItem => ({
      label: sensorLabel(sensor),
      section: index === 0 ? groupName(icon) : undefined,
      checked: settings.shown.includes(sensor),
      stayOpen: true, // several are often ticked in a row
      onClick: () =>
        change({ shown: settings.shown.includes(sensor) ? settings.shown.filter((s) => s !== sensor) : [...settings.shown, sensor] }),
    })),
  )
  const items: MenuItem[] = [
    ...menu.windowItems(),
    {
      label: t('Click-through'),
      icon: MousePointerClick,
      submenu: {
        title: t('Click-through'),
        items: CLICK_THROUGH.map(([clickThrough, label]) => ({
          label: label(),
          hint: clickThrough === 'off' ? undefined : clickThroughAbout(),
          checked: settings.clickThrough === clickThrough,
          onClick: () => change({ clickThrough }),
        })),
      },
    },
    { label: t('Graph'), icon: ChartLine, divider: true, section: t('Readings'), hint: t('The last hour or 24 hours. A left click on the widget opens it too.'), onClick: onGraph },
    { label: t('What to show'), icon: ListChecks, submenu: { title: t('What to show'), items: shown } },
    menu.list(t('Refresh every'), Timer, 'everyMs', SPEEDS.map((ms) => [ms, () => secondsText(ms)] as const), false),
    {
      label: t('Temperatures in'),
      icon: Thermometer,
      submenu: {
        title: t('Temperatures in'),
        items: [
          { label: t('Celsius (°C)'), checked: !settings.fahrenheit, onClick: () => change({ fahrenheit: false }) },
          { label: t('Fahrenheit (°F)'), checked: settings.fahrenheit, onClick: () => change({ fahrenheit: true }) },
        ],
      },
    },
    { label: t('Hot colors'), icon: Flame, checked: settings.hot, onClick: () => change({ hot: !settings.hot }) },
    { ...menu.list(t('Layout'), LayoutList, 'look', LOOKS), divider: true, section: t('Appearance') },
    menu.theme(THEMES),
    menu.frame(FRAMES),
    menu.opacity(BACKGROUNDS),
    menu.size(),
    { label: t('Hardware monitor settings…'), icon: Settings, divider: true, onClick: () => void send('settings') },
    menu.hide(),
  ]

  return <ContextMenu x={x} y={y} items={items} onClose={onClose} />
}
