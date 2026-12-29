import { ageText } from './dates'
import { capitalize, lowerFirst, percentText, plural, t } from './i18n'

// What VirusTotal answered about a file, as virustotal.rs sends it, and its words in the window
// (virustotalWindow.tsx) and the pop-up (VirusTotalPopup.tsx)

export interface Found {
  by: string // the antivirus
  what: string // what it calls it ('': only "suspicious")
}

// VirusTotal's own summary of those names, in its words ("trojan", "redline")
export interface Threat {
  category: string | null
  family: string | null
}

export type Answer =
  | { kind: 'known'; found: number; total: number; checked: number | null; names: Found[]; threat: Threat } // checked: seconds, Unix
  | { kind: 'unknown'; tooBig: boolean }

export type Known = Extract<Answer, { kind: 'known' }>

export interface Problem {
  why: 'key' | 'no-key' | 'locked' | 'limit' | 'offline' | 'file' | 'slow' | 'busy' | 'other'
  detail: string
}

// How far a file is (Stage in virustotal_jobs.rs); part: 0 to 1
export type View =
  | { at: 'new' | 'waiting' }
  | { at: 'looking' | 'uploading'; part: number }
  | { at: 'answer'; answer: Answer }
  | { at: 'problem'; problem: Problem }

// 'none': no antivirus gave an answer (an analysis cut short), which must never read as "nothing found"
export type Tone = 'bad' | 'clean' | 'none'

export const TONE_COLORS: Record<Tone, string> = { bad: 'var(--text-red)', clean: 'var(--text-green)', none: 'var(--warn)' }

export function verdict({ found, total }: Known): Tone {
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

// Antivirus programs learn about new threats for weeks: an older result says less (user, 1 month)
const OLD = 30 * 86_400_000

export const isOld = (answer: Known) => verdict(answer) !== 'none' && answer.checked !== null && Date.now() - answer.checked * 1000 > OLD

// Rescan is what to do: the button in blue
export const rescanFirst = (answer: Known) => isOld(answer) || verdict(answer) === 'none'

// "2 days ago"; null: not said, or still to come (a wrong clock)
export function checkedWhen({ checked }: Known) {
  const age = checked === null ? null : ageText(checked * 1000)
  return age && lowerFirst(age)
}

// VirusTotal mostly says "trojan" for what steals passwords: the antivirus programs' own names tell
// (Avast's PWSX is left out: it's put on much else)
const STEALER = /stealer|psw|\bpws(?!x)|passwordsteal/i
// Those whose names say the most, when there's no summary
const CLEAR_NAMES = ['Kaspersky', 'Microsoft', 'ESET-NOD32', 'BitDefender', 'Symantec', 'Sophos'] // i18n-ok: antivirus names

// What it found: "Infostealer · RedLine". Without a summary, the name one antivirus gives.
export function threatText({ found, names, threat }: Known) {
  if (found === 0) return null
  const stealers = names.filter(({ what }) => STEALER.test(what)).length
  const stealer = threat.category !== 'ransomware' && stealers > 0 && (stealers >= 3 || stealers * 2 >= found)
  const type = stealer ? t('Infostealer') : threat.category && categoryText(threat.category)
  const parts = [type, threat.family && capitalize(threat.family)].filter(Boolean)
  if (parts.length > 0) return parts.join(' · ')
  const named = names.filter(({ what }) => what)
  const one = CLEAR_NAMES.map((by) => named.find((name) => name.by === by)).find(Boolean) ?? named[0]
  return one ? `${one.what} (${one.by})` : null
}

// VirusTotal has no list of them: one not known here shows as it is
function categoryText(category: string) {
  switch (category) {
    case 'trojan': return t('Trojan')
    case 'ransomware': return t('Ransomware')
    case 'adware': return t('Adware')
    case 'spyware': return t('Spyware')
    case 'virus': return t('Virus')
    case 'worm': return t('Worm')
    case 'miner': return t('Crypto miner')
    case 'banker': return t('Bank data stealer')
    case 'downloader': return t('Malware downloader')
    case 'dropper': return t('Malware installer')
    case 'hacktool': return t('Hacking tool')
    case 'phishing': return t('Phishing')
    case 'pua': return t('Unwanted program')
    default: return capitalize(category)
  }
}

// Under the answer: "Checked by 71 antivirus programs, 2 days ago"
export function verdictDetail(answer: Known) {
  if (verdict(answer) === 'none') return t('VirusTotal knows this file, but has no result for it')
  const when = checkedWhen(answer)
  if (verdict(answer) === 'bad') return when ? t('Checked {when}', { when }) : null
  return when ? `${checkedBy(answer)}, ${when}` : checkedBy(answer)
}

export const checkedBy = ({ total }: Known) => plural(total, 'Checked by {n} antivirus program', 'Checked by {n} antivirus programs')

export const uploadingText = (part: number) => t('Uploading · {percent}', { percent: percentText(Math.floor(part * 100)) })

// How it ended, in a few words. null: not yet.
export function outcome(view: View): { tone: Tone; title: string; threat?: string | null } | null {
  if (view.at === 'problem') return { tone: 'none', title: problemText(view.problem).title }
  if (view.at !== 'answer') return null
  const { answer } = view
  if (answer.kind === 'unknown') return { tone: 'none', title: t('Not known yet') }
  return { tone: verdict(answer), title: verdictTitle(answer), threat: threatText(answer) }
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
