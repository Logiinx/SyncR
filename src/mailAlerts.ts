import { useEffect, useState } from 'react'
import { t } from './i18n'
import { gmailApi, loadAccounts } from './gmail'
import { read, write } from './localState'
import { currentSealKey, openString, sealString } from './sealing'
import { senderAddress } from './safeSenders'
import { isPcApp } from './platform'
import { watchPhoneMail } from './phoneNotices'

// New emails for the pop-up (PC). The main window checks each Gmail account that's on every
// minute (useMailCheck) and keeps the cards to show in localStorage, which the pop-up window
// reads too (same origin) and follows through "storage" events.
// Only mail that's new since the account was first checked shows: unread mail already there
// then doesn't pop up. A card goes when its mail is read (here, in Gmail or on the phone), or
// with "Keep unread". A card opened to read the mail (MailReader.tsx) marks it read and stays
// until closed (Done, Mark as unread). A card that leaves its mail unread (Keep unread, Mark as
// unread, or faded by itself: Settings → Alerts → Emails) makes it "missed", for the Mail tab.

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

// mail-read: Mark as read · mail-close: the card goes, the mail stays as it is (Done after
// reading) · mail-delete: to Gmail's Trash · mail-archive: out of the inbox (only by dragging) ·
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
// A mailbox that changed without new mail in the list: Gmail may signal a new mail before its
// search (unread, Primary) shows it. Its history id stays where it was for HOLD_MS, so the
// checks after still look, and two more come soon (RECHECK_MS) instead of the next signal.
const HOLD_MS = 30_000
const RECHECK_MS = [5_000, 15_000]
const holding = new Map<string, number>() // per account: since when its history id is held
let rechecks: ReturnType<typeof setTimeout>[] = []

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
  if (checking) {
    again = true
    return
  }
  checking = true
  try {
    const accounts = loadAccounts().filter((a) => a.enabled && !a.expired)
    const seen = read<Record<string, string[]>>(SEEN_KEY, {})
    const history = read<Record<string, string>>(HISTORY_KEY, {})
    const checked = read<Record<string, number>>(CHECKED_KEY, {})
    // Cards of accounts that were removed, turned off or signed out go
    let alerts = loadMailAlerts().filter((alert) => accounts.some((a) => a.email === alert.account))
    let missed = loadMissed().filter((key) => accounts.some((a) => key.startsWith(`mail:${a.email}:`)))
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
        if (!changed) {
          history[email] = historyId
          continue
        }
        // Held: the same change seen again; the Mail tab reloaded for it already, and does once
        // more when the hold ends (or the new mail shows up)
        const held = holding.has(email)
        if (!held) anyChange = true
        const startedAt = Date.now()
        const list = await gmailApi(email, `messages?q=${encodeURIComponent(QUERY)}&maxResults=50`)
        const unread: { id: string; threadId: string }[] = list?.messages ?? []
        const unreadIds = new Set(unread.map((m) => m.id))
        const known = seen[email]
        const fresh = known ? unread.filter((m) => !known.includes(m.id)).slice(0, MAX_NEW) : [] // first check: none
        const since = checked[email] ? checked[email] - ARRIVAL_MARGIN_MS : 0
        const added = (await Promise.all(fresh.map((m) => fetchAlert(email, m.id)))).filter((a) => a.date > since)
        if (quiet.has(email)) missed = [...new Set([...added.map((alert) => alert.key), ...missed])]
        alerts = [
          ...(quiet.has(email) ? [] : added),
          // Read since (anywhere): its card goes, unless it's open to read
          ...alerts.filter((alert) => alert.account !== email || alert.opened || unreadIds.has(alert.id)),
        ]
        missed = missed.filter((key) => !key.startsWith(`mail:${email}:`) || unreadIds.has(key.split(':')[2]))
        seen[email] = [...new Set([...unreadIds, ...(known ?? [])])].slice(0, MAX_SEEN)
        if (known && fresh.length === 0 && Date.now() - (holding.get(email) ?? Date.now()) < HOLD_MS) {
          if (!held) {
            holding.set(email, Date.now())
            recheck = true
          }
        } else {
          anyChange = true
          holding.delete(email)
          history[email] = historyId
        }
        checked[email] = startedAt
      } catch (error) {
        console.error(error)
      }
    }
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
    saveMissed(missed)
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
    if (action === 'mail-read') await setUnread(alert, false)
    if (action === 'mail-unread') {
      await setUnread(alert, true)
      markMissed(key)
    }
    if (action === 'mail-delete') await changeMail(key, 'trash')
    if (action === 'mail-archive') await changeMail(key, 'archive')
  } catch (error) {
    // The mail is still unread in the inbox, its card gone: missed. Not one opened to read
    if (!alert.opened && !isGone(error)) markMissed(key)
    throw error
  }
}

const setUnread = (alert: MailAlert, unread: boolean) => changeMail(alert.key, unread ? 'unread' : 'read')

// A change to a mail from the pop-up or the Mail tab (key: "mail:<account>:<id>"). Its card
// and its "missed" mark go (Keep unread: only the mark). Delete = Gmail's Trash (30 days).
// If Gmail refuses, the mark comes back (not when the mail is gone).
export async function changeMail(key: string, change: 'read' | 'unread' | 'archive' | 'trash' | 'keep') {
  const wasMissed = loadMissed().includes(key)
  saveMissed(loadMissed().filter((k) => k !== key))
  if (change === 'keep') return
  if (loadMailAlerts().some((a) => a.key === key && !a.opened)) removeAlert(key)
  try {
    await sendChange(key, change)
  } catch (error) {
    if (wasMissed && !isGone(error)) markMissed(key)
    throw error
  }
}

const markMissed = (key: string) => saveMissed([...new Set([key, ...loadMissed()])])
const isGone = (error: unknown) => (error as { status?: number }).status === 404

async function sendChange(key: string, change: 'read' | 'unread' | 'archive' | 'trash') {
  const [, account, id] = key.split(':')
  if (change === 'trash') return void (await gmailApi(account, `messages/${id}/trash`, { method: 'POST' }))
  const labels =
    change === 'read' ? { removeLabelIds: ['UNREAD'] }
    : change === 'unread' ? { addLabelIds: ['UNREAD'] }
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

// The mail's text, read in the pop-up (MailReader.tsx): its HTML part, else its plain text
export async function fetchMailBody(alert: MailAlert): Promise<MailBody> {
  const message = await gmailApi(alert.account, `messages/${alert.id}?format=full`)
  const sender = senderAddress(
    (message.payload?.headers ?? []).find((h: { name: string }) => h.name.toLowerCase() === 'from')?.value ?? '',
  )
  const part = findPart(message.payload, 'text/html') ?? findPart(message.payload, 'text/plain')
  if (!part) {
    const files = attachedFiles(message.payload, '')
    return { html: `<p><i>${t('This email has no text.')}</i></p>`, plain: true, remoteImages: false, sender, files }
  }
  let data = part.body?.data
  if (!data && part.body?.attachmentId) {
    // A long text comes apart from the message, like an attachment
    data = (await gmailApi(alert.account, `messages/${alert.id}/attachments/${part.body.attachmentId}`)).data
  }
  const charset = /charset="?([^";\s]+)/i.exec(
    part.headers?.find((h) => h.name.toLowerCase() === 'content-type')?.value ?? '',
  )?.[1]
  const text = decodePart(data ?? '', charset)
  if (part.mimeType === 'text/html') {
    const html = await withInlineImages(alert, message.payload, text)
    const files = attachedFiles(message.payload, text)
    return { html, plain: false, remoteImages: REMOTE_IMAGE.test(html), sender, files }
  }
  const files = attachedFiles(message.payload, '')
  return { html: `<pre>${linkify(escapeHtml(text))}</pre>`, plain: true, remoteImages: false, sender, files }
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
  await Promise.all(
    [...wanted].map(async (label) => {
      const part = images.get(label)
      if (!part) return
      let data = part.body?.data
      if (!data && part.body?.attachmentId) {
        data = (await gmailApi(alert.account, `messages/${alert.id}/attachments/${part.body.attachmentId}`)).data
      }
      if (data) found.set(label, `data:${part.mimeType};base64,${data.replace(/-/g, '+').replace(/_/g, '/')}`)
    }),
  )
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

// Gmail gives each part as base64url bytes, in the mail's own character set
function decodePart(data: string, charset = 'utf-8') {
  const bytes = Uint8Array.from(atob(data.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0))
  try {
    return new TextDecoder(charset).decode(bytes)
  } catch {
    return new TextDecoder().decode(bytes) // a character set the browser doesn't know
  }
}

// An image from the web: <img src="https://…">, a CSS url(https://…), background="https://…"
const REMOTE_IMAGE = /<img[^>]+src\s*=\s*["']?https?:|url\(\s*["']?https?:|background\s*=\s*["']?https?:/i

const escapeHtml = (text: string) =>
  text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')

// Web addresses in a plain-text mail become links (after escaping, so no other HTML)
const linkify = (html: string) =>
  html.replace(/https?:\/\/(?:(?!&gt;|&quot;)[^\s<])+/g, (match) => {
    const url = match.replace(/[.,;:!?)\]']+$/, '') // a sentence's end isn't part of it
    return `<a href="${url}">${url}</a>${match.slice(url.length)}`
  })
