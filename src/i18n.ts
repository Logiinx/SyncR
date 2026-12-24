import { useSyncExternalStore } from 'react'
import { read, write } from './localState'
import { fr } from './fr'

// The app's language. English text is the key: t('Settings') gives the English as written, or
// its French from src/fr/. A text missing from src/fr/ doesn't compile, so French can't fall behind.
// `t` reads the language when called, so never keep its result in a constant outside a function.

export type TextKey = keyof typeof fr
export type Language = 'en' | 'fr'
export type LanguageChoice = 'device' | Language

const CHOICE_KEY = 'syncr.language' // a copy on this device: the lock screen shows before the database opens

export function validChoice(value: unknown): LanguageChoice {
  return value === 'fr' || value === 'en' ? value : 'device'
}

function resolve(picked: LanguageChoice): Language {
  if (picked !== 'device') return picked
  return navigator.language.toLowerCase().startsWith('fr') ? 'fr' : 'en'
}

let choice = validChoice(read<unknown>(CHOICE_KEY, 'device'))
let language = resolve(choice)
document.documentElement.lang = language
const listeners = new Set<() => void>()

export function setLanguageChoice(next: LanguageChoice) {
  choice = next
  write(CHOICE_KEY, next)
  const resolved = resolve(next)
  if (resolved === language) return
  language = resolved
  document.documentElement.lang = resolved
  listeners.forEach((listener) => listener())
}

// A window kept hidden (quickCard.tsx) follows a change made in the main one
export const readLanguageAgain = () => setLanguageChoice(validChoice(read<unknown>(CHOICE_KEY, 'device')))

export const currentLanguage = () => language

// For dates and numbers. en-GB, not en: day before month and a 24-hour clock.
export const locale = () => (language === 'fr' ? 'fr-FR' : 'en-GB')

// 4.5 → "4.5" or "4,5"
export const decimal = (n: number, digits: number) =>
  n.toLocaleString(locale(), { minimumFractionDigits: digits, maximumFractionDigits: digits })

// 500 → "0.5 s", 2000 → "2 s": a time in ms, with only the decimals it needs
export const secondsText = (ms: number) => t('{n} s', { n: (ms / 1000).toLocaleString(locale(), { maximumFractionDigits: 2 }) })

// 45 → "45%" or "45 %": every percentage shown (battery, scale, download, achievements). A
// decimal one comes already written by decimal().
export const percentText = (n: number | string) => t('{percent}%', { percent: n })

// 1234 → "1.2K" ("1,2 k"): counts shown small (link cards, video cards)
export const compactNumber = (n: number) => new Intl.NumberFormat(locale(), { notation: 'compact', maximumFractionDigits: 1 }).format(n)

// French dates and months come in lower case: for those starting a line or a title
export const capitalize = (text: string) => text.charAt(0).toUpperCase() + text.slice(1)
// The other way: a text that starts a line ("3 days ago", "Yesterday, 09:10") used at the end of one
export const lowerFirst = (text: string) => text.charAt(0).toLocaleLowerCase() + text.slice(1)

export function subscribe(listener: () => void) {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

// For the top of each window's main component: redraws it, and so everything inside it, keeping
// what's open and typed. Nothing else needs it (the app uses no memo()).
export function useLanguage() {
  return useSyncExternalStore(subscribe, currentLanguage)
}

// French spacing: a space that never breaks before : ; ! ? » and after «, so src/fr/ can use plain spaces.
export const frenchSpaces = (text: string) => text.replace(/ ([:;!?»])/g, ' $1').replace(/« /g, '« ')

// t('Delete note') · t('{n} on', { n: 3 }). A word that needs two French versions gets a note after
// a | that English drops: t('New|card') → "New" / "Nouvelle".
export function t(key: TextKey, values?: Record<string, string | number>) {
  let text: string = language === 'fr' ? frenchSpaces(fr[key]) : key.split('|')[0]
  if (values) text = text.replace(/\{(\w+)\}/g, (all, name) => (name in values ? String(values[name]) : all))
  return text
}

// For a text kept in a constant outside a function: checked like t(), translated with t() when shown.
export const textKey = (key: TextKey) => key

// plural(n, '{n} note', '{n} notes'). French uses the singular for 0 and 1, English only for 1.
export function plural(n: number, one: TextKey, other: TextKey, values?: Record<string, string | number>) {
  const single = language === 'fr' ? n < 2 : n === 1
  return t(single ? one : other, { ...values, n })
}
