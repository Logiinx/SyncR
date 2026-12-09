import type { CSSProperties } from 'react'
import {
  Armchair, Bike, BookOpen, Brain, Camera, Car, ChefHat, Clapperboard, Drama, Drum, Dumbbell, Flame, Folder,
  Footprints, Gamepad2, Globe, GraduationCap, Guitar, Hammer, Headphones, Heart, House, Landmark, Laptop, Leaf,
  type LucideIcon, Microscope, Music, Package, Palette, PawPrint, PiggyBank, Plane, Rocket, Sprout, Star, Tent,
  TreePine, Trophy, Tv, Wrench,
} from 'lucide-react'
import { COLORS } from './cardColors'
import type { VideoFolder } from './db'

// A Video folder's icon: one of 40 Lucide icons in one of the 8 note colors, its circle tinted or
// not (user, 2026-12-09: replaces the emojis, mockup video-folder-icons.html, D + E + F).
// The order is the window's grid (8 per line); each matches one of the old emojis, same place.
export const FOLDER_ICONS: [string, LucideIcon][] = [
  ['folder', Folder], ['tv', Tv], ['package', Package], ['star', Star], ['heart', Heart], ['flame', Flame], ['gamepad', Gamepad2], ['clapperboard', Clapperboard],
  ['music', Music], ['drum', Drum], ['headphones', Headphones], ['guitar', Guitar], ['book', BookOpen], ['graduation', GraduationCap], ['microscope', Microscope], ['brain', Brain],
  ['landmark', Landmark], ['laptop', Laptop], ['wrench', Wrench], ['hammer', Hammer], ['armchair', Armchair], ['chef', ChefHat], ['tree', TreePine], ['footprints', Footprints],
  ['tent', Tent], ['plane', Plane], ['globe', Globe], ['car', Car], ['bike', Bike], ['trophy', Trophy], ['dumbbell', Dumbbell], ['leaf', Leaf],
  ['palette', Palette], ['camera', Camera], ['drama', Drama], ['paw', PawPrint], ['sprout', Sprout], ['house', House], ['piggy', PiggyBank], ['rocket', Rocket],
] // i18n-ok
// The emojis folders had before, in the same order: an old folder shows its emoji's icon
const OLD_EMOJIS = [
  '📁', '📺', '📦', '⭐', '❤️', '🔥', '🎮', '🎬', '🎵', '🥁', '🎧', '🎸', '📚', '🎓', '🔬', '🧠',
  '🏛️', '💻', '🛠️', '🪵', '🪑', '🍳', '🌲', '🥾', '🏕️', '✈️', '🌍', '🚗', '🚲', '⚽', '🏋️', '🧘',
  '🎨', '📷', '😂', '🐾', '🌱', '🏠', '💰', '🚀',
] // i18n-ok
// The note colors (cardColors.ts); gray is saved as no color and shows dim, like the column's other icons
export const GRAY = 'gray' // i18n-ok

export const FOLDER_ICON = 'folder' // i18n-ok

// The icon's name: its own, else its old emoji's, else the folder
export function folderIconName(folder: Pick<VideoFolder, 'icon' | 'emoji'>) {
  if (folder.icon && FOLDER_ICONS.some(([name]) => name === folder.icon)) return folder.icon
  const old = folder.emoji ? OLD_EMOJIS.indexOf(folder.emoji) : -1
  return old >= 0 ? FOLDER_ICONS[old][0] : FOLDER_ICON
}

const colorOf = (color: string | undefined) => (color && color !== GRAY && COLORS.some(({ id }) => id === color) ? `var(--text-${color})` : undefined)

// The icon alone: in its color (menus, labels), or without one inside a circle, which colors it
export function FolderIcon({ icon, color, size = 15, className }: { icon: string; color?: string; size?: number; className?: string }) {
  const Icon = FOLDER_ICONS.find(([name]) => name === icon)?.[1] ?? Folder
  return <Icon size={size} className={className} style={{ color: colorOf(color) }} />
}

// A circle's color, and its fill softly tinted with it if asked (grey tints grey). As variables, so
// its CSS can still override them (the column's lines fade while a drag can't drop there)
export function folderCircleStyle(color: string | undefined, tinted: boolean | undefined) {
  const shade = colorOf(color)
  return {
    '--folder-color': shade,
    '--folder-tint': tinted ? `color-mix(in srgb, ${shade ?? 'var(--text-gray)'} 18%, var(--bg))` : undefined,
  } as CSSProperties
}
