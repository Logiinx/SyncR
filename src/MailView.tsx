import { useEffect, useRef, useState } from 'react'
import { plural, t } from './i18n'
import { Archive, BellOff, BellPlus, ExternalLink, Mail, MailOpen, RefreshCw, Search, Trash2, X } from 'lucide-react'
import { useListItems, usePage } from './animations'
import AllDone from './AllDone'
import ContextMenu from './ContextMenu'
import { errorDetails, gmailErrorText, useGmailAccounts } from './gmail'
import ErrorBox from './ErrorBox'
import { openLink } from './links'
import { openSettings } from './openSettings'
import { accountColor } from './MailCards'
import { DragRow } from './MailDrag'
import MailReader from './MailReader'
import { changeMail, gmailLink, useMissed, type MailAlert } from './mailAlerts'
import { newestMails, takeMailToShow, useMailbox, type MailboxRow } from './mailbox'
import { useMailSearch } from './mailSearch'
import { useLocalState } from './localState'
import { remindMail } from './remindMe'
import { formatDue } from './reminders'
import Spinner from './Spinner'
import UndoMessage, { UNDO_MS } from './UndoMessage'

// A change made in the Mail tab; doneAt: when Gmail took it (ms)
type LocalChange = { what: 'read' | 'unread' | 'archived' | 'gone'; doneAt?: number }

// The Mail tab (PC): the last mails in Primary of all Gmail accounts, read or not (mailbox.ts),
// laid out like the Reminders tab; unread ones in bold, "Unread only" hides the others. With 2+
// accounts on, one box per account picks whose mail shows (at least one stays ticked); it only
// changes this list, not the alerts or the Missed count on the tab.
// "Missed" on top: unread emails whose pop-up faded by itself; then the others. A click reads
// the mail here, in the pop-up's reader (MailReader.tsx), and marks it read; ‹ Back, ✕, Done or
// Escape return to the list. Right-click (sender and subject on top): Mark as read / unread,
// Remove from Missed, Archive, Open in Gmail, Delete (to Gmail's Trash, without asking).
// Dragged left or right: the actions chosen in Settings → Alerts (MailDrag.tsx).
// The search box (mailSearch.ts): Gmail's own search, in the ticked accounts; its results take the
// list's place, same rows and actions, until the box is empty (✕, Escape).
// A change Gmail refused: the mail is back as it was, a line at the bottom says why.
function MailView() {
  const pageRef = useRef<HTMLElement>(null)
  const listRef = useRef<HTMLDivElement>(null)
  usePage(pageRef)
  const accounts = useGmailAccounts()
  const missed = useMissed()
  const { rows, errors: allErrors, loading, loadedFrom, refresh } = useMailbox()
  const [unreadOnly, setUnreadOnly] = useLocalState('syncr.mail.unreadOnly', false)
  // Unticked accounts are the ones stored, so a new account starts ticked. If every one is
  // unticked (the only ticked one was turned off in Settings), all show.
  const [hiddenAccounts, setHiddenAccounts] = useLocalState<string[]>('syncr.mail.hiddenAccounts', [])
  const accountsOn = accounts.filter((a) => a.enabled).map((a) => a.email)
  const ticked = accountsOn.filter((email) => !hiddenAccounts.includes(email))
  const shownAccounts = ticked.length > 0 ? ticked : accountsOn
  const errors = allErrors.filter((error) => shownAccounts.includes(error.email))
  const [searchText, setSearchText] = useState('')
  const search = useMailSearch(searchText, shownAccounts, unreadOnly)
  const { results } = search
  // Switching filter or search changes the list all at once: no item animations
  const listShown = results ? `search-${search.shownRun}` : 'inbox'
  useListItems(listRef, `${unreadOnly}-${shownAccounts.join()}-${listShown}`)
  useEffect(() => {
    if (pageRef.current) pageRef.current.scrollTop = 0
  }, [listShown])
  // Changed here (marked read / unread, archived or deleted: "gone"), shown right away. Kept
  // until a list whose load started after Gmail took the change (one already loading still
  // has the old state); dropped at once if Gmail refused it (the list's state is the real one).
  const [changes, setChanges] = useState<Map<string, LocalChange>>(new Map())
  const [menu, setMenu] = useState<{ mail: MailboxRow; x: number; y: number } | null>(null)
  const [reading, setReading] = useState<MailAlert | null>(null)
  const [failed, setFailed] = useState<{ text: string; details: string } | null>(null)

  useEffect(() => {
    if (!failed) return
    const timer = window.setTimeout(() => setFailed(null), UNDO_MS)
    return () => window.clearTimeout(timer)
  }, [failed])

  useEffect(() => {
    setChanges((map) => new Map([...map].filter(([, change]) => change.doneAt === undefined || change.doneAt > loadedFrom)))
  }, [rows, loadedFrom])

  useEffect(() => {
    if (!reading) return
    const onKey = (e: KeyboardEvent) => {
      // A picture's menu, or a window over the mail (Settings): Escape closes only that
      const inWindow = e.target instanceof Element && e.target.closest('[role=dialog]')
      if (e.key === 'Escape' && !inWindow && !document.querySelector('.context-menu')) setReading(null)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [reading])

  const isUnread = (mail: MailboxRow) => {
    const local = changes.get(mail.key)?.what
    if (local === 'read' || local === 'unread') return local === 'unread'
    // A search result that's in the inbox too: the inbox follows what's read elsewhere
    return (results && rows?.find((row) => row.key === mail.key) || mail).unread
  }
  const leftInbox = (mail: MailboxRow) => ['gone', 'archived'].includes(changes.get(mail.key)?.what ?? '')
  const shown = newestMails((rows ?? []).filter((mail) => shownAccounts.includes(mail.account))).filter(
    (mail) => !leftInbox(mail),
  )
  const missedRows = shown.filter((mail) => missed.includes(mail.key) && isUnread(mail))
  const otherRows = shown.filter((mail) => !missedRows.includes(mail) && (!unreadOnly || isUnread(mail)))
  const foundRows = results?.filter((mail) => changes.get(mail.key)?.what !== 'gone' && (!unreadOnly || isUnread(mail)))
  const archived = (mail: MailboxRow) => !!mail.archived || changes.get(mail.key)?.what === 'archived'
  // Unread mail in the unticked accounts: said when the list is empty, or its ✓ would mislead
  const unreadElsewhere = accountsOn
    .filter((email) => !shownAccounts.includes(email))
    .map((email) => ({
      email,
      count: (rows ?? []).filter((mail) => mail.account === email && !leftInbox(mail) && isUnread(mail)).length,
    }))
    .filter(({ count }) => count > 0)

  function toggleAccount(email: string, on: boolean) {
    const next = on ? [...shownAccounts, email] : shownAccounts.filter((other) => other !== email)
    setHiddenAccounts(accountsOn.filter((other) => !next.includes(other)))
  }

  // quiet: nothing said if Gmail refuses (read by opening it: the reader has its own errors)
  function change(mail: MailAlert, what: 'read' | 'unread' | 'archive' | 'trash' | 'keep', quiet = false) {
    if (what === 'keep') return void changeMail(mail.key, what) // only the "missed" mark
    const entry: LocalChange = { what: what === 'archive' ? 'archived' : what === 'trash' ? 'gone' : what }
    setChanges((map) => new Map(map).set(mail.key, entry))
    // Only if it's still this change (not one made after it)
    const settle = (doneAt?: number) =>
      setChanges((map) => {
        if (map.get(mail.key) !== entry) return map
        const next = new Map(map)
        if (doneAt) next.set(mail.key, { ...entry, doneAt })
        else next.delete(mail.key)
        return next
      })
    changeMail(mail.key, what).then(
      () => {
        settle(Date.now())
        search.changed(mail.key, what)
      },
      (error) => {
        console.error(error)
        settle()
        if (!quiet) setFailed({ text: `${notDone(what)} ${gmailErrorText(error)}`, details: errorDetails(error) })
      },
    )
  }

  function read(mail: MailboxRow) {
    if (!reading) listScroll.current = pageRef.current?.scrollTop ?? 0
    setReading(mail)
    if (isUnread(mail)) change(mail, 'read', true)
  }

  // "Open the email" in an event's preview (mailbox.ts openMail)
  useEffect(() => {
    const show = () => {
      const mail = takeMailToShow()
      if (mail) read(mail)
    }
    show()
    window.addEventListener('show-mail', show)
    return () => window.removeEventListener('show-mail', show)
  })

  function row(mail: MailboxRow) {
    const unread = isUnread(mail)
    return (
      <DragRow
        key={mail.key}
        item={mail.key}
        unread={unread}
        // Archive (a search still finds it), Delete, or read in "Unread only": it goes from the
        // list (slides out)
        leaves={(action) => (action === 'archive' ? !results : action !== 'read' || (unread && unreadOnly))}
        onDrag={(action) => change(mail, action === 'read' ? (unread ? 'read' : 'unread') : action)}
      >
        <button
          className={`reminder-row mail-row${unread ? ' unread' : ''}`}
          onClick={() => read(mail)}
          onContextMenu={(e) => {
            e.preventDefault()
            setMenu({ mail, x: e.clientX, y: e.clientY })
          }}
          title={mail.account}
        >
          <span className="menu-swatch" style={{ background: accountColor(mail.account) ?? 'var(--link)' }} />
          <span className="reminder-row-text">
            <span className="reminder-text" title={`${mail.from} · ${mail.subject}`}>
              {mail.from} · {mail.subject}
            </span>
            {mail.snippet && <span className="reminder-row-note" title={mail.snippet}>{mail.snippet}</span>}
          </span>
          <span className="reminder-due">{formatDue(mail.date)}</span>
        </button>
      </DragRow>
    )
  }

  function group(title: string, list: MailboxRow[], more = false) {
    if (list.length === 0) return null
    return (
      <section className="games-group">
        <h3 className="games-group-title">
          {title} <span className="games-count">{list.length}{more && '+'}</span>
        </h3>
        {list.map(row)}
      </section>
    )
  }

  // The list stays (hidden) while a mail is read, so Back finds it as it was, scroll included
  const listScroll = useRef(0)
  useEffect(() => {
    const page = pageRef.current
    if (page && !reading) page.scrollTop = listScroll.current
  }, [reading])

  return (
    <main className="page games-page" ref={pageRef}>
      {reading && (
        <div className="mail-view-reader">
          <MailReader
            alert={reading}
            onBack={() => setReading(null)}
            onAction={(action) => {
              if (action === 'mail-unread') change(reading, 'unread')
              if (action === 'mail-delete') change(reading, 'trash')
              setReading(null) // Done, ✕, Mark as unread, Delete
            }}
          />
        </div>
      )}
      <div className="games" ref={listRef} hidden={reading !== null}>
        <div className="games-views reminders-toolbar mail-toolbar">
          {accountsOn.length > 0 && (
            <div className="game-search-bar mail-search">
              <Search size={15} />
              <input
                value={searchText}
                onChange={(e) => setSearchText(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Escape') setSearchText('')
                  if (e.key === 'Enter') search.searchNow()
                }}
                placeholder={t('Search in Gmail')}
                spellCheck={false}
              />
              {search.searching && <Spinner label={t('Searching')} />}
              {searchText && (
                <button className="game-search-clear" onClick={() => setSearchText('')} title={t('Clear')}>
                  <X size={15} />
                </button>
              )}
            </div>
          )}
          <div className="reminders-tools mail-tools">
            {accountsOn.length > 1 &&
              accountsOn.map((email) => {
                const on = shownAccounts.includes(email)
                const last = on && shownAccounts.length === 1
                return (
                  <label
                    key={email}
                    className="reminders-hide-repeating mail-account-filter"
                    title={last ? t('At least one account stays shown') : t('Show this account’s mail')}
                  >
                    {/* Not "disabled" for the last one: a disabled box looks unticked in the dark theme */}
                    <input type="checkbox" checked={on} aria-disabled={last} onChange={(e) => !last && toggleAccount(email, e.target.checked)} />
                    <span className="menu-swatch" style={{ background: accountColor(email) ?? 'var(--link)' }} />
                    {email}
                  </label>
                )
              })}
            <label className="reminders-hide-repeating" title={t('Show only unread mail')}>
              <input type="checkbox" checked={unreadOnly} onChange={(e) => setUnreadOnly(e.target.checked)} />
              {t('Unread only')}
            </label>
            <button className="reminders-refresh" onClick={() => {
              refresh()
              search.searchNow()
            }} disabled={loading} title={t('Refresh from Gmail')}>
              {loading ? <Spinner label={t('Refreshing')} /> : <RefreshCw size={15} />}
            </button>
          </div>
        </div>
        {accounts.length === 0 && <p className="games-empty">{t('Add a Gmail account in Settings → Mail.')}</p>}
        {(results ? search.errors : errors).map(({ email, text, details, retry, signedOut }) =>
          signedOut ? (
            <ErrorBox
              key={email}
              title={t('{email} is signed out', { email })}
              detail={t('Its new emails don’t arrive until you sign in again.')}
              action={{ label: t('Sign in…'), onClick: () => openSettings('mail') }}
            />
          ) : (
            // The list tries again by itself when that can help, a search doesn't
            <ErrorBox
              key={email}
              title={t('Couldn’t load the emails of {email}', { email })}
              detail={<>{text}{retry && !results && t('. Trying again…')}</>}
              tooltip={details}
              action={{ label: t('Try again'), onClick: results ? search.searchNow : refresh, busy: results ? search.searching : loading }}
            />
          ),
        )}
        {/* Before the first list (right after start): placeholder rows shaped like mails */}
        {!results && !rows && accounts.length > 0 && errors.length === 0 && (
          <section className="games-group" aria-label={t('Loading mail')}>
            {[62, 48, 70, 55, 66, 44].map((width, i) => (
              <div key={i} className="reminder-row mail-row">
                <span className="menu-swatch skeleton" />
                <span className="reminder-row-text">
                  <span className="skeleton" style={{ width: `${width}%` }} />
                  <span className="skeleton" style={{ width: `${width + 20}%`, height: '0.75em' }} />
                </span>
                <span className="skeleton" style={{ width: '3em' }} />
              </div>
            ))}
          </section>
        )}
        {!results && rows && accounts.length > 0 && errors.length === 0 && missedRows.length + otherRows.length === 0 && (
          <AllDone title={unreadOnly ? t('No unread mail') : t('Your inbox is empty')} text={t('New mail in Primary will show here.')}>
            {unreadElsewhere.map(({ email, count }) => (
              <span key={email} className="mail-elsewhere">
                <span className="menu-swatch" style={{ background: accountColor(email) ?? 'var(--link)' }} />
                {plural(count, '{n} unread in {account}|one', '{n} unread in {account}', { account: email })}
                <button className="text-link" onClick={() => toggleAccount(email, true)}>{t('Show')}</button>
              </span>
            ))}
          </AllDone>
        )}
        {!results && group(t('Missed'), missedRows)}
        {!results && group(unreadOnly ? t('Unread') : t('Inbox'), otherRows)}
        {foundRows && group(t('Results'), foundRows, search.hasMore)}
        {foundRows?.length === 0 && !search.hasMore && search.errors.length === 0 && <p className="games-empty">{t('No email found')}</p>}
        {foundRows && search.hasMore && (
          <p className="video-latest-more">
            <button disabled={search.searching} onClick={search.more}>
              {search.searching ? <><Spinner size={13} /> {t('Loading…')}</> : t('Show older results')}
            </button>
          </p>
        )}
      </div>
      {menu && (
        <ContextMenu
          x={menu.x}
          y={menu.y}
          onClose={() => setMenu(null)}
          header={{ title: menu.mail.from, subtitle: menu.mail.subject }}
          // "Open in …" after the mail's own actions, like a Reminders event's menu
          items={[
            isUnread(menu.mail)
              ? { label: t('Mark as read'), icon: MailOpen, onClick: () => change(menu.mail, 'read') }
              : { label: t('Mark as unread'), icon: Mail, onClick: () => change(menu.mail, 'unread') },
            ...(missedRows.includes(menu.mail)
              ? [{ label: t('Remove from Missed'), icon: BellOff, onClick: () => change(menu.mail, 'keep') }]
              : []),
            { label: t('Archive'), icon: Archive, disabled: archived(menu.mail), onClick: () => change(menu.mail, 'archive') },
            { label: t('Remind me…'), icon: BellPlus, onClick: () => remindMail(menu.mail) },
            { label: t('Open in Gmail'), icon: ExternalLink, onClick: () => openLink(gmailLink(menu.mail)) },
            { label: t('Delete'), icon: Trash2, danger: true, onClick: () => change(menu.mail, 'trash') },
          ]}
        />
      )}
      {failed && (
        <div className="page-undo-spot" title={failed.details}>
          <UndoMessage className="page-undo" kind="error" label={failed.text} />
        </div>
      )}
    </main>
  )
}

// A change Gmail refused; its reason follows (gmailErrorText)
function notDone(what: 'read' | 'unread' | 'archive' | 'trash') {
  if (what === 'trash') return t('Email not deleted:')
  if (what === 'archive') return t('Email not archived:')
  return what === 'read' ? t('Email not marked as read:') : t('Email not marked as unread:')
}

export default MailView
