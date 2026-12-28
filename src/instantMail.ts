import { useEffect, useState } from 'react'
import { t } from './i18n'
import { gmailApi, googleApi, loadAccounts } from './gmail'
import { read, write } from './localState'
import { checkMail } from './mailAlerts'
import { isPcApp } from './platform'

// Instant mail (PC): Gmail sends a signal to a Google Cloud Pub/Sub queue (topic TOPIC in the
// user's own project) whenever an inbox changes ("watch", per account, renewed daily: it ends
// after 7 days). SyncR's main window collects the signals (SUBSCRIPTION) with the one Gmail
// account signed in with the Pub/Sub permission (the project's owner), and checks the mail
// right away. No server of SyncR's own, no open connection: it asks the queue again and again.
// The minute check (mailAlerts.ts) carries on as a safety net. Set up: Settings → Gmail.

const TOPIC = 'syncr-gmail'
const SUBSCRIPTION = 'syncr-gmail-sub' // the topic's default subscription
const SETTING_KEY = 'syncr.gmail.instant' // per PC: the project ID
const WATCHED_KEY = 'syncr.gmail.watched' // per account: when its watch was renewed, for which project
const RENEW_MS = 24 * 3600_000
const PULL_TIMEOUT_MS = 120_000 // Pub/Sub may wait a while for a signal before answering
const SHORT_PULL_MS = 5_000 // an empty answer faster than this: wait a moment before asking again
const RETRY_MS = 60_000 // after an error (offline, setup not finished)
// No answer, or cut while waiting (often, though the internet works): asked again this soon, and only
// said once these failed too (as in hiccups.ts). A minute's wait would make new mail late.
const QUICK_RETRIES_MS = [1_000, 5_000]
const LATE_MS = 10_000 // a signal slower than this goes in the problem log
const RETRY_WATCH_MS = 15 * 60_000 // one account's watch failed: not asked again every round

export const loadProjectId = () => read<{ projectId: string }>(SETTING_KEY, { projectId: '' }).projectId

export function saveProjectId(projectId: string) {
  write(SETTING_KEY, { projectId })
  window.dispatchEvent(new Event('instant-mail-change'))
}

// ---------- Status (Settings → Gmail) ----------

export type InstantStatus = { ok: boolean; text: string }
let status: InstantStatus = { ok: false, text: '' }

function setStatus(next: InstantStatus) {
  if (next.ok === status.ok && next.text === status.text) return
  // The problem log (problemLog.ts) says when it stops, why, and when it's back; not each normal start
  if (next.text && !(next.ok && !status.text)) console.warn('Instant mail:', next.text) // i18n-ok
  status = next
  window.dispatchEvent(new Event('instant-mail-status'))
}

// Signals are coming in right now (also used for instant updates: updateSignal.ts)
export const instantOn = () => status.ok

export function useInstantStatus() {
  const [current, setCurrent] = useState(status)
  useEffect(() => {
    const refresh = () => setCurrent(status)
    window.addEventListener('instant-mail-status', refresh)
    return () => window.removeEventListener('instant-mail-status', refresh)
  }, [])
  return current
}

// ---------- Watch ----------

const failedWatches = new Map<string, number>() // per account: when its watch last failed

// Renews the watch of each account that's on, once a day (or when the project changed). An
// account whose watch fails doesn't stop the others: it's tried again after RETRY_WATCH_MS
// (its mail still comes with the minute check). Returns the accounts without a watch.
async function renewWatches(projectId: string) {
  const watched = read<Record<string, { at: number; project: string }>>(WATCHED_KEY, {})
  const accounts = loadAccounts().filter((a) => a.enabled && !a.expired)
  const failing: string[] = []
  for (const { email } of accounts) {
    const last = watched[email]
    if (last && last.project === projectId && Date.now() - last.at < RENEW_MS) continue
    if (Date.now() - (failedWatches.get(email) ?? 0) < RETRY_WATCH_MS) {
      failing.push(email)
      continue
    }
    try {
      await gmailApi(email, 'watch', {
        method: 'POST',
        body: JSON.stringify({ topicName: `projects/${projectId}/topics/${TOPIC}`, labelIds: ['INBOX'] }),
      })
      watched[email] = { at: Date.now(), project: projectId }
      failedWatches.delete(email)
    } catch (error) {
      console.error(`Gmail watch for ${email} failed`, error)
      failedWatches.set(email, Date.now())
      failing.push(email)
    }
  }
  for (const email of Object.keys(watched)) {
    if (!accounts.some((a) => a.email === email)) delete watched[email] // off or removed: renewed when back
  }
  write(WATCHED_KEY, watched)
  return failing
}

// ---------- Collecting the signals ----------

let wake: (() => void) | null = null // ends the current wait early (settings changed)

function pause(ms: number) {
  return new Promise<void>((resolve) => {
    const timer = window.setTimeout(done, ms)
    function done() {
      window.clearTimeout(timer)
      wake = null
      resolve()
    }
    wake = done
  })
}

type Received = { ackId: string; message?: { data?: string; attributes?: Record<string, string>; publishTime?: string } }

// The queue also gets "a new version is out" notes from the release (update-signal.yml, with
// the attribute syncr=update and the version as data): those go to UpdateButton.tsx, not to
// the mail check.
export function sortSignals(received: Received[]) {
  let mail = false
  const versions: string[] = []
  for (const { message } of received) {
    if (message?.attributes?.syncr !== 'update') mail = true
    else versions.push(readVersion(message.data))
  }
  return { mail, versions }
}

// For the problem log: how long the slowest signal took to come (ms), of those sent while SyncR was
// already waiting for them. The others waited in the queue for the PC to wake up, or SyncR to start.
export function signalDelay(received: Received[], waitingSince: number, now: number) {
  const sent = received.map(({ message }) => Date.parse(message?.publishTime ?? '')).filter((at) => at >= waitingSince)
  return sent.length ? now - Math.min(...sent) : 0
}

function readVersion(data: string | undefined) {
  try {
    return data ? atob(data).trim() : ''
  } catch {
    return '' // not base64: still a signal, just without its version
  }
}

// One round: renew the watches if due, ask the queue, check the mail if a signal came.
// Returns how long to wait before the next round. running: false once Mail is turned off, which
// can happen while the queue waits: its signals stay there, for when Mail is back on.
async function round(running: () => boolean): Promise<number> {
  const projectId = loadProjectId()
  const collector = loadAccounts().find((a) => a.pubsub && !a.expired)
  if (!projectId) {
    setStatus({ ok: false, text: t('Instant mail: off (no project ID) · checking every minute') })
    return RETRY_MS
  }
  if (!collector) {
    setStatus({ ok: false, text: t('Instant mail: needs a sign-in with the Pub/Sub permission (button above)') })
    return RETRY_MS
  }
  const failing = await renewWatches(projectId)
  const subscription = `https://pubsub.googleapis.com/v1/projects/${projectId}/subscriptions/${SUBSCRIPTION}`
  const startedAt = Date.now()
  const answer = await googleApi(
    collector.email,
    `${subscription}:pull`, // i18n-ok
    { method: 'POST', body: JSON.stringify({ maxMessages: 20 }) },
    { name: 'Pub/Sub pull', timeoutMs: PULL_TIMEOUT_MS },
  )
  if (!running()) return 0
  const notFor = failing.length ? t(' · not for {emails} (checked every minute)', { emails: failing.join(', ') }) : ''
  setStatus({ ok: true, text: t('Instant mail: on (via {email})', { email: collector.email }) + notFor })
  const received: Received[] = answer?.receivedMessages ?? []
  const ackIds = received.map((m) => m.ackId)
  if (ackIds.length > 0) {
    const late = signalDelay(received, startedAt, Date.now())
    if (late > LATE_MS) console.warn(`Instant mail: a signal came after ${Math.round(late / 1000)} s`) // i18n-ok
    const { mail, versions } = sortSignals(received)
    for (const version of versions) window.dispatchEvent(new CustomEvent('update-signal', { detail: version }))
    // Which account changed doesn't matter: the check asks every account what changed (cheap)
    if (mail) await checkMail()
    await googleApi(
      collector.email,
      `${subscription}:acknowledge`, // i18n-ok
      { method: 'POST', body: JSON.stringify({ ackIds }) },
      { name: 'Pub/Sub acknowledge' },
    )
    return 0
  }
  return Date.now() - startedAt < SHORT_PULL_MS ? SHORT_PULL_MS : 0
}

// Collects until the returned function stops it
export function startInstantMail() {
  let running = true
  // A change (project ID typed, account added or turned on): try again soon, once typing stops
  let restartTimer = 0
  const restart = () => {
    window.clearTimeout(restartTimer)
    restartTimer = window.setTimeout(() => wake?.(), 1500)
  }
  window.addEventListener('instant-mail-change', restart)
  window.addEventListener('gmail-change', restart)
  ;(async () => {
    let cuts = 0 // in a row
    while (running) {
      let wait: number
      try {
        wait = await round(() => running)
        cuts = 0
      } catch (error) {
        if (!running) return
        const cut = !!(error as { offline?: boolean } | null)?.offline
        if (cut && cuts < QUICK_RETRIES_MS.length) {
          console.warn('Instant mail: cut, asking again', error) // i18n-ok
          await pause(QUICK_RETRIES_MS[cuts++])
          continue
        }
        const reason = error instanceof Error ? error.message : String(error)
        setStatus({ ok: false, text: t('Instant mail: not working ({reason}) · checking every minute', { reason }) })
        wait = RETRY_MS
      }
      if (running && wait > 0) await pause(wait)
    }
  })()
  return () => {
    running = false
    setStatus({ ok: false, text: '' }) // updates too no longer count on the queue (updateSignal.ts)
    window.clearTimeout(restartTimer)
    wake?.()
    window.removeEventListener('instant-mail-change', restart)
    window.removeEventListener('gmail-change', restart)
  }
}

// Runs while the main window is open (PC only: two collectors would take each other's
// signals, so not in the browser, even while developing). on: Mail not turned off (modules.ts).
export function useInstantMail(on: boolean) {
  useEffect(() => (on && isPcApp() ? startInstantMail() : undefined), [on])
}
