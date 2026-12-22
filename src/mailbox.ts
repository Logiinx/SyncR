import { useEffect, useSyncExternalStore } from 'react'
import { errorDetails, gmailApi, gmailErrorPasses, gmailErrorText, loadAccounts } from './gmail'
import { showError } from './hiccups'
import { fetchAlert, QUERY, type MailAlert } from './mailAlerts'
import { isPcApp } from './platform'

// The Mail tab's list (MailView.tsx): the last 50 mails in Primary of each Gmail account that's
// on, read or not, plus any older unread ones; newest first, live from Gmail. The tab then shows
// the newest 50 of the accounts ticked there (newestMails), so switching needs no load. Kept in
// memory while SyncR runs (never saved), so the tab opens at once: loaded a few seconds after
// start (startMailbox), again when the tab opens (in the background, the old list stays shown),
// with its refresh button, whenever the minute check or instant mail sees a change in a mailbox
// (mailbox-change: new mail, mail read or marked unread in Gmail…), and after a load that
// failed for a passing reason (RETRY_MS).

export const MAIL_TAB = 'mail' // its id among the open tabs (like GAMES_TAB)

// Opens an email in the Mail tab: MailView.tsx takes it when it opens, or right away if it's open
let mailToShow: MailboxRow | null = null
export function openMail(mail: MailboxRow) {
  mailToShow = mail
  window.dispatchEvent(new CustomEvent('open-note', { detail: { id: MAIL_TAB } }))
  window.dispatchEvent(new Event('show-mail'))
}
export function takeMailToShow() {
  const mail = mailToShow
  mailToShow = null
  return mail
}

const RECENT = 'in:inbox category:primary' // QUERY without is:unread
const MAX_ROWS = 50
// After a failed load (e.g. right at start, before the network or the proxy answers): tried
// again by itself, soon at first, then every minute, and as soon as the PC is back online
const RETRY_MS = [5000, 15_000, 60_000]

export type MailboxRow = MailAlert & { unread: boolean; archived?: boolean } // archived: a search result (mailSearch.ts)
// An account whose mail couldn't load: what went wrong in plain words, Gmail's own words, and
// whether trying again can help (a signed-out account stays listed until it signs in again)
export type MailboxError = { email: string; text: string; details: string; retry: boolean }

// Gmail refuses an account's requests when too many run at once (it fails the load, e.g. at
// start, when the minute check's mailbox-change starts a second load during the first one)
export const MAX_PARALLEL = 10

// A mail's sender, subject… never change: fetched once. The request itself is kept, so
// overlapping loads share it; a failed one is dropped (asked again next time). Only the KEEP
// most recently listed are kept (the PC app runs for weeks): every load lists its mails again,
// so only mails that left the list go; one back later is asked again.
const KEEP = 500
const cache = new Map<string, Promise<MailAlert>>() // the most recently listed last

function cachedAlert(email: string, id: string) {
  const key = `mail:${email}:${id}`
  let alert = cache.get(key)
  if (alert) cache.delete(key) // set again below: now the most recent
  else {
    const loading = fetchAlert(email, id)
    loading.catch(() => cache.get(key) === loading && cache.delete(key))
    alert = loading
  }
  cache.set(key, alert)
  if (cache.size > KEEP) cache.delete(cache.keys().next().value!)
  return alert
}

// Like Promise.all(items.map(fn)), with at most `limit` running at a time
export async function mapLimited<T, R>(items: T[], limit: number, fn: (item: T) => Promise<R>) {
  const results: R[] = []
  let next = 0
  const worker = async () => {
    while (next < items.length) {
      const i = next++
      results[i] = await fn(items[i])
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker))
  return results
}

async function listIds(email: string, query: string): Promise<string[]> {
  const list = await gmailApi(email, `messages?q=${encodeURIComponent(query)}&maxResults=${MAX_ROWS}`)
  return (list?.messages ?? []).map((m: { id: string }) => m.id)
}

async function loadInbox() {
  const rows: MailboxRow[] = []
  const errors: MailboxError[] = []
  for (const { email, expired } of loadAccounts().filter((a) => a.enabled)) {
    if (expired) {
      const error = { signedOut: true }
      errors.push({ email, text: gmailErrorText(error), details: '', retry: gmailErrorPasses(error) })
      continue
    }
    try {
      const [recent, unread] = await Promise.all([listIds(email, RECENT), listIds(email, QUERY)])
      const unreadIds = new Set(unread)
      rows.push(
        ...(await mapLimited([...new Set([...recent, ...unread])], MAX_PARALLEL, async (id) => ({
          ...(await cachedAlert(email, id)),
          unread: unreadIds.has(id),
        }))),
      )
    } catch (error) {
      console.error(error)
      errors.push({ email, text: gmailErrorText(error), details: errorDetails(error), retry: gmailErrorPasses(error) })
    }
  }
  rows.sort((a, b) => b.date - a.date)
  return { rows, errors }
}

// What the tab shows of a newest-first list: the newest 50, plus any older unread ones
export const newestMails = (rows: MailboxRow[]) => rows.filter((row, i) => i < MAX_ROWS || row.unread)

type Mailbox = {
  rows: MailboxRow[] | null // null: first load
  errors: MailboxError[]
  loading: boolean
  loadedFrom: number // when the shown list's load started (ms)
}
let mailbox: Mailbox = { rows: null, errors: [], loading: false, loadedFrom: 0 }
const listeners = new Set<() => void>()
const setMailbox = (change: Partial<Mailbox>) => {
  mailbox = { ...mailbox, ...change }
  listeners.forEach((listener) => listener())
}

// Loads can overlap (refresh button, a change in Gmail): only the last one started is shown
let lastLoad = 0
let retryTimer: number | undefined
let retryCount = 0
// Accounts whose last load failed for a passing reason: their next failure shows (hiccups.ts)
let failedBefore = new Set<string>()
export async function refreshMailbox() {
  const load = ++lastLoad
  clearTimeout(retryTimer)
  const startedAt = Date.now()
  setMailbox({ loading: true })
  const result = await loadInbox()
  if (load !== lastLoad) return
  const errors = result.errors.filter((error) => showError(error.retry, failedBefore.has(error.email)))
  // A hidden failure keeps that account's mails from the last load, so the list doesn't look emptied
  const hidden = new Set(result.errors.filter((error) => !errors.includes(error)).map((error) => error.email))
  const kept = (mailbox.rows ?? []).filter((row) => hidden.has(row.account))
  const rows = kept.length ? [...result.rows, ...kept].sort((a, b) => b.date - a.date) : result.rows
  failedBefore = new Set(result.errors.filter((error) => error.retry).map((error) => error.email))
  setMailbox({ rows: hidden.size && !mailbox.rows && !rows.length ? null : rows, errors, loadedFrom: startedAt, loading: false })
  if (!result.errors.some((error) => error.retry)) retryCount = 0
  else retryTimer = window.setTimeout(refreshMailbox, RETRY_MS[Math.min(retryCount++, RETRY_MS.length - 1)])
}

// Started once by the app (PC; in the browser only while developing): the first load waits a
// few seconds (the minute check also asks Gmail right at start), then follows every change.
// The returned function stops it (Mail turned off, modules.ts).
const FIRST_LOAD_AFTER = 5000
const EVENTS = ['mailbox-change', 'gmail-change', 'online']
let started = false
export function startMailbox() {
  if (started || (!isPcApp() && !import.meta.env.DEV)) return
  started = true
  const first = window.setTimeout(() => !mailbox.loading && !mailbox.rows && refreshMailbox(), FIRST_LOAD_AFTER)
  for (const event of EVENTS) window.addEventListener(event, refreshMailbox)
  return () => {
    started = false
    window.clearTimeout(first)
    window.clearTimeout(retryTimer)
    for (const event of EVENTS) window.removeEventListener(event, refreshMailbox)
  }
}

export function useMailbox() {
  const shown = useSyncExternalStore(
    (listener) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    () => mailbox,
  )
  // Opening the tab: a fresh list in the background (unless one is loading already)
  useEffect(() => {
    if (!mailbox.loading) refreshMailbox()
  }, [])
  return { ...shown, refresh: refreshMailbox }
}
