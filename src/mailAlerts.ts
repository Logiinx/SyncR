import { useEffect, useState } from 'react'
import { t } from './i18n'
import { gmailApi, gmailDownload, loadAccounts } from './gmail'
import { read, write } from './localState'
import { mapLimited, MAX_PARALLEL } from './mapLimited'
import { currentSealKey, openString, sealString } from './sealing'
import { senderAddress } from './safeSenders'
import { isPcApp } from './platform'
import { moduleOn } from './modules'
import { clearGmailOnPhone, watchPhoneMail } from './phoneNotices'

// New emails for the pop-up (PC). The main window checks each Gmail account that's on every
// minute (useMailCheck) and keeps the cards to show in localStorage, which the pop-up window
// reads too (same origin) and follows through "storage" events.
// Only mail that's new since the account was first checked shows: unread mail already there
// then doesn't pop up. A card goes when its mail is read (here, in Gmail or on the phone), or
// with "Keep unread". A card opened to read the mail (MailReader.tsx) marks it read and stays
// until closed (Done, Mark as unread). Only Keep unread and Mark as unread leave a mail unread: Done
// and dragging a card aside always mark it read (user, 2027-01-02). One left unread (those two
// buttons, or faded by itself: Settings → Alerts → Emails) is "missed", for the Mail tab.

export interface MailAlert {
  key: string // "mail:<account>:<message id>"
  account: string // the Gmail address
  id: string // Gmail's message id
  threadId: string
  from: string // the sender's name (or address)
  subject: string
  snippet: string // the start of the text, from Gmail
  date: number // ms since epoch
  opened?: boolean // opened to read (marked read): stays until closed
}

// mail-read: Mark as read · mail-close: Done after reading (marks it read again, in case that
// failed when it was opened) · mail-delete: to Gmail's Trash · mail-archive: read and out of the
// inbox (only by dragging) ·
// mail-opened: opened to read (marks it read) · mail-unread: Mark as unread (the card goes,
// missed) · mail-keep: Keep unread (the card goes, missed) · mail-fade: faded by itself (missed)
export type MailAction = 'mail-read' | 'mail-close' | 'mail-delete' | 'mail-archive' | 'mail-opened' | 'mail-unread' | 'mail-keep' | 'mail-fade'

const ALERTS_KEY = 'syncr.gmail.alerts'
const SEEN_KEY = 'syncr.gmail.seen' // per account: message ids already known (never shown again)
const MISSED_KEY = 'syncr.gmail.missed' // keys of alerts that left their mail unread (until read anywhere)
const HISTORY_KEY = 'syncr.gmail.history' // per account: Gmail's history id at the last full check
const CHECKED_KEY = 'syncr.gmail.checked' // per account: when the unread list was last read (ms)
// A card only for mail that arrived since the last check (minus this): an older mail marked
// unread again in Gmail shows in the Mail tab only
const ARRIVAL_MARGIN_MS = 10 * 60_000
const CHECK_EVERY_MS = 60_000
export const QUERY = 'in:inbox is:unread category:primary'
const MAX_SEEN = 500 // per account; new mail always has a new id, so older ones can go
const MAX_NEW = 10 // cards added per check and account at most (e.g. after a long time off)

// The cards hold the user's words (sender, subject, first lines): on the PC they're stored
// sealed with the local database's key (sealing.ts), like the notes, as localStorage is plain
// files. Both windows have the key (the pop-up gets it from the main window, localDb.ts), and
// nothing reads or writes cards while SyncR is locked. Phone and browser: plain (no key there).
const SEALED_MARK = 'sealed:'

export function loadMailAlerts(): MailAlert[] {
  const stored = localStorage.getItem(ALERTS_KEY)
  if (!stored?.startsWith(SEALED_MARK)) return read<MailAlert[]>(ALERTS_KEY, [])
  try {
    return JSON.parse(openString(stored.slice(SEALED_MARK.length)))
  } catch (error) {
    console.error('Mail cards could not be opened', error)
    return []
  }
}

function writeMailAlerts(alerts: MailAlert[]) {
  if (!currentSealKey()) return write(ALERTS_KEY, alerts)
  try {
    localStorage.setItem(ALERTS_KEY, SEALED_MARK + sealString(JSON.stringify(alerts)))
  } catch (error) {
    console.error('Mail cards not saved', error) // storage full
  }
}

// Cards stored plain by a version before they were sealed: sealed at the first mail check
function sealOldMailAlerts() {
  const stored = localStorage.getItem(ALERTS_KEY)
  if (stored && !stored.startsWith(SEALED_MARK) && currentSealKey()) writeMailAlerts(loadMailAlerts())
}
export const loadMissed = () => read<string[]>(MISSED_KEY, [])

function saveMissed(keys: string[]) {
  if (JSON.stringify(keys) === JSON.stringify(loadMissed())) return
  write(MISSED_KEY, keys)
  window.dispatchEvent(new Event('mail-missed-change')) // this window; others get "storage"
}

// The missed emails' keys (Mail tab, its count in the sidebar), kept current
export function useMissed() {
  const [missed, setMissed] = useState(loadMissed)
  useEffect(() => {
    const refresh = () => setMissed(loadMissed())
    const onStorage = (e: StorageEvent) => e.key === MISSED_KEY && refresh()
    window.addEventListener('mail-missed-change', refresh)
    window.addEventListener('storage', onStorage)
    return () => {
      window.removeEventListener('mail-missed-change', refresh)
      window.removeEventListener('storage', onStorage)
    }
  }, [])
  return missed
}

function saveMailAlerts(alerts: MailAlert[]) {
  writeMailAlerts(alerts)
  window.dispatchEvent(new Event('mail-alerts-change')) // this window; others get "storage"
}

// The cards to show, newest first, kept current (also from the other window)
export function useMailAlerts() {
  const [alerts, setAlerts] = useState(loadMailAlerts)
  useEffect(() => {
    const refresh = () => setAlerts(loadMailAlerts())
    const onStorage = (e: StorageEvent) => e.key === ALERTS_KEY && refresh()
    window.addEventListener('mail-alerts-change', refresh)
    window.addEventListener('storage', onStorage)
    return () => {
      window.removeEventListener('mail-alerts-change', refresh)
      window.removeEventListener('storage', onStorage)
    }
  }, [])
  return alerts
}

// A removed account: its cards, known ids and missed marks go from this device right away
export function forgetAccountMail(email: string) {
  const prefix = `mail:${email}:`
  saveMailAlerts(loadMailAlerts().filter((alert) => alert.account !== email))
  const seen = read<Record<string, string[]>>(SEEN_KEY, {})
  delete seen[email]
  write(SEEN_KEY, seen)
  const history = read<Record<string, string>>(HISTORY_KEY, {})
  delete history[email]
  write(HISTORY_KEY, history)
  const checked = read<Record<string, number>>(CHECKED_KEY, {})
  delete checked[email]
  write(CHECKED_KEY, checked)
  saveMissed(loadMissed().filter((key) => !key.startsWith(prefix)))
}

// ---------- Checking ----------

let checking = false
let again = false // asked while checking (e.g. instant mail's signal): one more check after
// Cards closed during this run of SyncR: a check that started before keeps them out
const closed = new Set<string>()
// Goes up when Mail is turned on or off: a check that started before stops there
let turns = 0
// A mailbox that changed: Gmail may signal a new mail before its search (unread, Primary) shows
// it, also when it shows another one that came with it. Its history id stays where it was for
// HOLD_MS (again from each new mail), so the checks after still look, and two more come soon
// (RECHECK_MS) instead of the next signal.
const HOLD_MS = 30_000
const RECHECK_MS = [5_000, 15_000]
const holding = new Map<string, number>() // per account: since when its history id is held
let rechecks: ReturnType<typeof setTimeout>[] = []
// For the problem log: since when each account was checked without a long pause (the PC asleep, offline),
// and the last time. A mail that came in that time and was noticed this late says something is slow.
const PAUSE_MS = 90_000
const LATE_MS = 30_000
const steady = new Map<string, { since: number; last: number }>()

// Whether anything changed in the account's mailbox since the history id (new mail, mail read,
// moved…), and the id to remember now. Gmail's "history" costs less than listing the unread
// mail. Without an id, or one Gmail no longer knows (they last about a week): changed.
async function mailboxChange(email: string, since: string | undefined) {
  if (since) {
    try {
      const history = await gmailApi(email, `history?startHistoryId=${since}&maxResults=1`)
      return { changed: !!history.history?.length, historyId: history.historyId as string }
    } catch (error) {
      if ((error as { status?: number }).status !== 404) throw error
    }
  }
  // Taken before the list, so mail arriving in between shows as a change next time
  const profile = await gmailApi(email, 'profile')
  return { changed: true, historyId: profile.historyId as string }
}

// One check of all accounts: the unread list only for accounts whose mailbox changed. Errors
// (offline, Google down) leave that account as it was: the next check tries again.
export async function checkMail() {
  if (!moduleOn('mail')) return // turned off meanwhile: a planned re-check, a late signal
  if (checking) {
    again = true
    return
  }
  checking = true
  const turn = turns
  try {
    const accounts = loadAccounts().filter((a) => a.enabled && !a.expired)
    const seen = read<Record<string, string[]>>(SEEN_KEY, {})
    const history = read<Record<string, string>>(HISTORY_KEY, {})
    const checked = read<Record<string, number>>(CHECKED_KEY, {})
    // Cards of accounts that were removed, turned off or signed out go
    const alertsBefore = loadMailAlerts()
    const missedBefore = loadMissed()
    let alerts = alertsBefore.filter((alert) => accounts.some((a) => a.email === alert.account))
    let missed = missedBefore.filter((key) => accounts.some((a) => key.startsWith(`mail:${a.email}:`)))
    // Accounts whose alerts are off (Settings → Mail, the bell): their new mail counts as missed
    // right away instead of popping up. Cards already there go the same way (not one open to read)
    const quiet = new Set(accounts.filter((a) => a.alerts === false).map((a) => a.email))
    const hushed = alerts.filter((alert) => quiet.has(alert.account) && !alert.opened)
    alerts = alerts.filter((alert) => !hushed.includes(alert))
    missed = [...new Set([...hushed.map((alert) => alert.key), ...missed])]
    let anyChange = false
    let recheck = false
    for (const { email } of accounts) {
      try {
        const { changed, historyId } = await mailboxChange(email, history[email])
        const [now, before] = [Date.now(), steady.get(email)]
        const steadySince = before && now - before.last < PAUSE_MS ? before.since : now
        steady.set(email, { since: steadySince, last: now })
        if (!changed) {
          history[email] = historyId
          continue
        }
        const startedAt = Date.now()
        const list = await gmailApi(email, `messages?q=${encodeURIComponent(QUERY)}&maxResults=50`)
        const unread: { id: string; threadId: string }[] = list?.messages ?? []
        const unreadIds = new Set(unread.map((m) => m.id))
        const known = seen[email]
        const fresh = known ? unread.filter((m) => !known.includes(m.id)).slice(0, MAX_NEW) : [] // first check: none
        const since = checked[email] ? checked[email] - ARRIVAL_MARGIN_MS : 0
        const added = (await Promise.all(fresh.map((m) => fetchAlert(email, m.id)))).filter((a) => a.date > since)
        const late = added.filter((a) => a.date > steadySince).map((a) => Date.now() - a.date).filter((ms) => ms > LATE_MS)
        if (late.length) console.warn(`New mail noticed after ${Math.round(Math.max(...late) / 1000)} s`) // i18n-ok
        if (quiet.has(email)) missed = [...new Set([...added.map((alert) => alert.key), ...missed])]
        alerts = [
          ...(quiet.has(email) ? [] : added),
          // Read since (anywhere): its card goes, unless it's open to read
          ...alerts.filter((alert) => alert.account !== email || alert.opened || unreadIds.has(alert.id)),
        ]
        missed = missed.filter((key) => !key.startsWith(`mail:${email}:`) || unreadIds.has(key.split(':')[2]))
        seen[email] = [...new Set([...unreadIds, ...(known ?? [])])].slice(0, MAX_SEEN)
        // Held: the same change seen again; the Mail tab reloaded for it already, and does once
        // more when the hold ends (or a new mail shows up)
        const heldSince = holding.get(email)
        if (known && (fresh.length > 0 || heldSince === undefined)) {
          anyChange = true
          recheck = true
          holding.set(email, Date.now())
        } else if (!known || Date.now() - heldSince! >= HOLD_MS) {
          anyChange = true
          holding.delete(email)
          history[email] = historyId
        }
        checked[email] = startedAt
      } catch (error) {
        console.error(error)
      }
    }
    if (turn !== turns) return // Mail turned off (or off and on) meanwhile: nothing of it counts
    for (const email of Object.keys(seen)) {
      if (!loadAccounts().some((a) => a.email === email)) delete seen[email] // removed account
    }
    for (const email of Object.keys(history)) {
      if (!loadAccounts().some((a) => a.email === email)) delete history[email]
    }
    for (const email of Object.keys(checked)) {
      if (!loadAccounts().some((a) => a.email === email)) delete checked[email]
    }
    write(SEEN_KEY, seen)
    write(HISTORY_KEY, history)
    write(CHECKED_KEY, checked)
    // Gmail took seconds to answer: what was done meanwhile (a card's button, an email opened)
    // stays, only this check's own changes are made to it
    saveMissed(withChanges(missedBefore, missed, loadMissed(), (key) => key))
    alerts = withChanges(alertsBefore, alerts, loadMailAlerts(), (alert) => alert.key,
      (alert) => !!alert.opened && accounts.some((a) => a.email === alert.account)) // opened meanwhile: open to read
    alerts = alerts.filter((alert) => !closed.has(alert.key)).sort((a, b) => b.date - a.date)
    if (JSON.stringify(alerts) !== JSON.stringify(loadMailAlerts())) saveMailAlerts(alerts)
    if (anyChange) window.dispatchEvent(new Event('mailbox-change')) // the Mail tab reloads
    if (recheck) {
      rechecks.forEach(clearTimeout)
      rechecks = RECHECK_MS.map((ms) => setTimeout(() => void checkMail().catch((error) => console.error(error)), ms))
    }
  } finally {
    checking = false
    if (again) {
      again = false
      void checkMail()
    }
  }
}

// The list as it is now, with the changes made from `before` to `after`: what was added comes
// first, what was removed goes (unless `keep`)
function withChanges<T>(before: T[], after: T[], now: T[], keyOf: (item: T) => string, keep?: (item: T) => boolean) {
  const keys = (list: T[]) => new Set(list.map(keyOf))
  const [was, wanted, here] = [keys(before), keys(after), keys(now)]
  return [
    ...after.filter((item) => !was.has(keyOf(item)) && !here.has(keyOf(item))),
    ...now.filter((item) => !was.has(keyOf(item)) || wanted.has(keyOf(item)) || keep?.(item)),
  ]
}

// A card's content: sender, subject, start of the text (Gmail's "metadata": no body). Also
// the Mail tab's rows (mailbox.ts).
export async function fetchAlert(account: string, id: string): Promise<MailAlert> {
  return toAlert(account, id, await gmailApi(account, `messages/${id}${METADATA}`))
}

// The same with where it stands now, for one that isn't in the Mail tab's list (mailSearch.ts)
export type FoundMail = MailAlert & { unread: boolean; archived: boolean; trashed: boolean }
export async function fetchMail(account: string, id: string): Promise<FoundMail> {
  const message = await gmailApi(account, `messages/${encodeURIComponent(id)}${METADATA}`)
  const has = (label: string) => (message.labelIds ?? []).includes(label)
  return { ...toAlert(account, id, message), unread: has('UNREAD'), archived: !has('INBOX'), trashed: has('TRASH') }
}

// An email by its id alone, in whichever account has it ("Open the email", remindMe.ts). null: gone
// from Gmail, or in its Trash. Throws when an account couldn't answer (offline, signed out).
export async function findMail(id: string): Promise<FoundMail | null> {
  let failed: unknown
  for (const { email } of loadAccounts().filter((a) => a.enabled)) {
    try {
      const mail = await fetchMail(email, id)
      return mail.trashed ? null : mail
    } catch (error) {
      const status = (error as { status?: number }).status
      if (status !== 404 && status !== 400) failed ??= error // not this account's email: the next one
    }
  }
  if (failed) throw failed
  return null
}

const METADATA = '?format=metadata&metadataHeaders=From&metadataHeaders=Subject' // i18n-ok

function toAlert(account: string, id: string, message: any): MailAlert {
  const header = (name: string) =>
    (message.payload?.headers ?? []).find((h: { name: string }) => h.name.toLowerCase() === name.toLowerCase())?.value ?? ''
  return {
    key: `mail:${account}:${id}`,
    account,
    id,
    threadId: message.threadId,
    from: senderName(header('From')), // i18n-ok
    subject: header('Subject') || t('(no subject)'), // i18n-ok
    snippet: decodeEntities(message.snippet ?? ''),
    date: Number(message.internalDate) || Date.now(),
  }
}

// "Jane Doe <jane@example.com>" → Jane Doe; "<jane@example.com>" or a bare address → the address
function senderName(from: string) {
  const name = from.replace(/<[^>]*>/, '').replace(/"/g, '').trim()
  return name || from.replace(/[<>]/g, '').trim() || t('Unknown sender')
}

// Gmail's snippets come with HTML entities (&#39; &amp; …)
function decodeEntities(text: string) {
  return new DOMParser().parseFromString(text, 'text/html').documentElement.textContent ?? text
}

// Checks every minute while SyncR runs (PC; in the browser only while developing), and right
// away when accounts change (added, turned on).
// on: Mail not turned off (modules.ts)
export function useMailCheck(on: boolean) {
  useEffect(() => {
    if (!on || (!isPcApp() && !import.meta.env.DEV)) return
    sealOldMailAlerts()
    const run = () => void checkMail().catch((error) => console.error(error))
    run()
    const timer = setInterval(run, CHECK_EVERY_MS)
    window.addEventListener('gmail-change', run)
    // The phone's Gmail notifications for these addresses: no pop-up, and a check when they change
    const checkedEmails = () => loadAccounts().filter((a) => a.enabled && !a.expired).map((a) => a.email)
    const stopPhone = isPcApp() ? watchPhoneMail(checkedEmails, run) : undefined
    return () => {
      clearInterval(timer)
      window.removeEventListener('gmail-change', run)
      stopPhone?.()
    }
  }, [on])
}

// Mail turned off (Settings → Mail): its cards go from the pop-up. Back on: only emails arriving
// from then on pop up, not the ones that came while it was off (they're in the Mail tab).
export function mailTurned(on: boolean) {
  turns++
  rechecks.forEach(clearTimeout)
  holding.clear()
  if (!on) {
    saveMailAlerts([])
    return
  }
  const checked = read<Record<string, number>>(CHECKED_KEY, {})
  const now = Date.now()
  for (const { email } of loadAccounts()) checked[email] = now
  write(CHECKED_KEY, checked)
}

// ---------- Card buttons ----------

function removeAlert(key: string) {
  closed.add(key)
  saveMailAlerts(loadMailAlerts().filter((a) => a.key !== key))
}

// Runs a card's button (MailAction)
export async function runMailAction(key: string, action: MailAction) {
  const alert = loadMailAlerts().find((a) => a.key === key)
  if (!alert) return
  if (action === 'mail-opened') {
    saveMailAlerts(loadMailAlerts().map((a) => (a.key === key ? { ...a, opened: true } : a)))
    return setUnread(alert, false)
  }
  removeAlert(key) // right away; if Gmail refuses the change, see the end
  if (action === 'mail-fade' || action === 'mail-keep') markMissed(key)
  try {
    if (action === 'mail-read' || action === 'mail-close') await setUnread(alert, false)
    if (action === 'mail-unread') {
      await setUnread(alert, true)
      markMissed(key)
    }
    if (action === 'mail-delete') await changeMail(alert, 'trash')
    if (action === 'mail-archive') await changeMail(alert, 'archive-read')
  } catch (error) {
    // The mail is still unread in the inbox, its card gone: missed. Not one opened to read
    if (!alert.opened && !isGone(error)) markMissed(key)
    if (action === 'mail-close' && isGone(error)) return // deleted meanwhile: nothing to mark
    throw error
  }
}

const setUnread = (alert: MailAlert, unread: boolean) => changeMail(alert, unread ? 'unread' : 'read')

// A change to a mail from the pop-up or the Mail tab. Its card
// and its "missed" mark go (Keep unread: only the mark). Delete = Gmail's Trash (30 days).
// archive-read: archived from the pop-up, read too. If Gmail refuses, the mark comes back (not when
// the mail is gone). Taken by Gmail (but for unread): its notification on the phone goes.
type GmailChange = 'read' | 'unread' | 'archive' | 'archive-read' | 'trash'
export async function changeMail(mail: MailAlert, change: GmailChange | 'keep') {
  const { key } = mail
  const wasMissed = loadMissed().includes(key)
  saveMissed(loadMissed().filter((k) => k !== key))
  if (change === 'keep') return
  if (loadMailAlerts().some((a) => a.key === key && !a.opened)) removeAlert(key)
  try {
    await sendChange(key, change)
    if (change !== 'unread') clearGmailOnPhone(mail)
  } catch (error) {
    if (wasMissed && !isGone(error)) markMissed(key)
    throw error
  }
}

const markMissed = (key: string) => saveMissed([...new Set([key, ...loadMissed()])])
const isGone = (error: unknown) => (error as { status?: number }).status === 404

// One mail's changes go one after the other: opened (read) then marked unread at once, Gmail
// could take them the other way round and leave it read
const sending = new Map<string, Promise<void>>() // per mail: its last change on the way
function sendChange(key: string, change: GmailChange) {
  const before = sending.get(key) ?? Promise.resolve()
  const sent = before.catch(() => {}).then(() => postChange(key, change))
  sending.set(key, sent)
  const done = () => void (sending.get(key) === sent && sending.delete(key))
  sent.then(done, done)
  return sent
}

async function postChange(key: string, change: GmailChange) {
  const [, account, id] = key.split(':')
  if (change === 'trash') return void (await gmailApi(account, `messages/${id}/trash`, { method: 'POST' }))
  const labels =
    change === 'read' ? { removeLabelIds: ['UNREAD'] }
    : change === 'unread' ? { addLabelIds: ['UNREAD'] }
    : change === 'archive-read' ? { removeLabelIds: ['INBOX', 'UNREAD'] }
    : { removeLabelIds: ['INBOX'] } // archive: out of the inbox, kept in All Mail
  await gmailApi(account, `messages/${id}/modify`, { method: 'POST', body: JSON.stringify(labels) })
}

// The conversation in Gmail, signed in as the right account
export const gmailLink = (mail: MailAlert) =>
  `https://mail.google.com/mail/?authuser=${encodeURIComponent(mail.account)}#all/${mail.threadId}`

// ---------- Reading ----------

export interface MailBody {
  html: string // the mail as HTML (a plain-text mail: escaped, links made clickable)
  plain: boolean // it was plain text (shown in the app's colors; HTML mails on white)
  remoteImages: boolean // it loads images from the web (blocked until "Show images")
  sender: string // the sender's address (lower case, '' if unreadable): safe senders (safeSenders.ts)
  files: MailFile[] // attached files, not downloaded yet (mailFiles.ts)
}

// An attached file: downloaded only when opened or saved
export interface MailFile {
  name: string
  type: string // e.g. application/pdf
  size: number // bytes
  attachmentId?: string // downloaded apart from the message (most files)
  data?: string // or already in it (small ones), base64url
}

interface Part {
  mimeType?: string
  filename?: string
  headers?: { name: string; value: string }[]
  body?: { data?: string; attachmentId?: string; size?: number }
  parts?: Part[]
}

// The mail's text, read in the pop-up (MailReader.tsx): HTML if it has some, else its plain text
export async function fetchMailBody(alert: MailAlert): Promise<MailBody> {
  const message = await gmailApi(alert.account, `messages/${alert.id}?format=full`)
  const sender = senderAddress(
    (message.payload?.headers ?? []).find((h: { name: string }) => h.name.toLowerCase() === 'from')?.value ?? '',
  )
  const parts = textParts(message.payload)
  if (!parts.length) {
    const files = attachedFiles(message.payload, '')
    return { html: `<p><i>${t('This email has no text.')}</i></p>`, plain: true, remoteImages: false, sender, files }
  }
  const texts = await Promise.all(parts.map((part) => partText(alert, part)))
  const text = texts.map((words, i) => (isHtml(parts[i]) ? words : `<pre>${linkify(escapeHtml(words))}</pre>`)).join('\n')
  if (!parts.some(isHtml)) return { html: text, plain: true, remoteImages: false, sender, files: attachedFiles(message.payload, '') }
  const html = await withInlineImages(alert, message.payload, text)
  return { html, plain: false, remoteImages: REMOTE_IMAGE.test(html), sender, files: attachedFiles(message.payload, text) }
}

const isHtml = (part: Part) => part.mimeType === 'text/html'

// The parts that make the mail's text, in order. Most mails have one, but Apple Mail cuts the text
// in two around an attached file, and mailing lists add theirs at the end.
function textParts(payload: Part | undefined): Part[] {
  const collect = (part: Part): Part[] => {
    const type = part.mimeType ?? ''
    if (type === 'text/html' || type === 'text/plain') return part.filename ? [] : [part]
    if (type === 'message/rfc822') return [] // a whole other email inside (forwarded, returned)
    const lists = (part.parts ?? []).map(collect).filter((list) => list.length)
    // The same text in several versions: the HTML one
    if (type === 'multipart/alternative') return lists.find((list) => list.some(isHtml)) ?? lists[0] ?? []
    if (type === 'multipart/related') return lists[0] ?? [] // the text, then what it shows
    return lists.flat()
  }
  const found = payload ? collect(payload) : []
  if (!found.length) {
    const inside = findPart(payload, 'text/html') ?? findPart(payload, 'text/plain')
    return inside ? [inside] : []
  }
  // Plain text before the first HTML one: its other version, in mails that don't say so
  return found.slice(Math.max(0, found.findIndex(isHtml)))
}

async function partText(alert: MailAlert, part: Part) {
  const charset = /charset="?([^";\s]+)/i.exec(
    part.headers?.find((h) => h.name.toLowerCase() === 'content-type')?.value ?? '',
  )?.[1]
  const { data, attachmentId } = part.body ?? {}
  // A long text comes apart from the message, like an attachment, and as it was sent
  if (!data && attachmentId) return decodePart(await gmailDownload(alert.account, alert.id, attachmentId), charset)
  // One in the message, Gmail already turned into UTF-8 (seen by others, not in its guide), but
  // its label still names the first character set: that one only if it isn't UTF-8
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(partBytes(data ?? ''))
  } catch {
    return decodePart(data ?? '', charset)
  }
}

// The mail's files: every part with a file name, except pictures the text shows (cid:, see
// withInlineImages), in the mail's order
function attachedFiles(payload: Part | undefined, html: string): MailFile[] {
  const shown = cidLabels(html)
  const files: MailFile[] = []
  const collect = (part: Part | undefined) => {
    if (!part) return
    if (part.filename && (part.body?.attachmentId || part.body?.data)) {
      const id = part.headers?.find((h) => h.name.toLowerCase() === 'content-id')?.value
      const inText = part.mimeType?.startsWith('image/') &&
        ((id && shown.has(id.replace(/^<|>$/g, '').toLowerCase())) || shown.has(part.filename.toLowerCase()))
      if (!inText) {
        files.push({
          name: part.filename,
          type: part.mimeType ?? 'application/octet-stream',
          size: part.body?.size ?? 0,
          attachmentId: part.body?.attachmentId,
          data: part.body?.data,
        })
      }
    }
    part.parts?.forEach(collect)
  }
  collect(payload)
  return files
}

// The labels the text points to as "cid:label" (lower case)
const cidLabels = (html: string) =>
  new Set([...html.matchAll(/cid:([^"'\s)>]+)/gi)].map((m) => safeDecode(m[1]).toLowerCase()))

// The first part of this type that isn't an attached file (mails nest parts: alternatives,
// related images, attachments)
function findPart(part: Part | undefined, type: string): Part | undefined {
  if (!part) return undefined
  if (part.mimeType === type && !part.filename) return part
  for (const child of part.parts ?? []) {
    const found = findPart(child, type)
    if (found) return found
  }
  return undefined
}

// Images inside the text (logos, pasted pictures) come with the mail as parts with a label
// (Content-ID); the text points to them as "cid:label". They're put in as data: addresses,
// downloaded from Gmail (not from the sender: they can't tell the mail was opened). Pointers
// with no matching part stay hidden (MailReader.tsx).
async function withInlineImages(alert: MailAlert, payload: Part | undefined, html: string) {
  const wanted = cidLabels(html)
  if (!wanted.size) return html
  const images = new Map<string, Part>() // label (and file name, some mails point to it) → part
  const collect = (part: Part | undefined) => {
    if (!part) return
    if (part.mimeType?.startsWith('image/')) {
      const id = part.headers?.find((h) => h.name.toLowerCase() === 'content-id')?.value
      if (id) images.set(id.replace(/^<|>$/g, '').toLowerCase(), part)
      if (part.filename) images.set(part.filename.toLowerCase(), part)
    }
    part.parts?.forEach(collect)
  }
  collect(payload)
  const found = new Map<string, string>() // label → data: address
  await mapLimited([...wanted], MAX_PARALLEL, async (label) => {
    const part = images.get(label)
    if (!part) return
    let data = part.body?.data
    if (!data && part.body?.attachmentId) data = await gmailDownload(alert.account, alert.id, part.body.attachmentId)
    if (data) found.set(label, `data:${part.mimeType};base64,${data.replace(/-/g, '+').replace(/_/g, '/')}`)
  })
  return html.replace(/cid:([^"'\s)>]+)/gi, (match, label) => found.get(safeDecode(label).toLowerCase()) ?? match)
}

// A label written with %-escapes (some mails do), read as is if they're not valid
function safeDecode(text: string) {
  try {
    return decodeURIComponent(text)
  } catch {
    return text
  }
}

// Gmail gives each part as base64url bytes
const partBytes = (data: string) => Uint8Array.from(atob(data.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0))

function decodePart(data: string, charset = 'utf-8') {
  const bytes = partBytes(data)
  try {
    return new TextDecoder(charset).decode(bytes)
  } catch {
    return new TextDecoder().decode(bytes) // a character set the browser doesn't know
  }
}

// An image from the web: <img src="https://…"> (or srcset), a CSS url(https://…),
// background="https://…"; or the short form without https:
const REMOTE_IMAGE = /(?:<(?:img|source)[^>]+src(?:set)?\s*=|url\(|background\s*=)\s*["']?\s*(?:https?:)?\/\//i

const escapeHtml = (text: string) =>
  text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')

// Web addresses in a plain-text mail become links (after escaping, so no other HTML)
const linkify = (html: string) =>
  html.replace(/https?:\/\/(?:(?!&gt;|&quot;)[^\s<])+/g, (match) => {
    const url = match.replace(/[.,;:!?)\]']+$/, '') // a sentence's end isn't part of it
    return `<a href="${url}">${url}</a>${match.slice(url.length)}`
  })
