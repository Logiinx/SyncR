import { useEffect, useRef, useState } from 'react'
import { Blend, EyeOff, Fullscreen, Lock, Palette, Pin, Scaling, Square, type LucideIcon } from 'lucide-react'
import type { MenuItem } from './ContextMenu'
import { SIZES } from './hardware'
import { percentText, t } from './i18n'
import type { MenuProps } from './widgetMenu'

// What the desktop widgets' right-click menus share (hardwareMenu.tsx, spotifyMenu.tsx): the same
// lines, with the same words and icons.

// The settings both widgets have
interface WidgetSettings {
  onTop: boolean
  hideFullScreen: boolean
  locked: boolean
  theme: string
  frame: string
  background: number
  size: number
}

type Choices<Value> = readonly (readonly [Value, () => string])[]

export function useWidgetMenu<Settings extends WidgetSettings>(stored: () => Settings, send: MenuProps<{ change?: Partial<Settings>; preview?: Partial<Settings> | null; hide?: boolean }>['send']) {
  const [settings, setSettings] = useState<Settings>(stored)
  const change = (part: Partial<Settings>) => {
    setSettings((now) => ({ ...now, ...part }))
    void send('choice', { change: part })
  }

  // A look under the mouse (theme, frame, size…) shows on the widget at once. Leaving waits a moment,
  // so going from one to the next doesn't flash the saved one in between.
  const back = useRef<number | undefined>(undefined)
  const preview = (part: Partial<Settings>) => (on: boolean) => {
    clearTimeout(back.current)
    if (on) void send('choice', { preview: part })
    else back.current = window.setTimeout(() => void send('choice', { preview: null }), 100)
  }
  useEffect(() => () => clearTimeout(back.current), [])

  // A list beside the menu, ✓ on the current one. `look`: each shows on the widget under the mouse
  const list = <Key extends keyof Settings>(label: string, icon: LucideIcon, key: Key, choices: Choices<Settings[Key]>, look = true): MenuItem => ({
    label,
    icon,
    submenu: {
      title: label,
      items: choices.map(([value, name]) => {
        const part = { [key]: value } as unknown as Partial<Settings>
        return { label: name(), checked: settings[key] === value, onPreview: look ? preview(part) : undefined, onClick: () => change(part) }
      }),
    },
  })
  const tick = (label: string, icon: LucideIcon, key: 'onTop' | 'hideFullScreen' | 'locked'): MenuItem => ({
    label,
    icon,
    checked: settings[key],
    onClick: () => change({ [key]: !settings[key] } as Partial<Settings>),
  })
  const percents = (values: readonly number[]): Choices<number> => values.map((value) => [value, () => percentText(value)])

  return {
    settings,
    change,
    list,
    // The "Window" group, with a line above it when something comes before
    windowItems: (divider = false): MenuItem[] => [
      { ...tick(t('Always on top'), Pin, 'onTop'), divider, section: t('Window') },
      { ...tick(t('Hide during full screen'), Fullscreen, 'hideFullScreen'), disabled: !settings.onTop, hint: settings.onTop ? undefined : t('Only when it’s always on top') },
      tick(t('Lock position and size'), Lock, 'locked'),
    ],
    theme: (choices: Choices<Settings['theme']>) => list(t('Theme'), Palette, 'theme', choices),
    frame: (choices: Choices<Settings['frame']>) => list(t('Frame'), Square, 'frame', choices),
    opacity: (values: readonly number[]) => list(t('Opacity'), Blend, 'background', percents(values) as Choices<Settings['background']>),
    size: () => list(t('Size'), Scaling, 'size', percents(SIZES) as Choices<Settings['size']>),
    hide: (): MenuItem => ({ label: t('Hide widget'), icon: EyeOff, onClick: () => void send('choice', { hide: true }) }),
  }
}
