import { invoke } from '@tauri-apps/api/core'
import { isPcApp } from './platform'

// The PC's problem log: everything said with console.error and console.warn, and the errors nobody
// caught, in a small file on this PC (problem_log.rs writes it, and takes out what is private).
// Called first by each of SyncR's own pages: main.tsx, quickCard.tsx, virustotalWindow.tsx,
// widgetMenu.tsx.
// A failed request also says its site and how long it lasted (1 ms: the browser; 19 s: the network or the
// site), a failed command its name: whoever logs the error only passes it on, or as the `cause` of its own.
// Never a note's or an email's words in a console.error.

const A_MINUTE = 60 // more in one minute: left out, so an endless failure costs nothing
const STACK_LINES = 6

export function startProblemLog() {
  if (!isPcApp()) return
  watchRequests()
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

// ---------- What failed ----------

const AT_ONCE_MS = 50
const LATELY_MS = 10_000
const CLEAR_LENGTH = 12 // letters: a shorter reason inside another text may be there by chance

const about = new WeakMap<object, string>() // an error → "POST api.example.com, after 19 s"
let refusals: { reason: string; from: string; at: number }[] = [] // a command's reason is often only a text

function lasted(started: number) {
  const ms = performance.now() - started
  // Rounded, so the same failure again is only counted
  return ms < AT_ONCE_MS ? 'at once' : `after ${Number((ms / 1000).toPrecision(ms < 10_000 ? 1 : 2))} s` // i18n-ok: only logged
}

// From invoke.ts
export function commandFailed(command: string, reason: unknown, started: number) {
  const from = `${command}, ${lasted(started)}`
  if (typeof reason === 'object' && reason !== null) about.set(reason, from)
  else if (reason) refusals = [...refusals.slice(-9), { reason: String(reason), from, at: Date.now() }]
}

// The site a request goes to. None: SyncR's own files and commands, pictures in memory.
function siteOf(input: RequestInfo | URL) {
  try {
    const { protocol, host } = new URL(input instanceof Request ? input.url : input, location.href)
    return /^https?:$/.test(protocol) && host !== location.host && host !== 'ipc.localhost' ? host : null
  } catch {
    return null
  }
}

// Notes what each failed request was, also when its answer is cut halfway. It says nothing itself: many
// are cancelled on purpose, or tried again.
export function watchRequests() {
  const ask = window.fetch.bind(window)
  window.fetch = async (input, init) => {
    const site = siteOf(input)
    if (!site) return ask(input, init)
    const started = performance.now()
    const method = init?.method ?? (input instanceof Request ? input.method : 'GET')
    const failed = (error: unknown): never => {
      if (error instanceof Error) about.set(error, `${method} ${site}, ${lasted(started)}`)
      throw error
    }
    const answer = await ask(input, init).catch(failed)
    for (const read of ['arrayBuffer', 'blob', 'json', 'text'] as const) {
      const whole = answer[read].bind(answer) as () => Promise<never>
      answer[read] = () => whole().catch(failed)
    }
    return answer
  }
}

// ---------- In words ----------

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
export function inWords(said: unknown[]) {
  const text = said.filter((part, at) => at > 0 || typeof part !== 'string' || !/^(%[a-zA-Z]\s*)+$/.test(part)).map(words).join(' ')
  const refusal = refusals.findLast(
    ({ reason, at }) => Date.now() - at < LATELY_MS && (said.includes(reason) || (reason.length >= CLEAR_LENGTH && text.includes(reason))),
  )
  // On the first line, before where in the code
  return refusal ? text.replace(/$/m, () => ` (${refusal.from})`) : text
}

function words(part: unknown): string {
  if (part instanceof Error) {
    const { name, message, stack, cause } = part
    const { status, code } = part as { status?: unknown; code?: unknown }
    const from = about.get(part)
    const more = [status, code].filter((value) => typeof value === 'number' || typeof value === 'string').map((value) => ` (${value})`)
    // Its first lines repeat the message
    const where = (stack ?? '').split('\n').filter((line) => /^\s*at /.test(line)).slice(0, STACK_LINES)
    const why = cause === undefined ? [] : [`because of ${words(cause)}`] // i18n-ok
    return [`${name}: ${message}${more.join('')}${from ? ` (${from})` : ''}`, ...where, ...why].join('\n')
  }
  if (typeof part !== 'object' || part === null) return String(part)
  // Anything else can hold what you wrote: only what it's made of
  const { message } = part as { message?: unknown }
  const from = about.get(part)
  const said = typeof message === 'string' ? message : Array.isArray(part) ? `[${part.length}]` : `{${Object.keys(part).slice(0, 10).join(', ')}}`
  return from ? `${said} (${from})` : said
}
