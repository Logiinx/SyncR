import { invoke } from './invoke'
import { ICON_SIZES, pngs, type Icon, type Icons } from './appIcons'
import { currentZoom } from './appearance'
import { fold, searchWords } from './foldText'
import { locale, t } from './i18n'
import type { KeyboardLanguage } from './keyboardLanguage'

// The apps running now, to pick one in Settings (AddAppWindow.tsx: Keyboard language, Performance overlay)

export interface OpenApp {
  exe: string // the program's file name, "Discord.exe"
  name: string // its own name, "Discord"
  title: string // its window's title (none: background, or picked from its file)
  background: boolean // running without a window on screen (background_apps.rs)
  icons: Icons
}

// The same program, whatever its capitals: Windows makes no difference
export const sameExe = (a: string, b: string) => a.toLowerCase() === b.toLowerCase()

type RawApp = Omit<OpenApp, 'icons'> & { icons: Icon[] }

const listSizes = () => [ICON_SIZES.list * currentZoom()]

// By name. wanted: every icon size needed now; languages: Windows' own (asked in the same go).
export async function askOpenApps(): Promise<{ languages: KeyboardLanguage[]; apps: OpenApp[]; wanted: number[] }> {
  const open = await invoke<{ languages: KeyboardLanguage[]; apps: RawApp[]; wanted: number[] }>('keyboard_language_apps', { sizes: listSizes() })
  const apps = open.apps.map((app) => ({ ...app, icons: pngs(app.icons) })).sort((a, b) => a.name.localeCompare(b.name, locale()))
  return { ...open, apps }
}

// The ones a search finds: every word typed is in the name, the title or the file name
export function matchingApps(apps: OpenApp[], query: string) {
  const words = searchWords(query)
  return apps.filter(({ name, title, exe }) => {
    const text = fold(`${name} ${title} ${exe}`).folded
    return words.every((word) => text.includes(word))
  })
}

// Windows' file picker, for a program that isn't open: it has no window title then. None: cancelled.
export async function pickAppFile(): Promise<OpenApp | null> {
  const app = await invoke<RawApp | null>('performance_overlay_pick_app', { sizes: listSizes(), kind: t('Programs') })
  return app && { ...app, icons: pngs(app.icons) }
}

// A saved list with the icon sizes it doesn't have yet (SyncR's scale or a screen changed), for the
// apps running now; sizes no longer needed are dropped then. None: nothing to change, also when Windows
// can't give the missing size.
export function withNewIcons<T extends { exe: string; name: string; icons: Icons }>(list: T[], { apps, wanted }: { apps: OpenApp[]; wanted: number[] }): T[] | null {
  let filled = false
  const filledList = list.map((app) => {
    const icons = apps.find((other) => other.exe === app.exe && other.name === app.name)?.icons
    if (!icons || !wanted.some((size) => icons[size] && !app.icons[size])) return app
    filled = true
    return { ...app, icons }
  })
  return filled ? filledList : null
}

// The same for a list of games: matched by the file alone, as their names here are their windows'
export function withNewGameIcons<T extends { exe: string; icons?: Icons }>(games: T[], { apps, wanted }: { apps: OpenApp[]; wanted: number[] }): T[] | null {
  const unnamed = <A extends object>(app: A) => ({ ...app, name: '' })
  const filled = withNewIcons(games.map(({ exe, icons }) => unnamed({ exe, icons: icons ?? {} })), { apps: apps.map(unnamed), wanted })
  return filled && games.map((game, index) => ({ ...game, icons: filled[index].icons }))
}
