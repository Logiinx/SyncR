import { ageText } from './dates'
import { lowerFirst, plural, t } from './i18n'

// What VirusTotal answered about a file, as virustotal.rs sends it, and its words in the window
// (virustotalWindow.tsx)

export interface Found {
  by: string // the antivirus
  what: string // what it calls it ('': only "suspicious")
}

export type Answer =
  | { kind: 'known'; found: number; total: number; checked: number | null; names: Found[] } // checked: seconds, Unix
  | { kind: 'unknown'; tooBig: boolean }

export type Known = Extract<Answer, { kind: 'known' }>

export interface Problem {
  why: 'key' | 'no-key' | 'locked' | 'limit' | 'offline' | 'file' | 'slow' | 'stopped' | 'other'
  detail: string
}

// 'none': no antivirus gave an answer (an analysis cut short), which must never read as "nothing found"
export function verdict({ found, total }: Known): 'bad' | 'clean' | 'none' {
  if (found > 0) return 'bad'
  return total > 0 ? 'clean' : 'none'
}

export function verdictTitle(answer: Known) {
  switch (verdict(answer)) {
    case 'bad': return plural(answer.found, '{n} of {total} found something|one', '{n} of {total} found something', { total: answer.total })
    case 'clean': return t('Nothing found')
    case 'none': return t('No result yet')
  }
}

// After the file's name: "checked by 71 antivirus programs, 2 days ago"
export function verdictDetail(answer: Known) {
  if (verdict(answer) === 'none') return t('VirusTotal knows this file, but has no result for it')
  const age = answer.checked === null ? null : ageText(answer.checked * 1000)
  const when = age && lowerFirst(age)
  if (verdict(answer) === 'bad') return when ? t('checked {when}', { when }) : null
  const by = plural(answer.total, 'checked by {n} antivirus program', 'checked by {n} antivirus programs')
  return when ? `${by}, ${when}` : by
}

// key: fixed in Settings, not by trying again
export function problemText({ why }: Problem): { title: string; detail?: string; key?: boolean } {
  switch (why) {
    case 'no-key': return { title: t('VirusTotal needs your key'), detail: t('It’s free, with a VirusTotal account.'), key: true }
    case 'key': return { title: t('VirusTotal refused your key'), detail: t('Check it in Settings.'), key: true }
    case 'locked': return { title: t('SyncR is locked'), detail: t('Unlock it, then try again.') }
    case 'limit': return { title: t('Too many files for now'), detail: t('A free key allows 4 requests a minute, 500 a day.') }
    case 'offline': return { title: t('VirusTotal can’t be reached'), detail: t('Check the internet connection, or a firewall blocking SyncR.') }
    case 'file': return { title: t('This file can’t be read'), detail: t('It may be moved, deleted, or blocked by your antivirus.') }
    case 'slow': return { title: t('Still no result'), detail: t('VirusTotal is still checking it. Try again later.') }
    default: return { title: t('VirusTotal couldn’t check this file') }
  }
}
