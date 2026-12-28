import { invoke } from '@tauri-apps/api/core'
import { isPcApp } from './platform'

// The PC's problem log: everything said with console.error and console.warn, and the errors nobody
// caught, in a small file on this PC (problem_log.rs writes it, and takes out what is private).
// Called first by each of SyncR's own pages: main.tsx, quickCard.tsx, virustotalWindow.tsx,
// widgetMenu.tsx.
// Never a note's or an email's words in a console.error.

const A_MINUTE = 60 // more in one minute: left out, so an endless failure costs nothing
const STACK_LINES = 6

export function startProblemLog() {
  if (!isPcApp()) return
  for (const level of ['error', 'warn'] as const) {
    const show = console[level]
    console[level] = (...said: unknown[]) => {
      show(...said)
      send(level === 'error', said)
    }
  }
  window.addEventListener('error', (event) => send(true, ['Not caught:', event.error ?? event.message])) // i18n-ok: only logged
  window.addEventListener('unhandledrejection', (event) => send(true, ['Not caught:', event.reason])) // i18n-ok
}

let minute = 0
let sent = 0

function send(error: boolean, said: unknown[]) {
  try {
    const now = Math.floor(Date.now() / 60_000)
    if (now !== minute) [minute, sent] = [now, 0]
    if (++sent > A_MINUTE) return
    const offline = navigator.onLine ? '' : 'offline · ' // i18n-ok: only logged
    // Not said on the console when it fails: it would come back here
    invoke('note_problem', { error, text: offline + inWords(said) }).catch(() => {})
  } catch {
    // the log never gets in the way
  }
}

// React's own message is a pattern ("%o\n\n%s…"): only what fills it says something
export const inWords = (said: unknown[]) =>
  said.filter((part, at) => at > 0 || typeof part !== 'string' || !/^(%[a-zA-Z]\s*)+$/.test(part)).map(words).join(' ')

function words(part: unknown): string {
  if (part instanceof Error) {
    const { name, message, stack, cause } = part
    const { status, code } = part as { status?: unknown; code?: unknown }
    const more = [status, code].filter((value) => typeof value === 'number' || typeof value === 'string').map((value) => ` (${value})`)
    // Its first lines repeat the message
    const where = (stack ?? '').split('\n').filter((line) => /^\s*at /.test(line)).slice(0, STACK_LINES)
    const why = cause === undefined ? [] : [`because of ${words(cause)}`] // i18n-ok
    return [`${name}: ${message}${more.join('')}`, ...where, ...why].join('\n')
  }
  if (typeof part !== 'object' || part === null) return String(part)
  // Anything else can hold what you wrote: only what it's made of
  const { message } = part as { message?: unknown }
  if (typeof message === 'string') return message
  return Array.isArray(part) ? `[${part.length}]` : `{${Object.keys(part).slice(0, 10).join(', ')}}`
}
