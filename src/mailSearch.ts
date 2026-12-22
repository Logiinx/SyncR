import { useEffect, useRef, useState } from 'react'
import { errorDetails, gmailApi, gmailErrorPasses, gmailErrorText } from './gmail'
import { fetchMail } from './mailAlerts'
import { mapLimited, MAX_PARALLEL, type MailboxError, type MailboxRow } from './mailbox'

// The Mail tab's search box: Gmail's own search (words, from:, has:attachment…), so archived and
// old mail too, in the accounts ticked there. Not in Spam or Trash (Gmail's rule), nor drafts.
// Newest first, a page per account at a time ("Show older results"). In memory only.

const PAGE = 25 // per account
const WAIT_MS = 500 // after the last letter typed
export const MIN_LETTERS = 2

// Where each account's search stands: its mails so far, and Gmail's mark for the next page
type Found = { email: string; rows: MailboxRow[]; next?: string; error?: MailboxError }

const gmailQuery = (text: string, unreadOnly: boolean) => `(${text}) -in:drafts${unreadOnly ? ' is:unread' : ''}` // i18n-ok

// Deleted between Gmail's list and this question: left out
const goneMail = (error: { status?: number }) => {
  if (error.status !== 404) throw error
  return null
}

// The next page of an account. stale: the search changed meanwhile, nothing more is asked.
async function nextPage(found: Found, query: string, stale: () => boolean): Promise<Found> {
  try {
    const page = found.next ? `&pageToken=${encodeURIComponent(found.next)}` : ''
    const list = await gmailApi(found.email, `messages?q=${encodeURIComponent(query)}&maxResults=${PAGE}${page}`)
    const ids: string[] = (list?.messages ?? []).map((m: { id: string }) => m.id)
    const rows = await mapLimited(ids, MAX_PARALLEL, async (id) => (stale() ? null : fetchMail(found.email, id).catch(goneMail)))
    return { email: found.email, rows: [...found.rows, ...rows.filter((row) => row !== null)], next: list?.nextPageToken }
  } catch (error) {
    console.error(error)
    return { ...found, error: { email: found.email, text: gmailErrorText(error), details: errorDetails(error), retry: gmailErrorPasses(error) } }
  }
}

// All accounts' mails in one list, newest first. An account with older pages left may hold mails
// between the others' last ones: what's older than its last mail waits for its next page, or
// "Show older results" would slip mails in the middle of the list.
export function mergeFound(found: Pick<Found, 'rows' | 'next'>[]) {
  const from = Math.max(0, ...found.filter((f) => f.next && f.rows.length).map((f) => f.rows[f.rows.length - 1].date))
  return found.flatMap((f) => f.rows).filter((row) => row.date >= from).sort((a, b) => b.date - a.date)
}

export type MailChange = 'read' | 'unread' | 'archive' | 'trash'

// text: what's in the box. results: null while nothing is searched, or until the first answer
export function useMailSearch(text: string, accounts: string[], unreadOnly: boolean) {
  const wanted = text.trim()
  const active = wanted.length >= MIN_LETTERS
  const [found, setFound] = useState<Found[] | null>(null)
  const [searching, setSearching] = useState(false)
  const [shownRun, setShownRun] = useState(0) // changes with each new list (not with more of it)
  const run = useRef(0) // the latest search: an older one's answer is dropped
  const timer = useRef<number | undefined>(undefined)
  const accountKey = accounts.join()

  async function search() {
    window.clearTimeout(timer.current)
    const mine = ++run.current
    setSearching(true)
    const query = gmailQuery(wanted, unreadOnly)
    const pages = await Promise.all(accounts.map((email) => nextPage({ email, rows: [] }, query, () => mine !== run.current)))
    if (mine !== run.current) return
    setFound(pages)
    setShownRun(mine)
    setSearching(false)
  }

  async function more() {
    if (!found || searching) return
    const mine = ++run.current
    setSearching(true)
    const query = gmailQuery(wanted, unreadOnly)
    const pages = await Promise.all(found.map((f) => (f.next ? nextPage({ ...f, error: undefined }, query, () => mine !== run.current) : f)))
    if (mine !== run.current) return
    // Changes made to the mails meanwhile (changed below) are kept
    setFound((now) => pages.map((page, i) => ({ ...page, rows: [...(now?.[i]?.rows ?? []), ...page.rows.slice(found[i].rows.length)] })))
    setSearching(false)
  }

  useEffect(() => {
    run.current++
    window.clearTimeout(timer.current)
    if (!active) {
      setFound(null)
      setSearching(false)
      return
    }
    setSearching(true)
    timer.current = window.setTimeout(search, WAIT_MS)
    return () => {
      run.current++
      window.clearTimeout(timer.current)
    }
  }, [wanted, accountKey, unreadOnly]) // eslint-disable-line react-hooks/exhaustive-deps

  // A mail changed from the tab, once Gmail took it: the list isn't asked again
  function changed(key: string, what: MailChange) {
    const change = (row: MailboxRow): MailboxRow[] =>
      row.key !== key ? [row]
      : what === 'trash' ? []
      : [what === 'archive' ? { ...row, archived: true } : { ...row, unread: what === 'unread' }]
    setFound((now) => now && now.map((f) => ({ ...f, rows: f.rows.flatMap(change) })))
  }

  return {
    results: active && found ? mergeFound(found) : null,
    errors: active ? (found ?? []).flatMap((f) => f.error ?? []) : [],
    hasMore: !!found?.some((f) => f.next),
    searching,
    shownRun,
    searchNow: () => {
      if (active) void search()
    },
    more,
    changed,
  }
}
