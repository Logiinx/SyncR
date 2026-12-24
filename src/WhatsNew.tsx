import { useEffect, useState, type ReactNode } from 'react'
import { invoke } from '@tauri-apps/api/core'
import { currentLanguage, frenchSpaces, t } from './i18n'
import changelog from '../CHANGELOG.md?raw'
import changelogFr from '../CHANGELOG.fr.md?raw'
import { read, write } from './localState'
import Window from './Window'
import CloseButton from './CloseButton'
import { richText } from './richText'
import { shortDate } from './dates'
import { isAndroidApp, isPcApp } from './platform'
import { AREA, PC_ONLY, hasPhoneChanges, phoneRelease, type Release } from './releaseNotes'
import { AppWindow, Bell, Check, FileText, Gamepad2, Mail, RefreshCw, StickyNote, Video, type LucideIcon } from 'lucide-react'

// After an update, shows once what changed since the version last used on this device.
// The text comes from CHANGELOG.md or CHANGELOG.fr.md, built into the app. A new device shows nothing.
// On a phone, a version with only PC changes shows a small line instead (UpdatedLine).

const SEEN_KEY = 'syncr.lastVersion'

// In an update's notes (build-desktop.yml): English, a --- line and a title for GitHub's page,
// this hidden marker, French
const FRENCH_NOTES = '<!-- fr -->'
const ENGLISH_END = /^---\s*$/m


// The line without its " (PC only)", and the tag to put after it
function pcOnly(line: string): [string, ReactNode] {
  const tag = line.match(PC_ONLY)
  return tag ? [line.slice(0, tag.index), <span className="tag-dim">{tag[1]}</span>] : [line, null]
}
// Each area's icon, the one the app shows for it (tab, Board, sync button, Settings' App card).
// English and French names (i18n-ok: changelog area names, not shown texts)
const AREA_ICONS: Record<string, LucideIcon> = {
  Notes: FileText, Board: StickyNote, Reminders: Bell, Rappels: Bell, Games: Gamepad2, Jeux: Gamepad2,
  Mail, Video, Vidéo: Video, Sync: RefreshCw, Synchronisation: RefreshCw, App: AppWindow, Application: AppWindow,
}
// An area's last line, shown dimmer so the real changes stand out
const SMALL_FIXES = /^\*\*(Small fixes|Petites corrections)\b/

// "0.13.3" → [0, 13, 3], compared number by number
function newer(a: string, b: string) {
  const x = a.split('.').map(Number)
  const y = b.split('.').map(Number)
  for (let i = 0; i < 3; i++) if ((x[i] ?? 0) !== (y[i] ?? 0)) return (x[i] ?? 0) > (y[i] ?? 0)
  return false
}

// The releases after `since`, up to this version, newest first (the changelog's order).
// "Unreleased" has no version number, so it's skipped.
function releasesSince(since: string): Release[] {
  const releases: Release[] = []
  let current: Release | null = null
  const french = currentLanguage() === 'fr'
  for (const line of (french ? frenchSpaces(changelogFr) : changelog).split(/\r?\n/)) {
    const heading = line.match(/^## \[(\d+\.\d+\.\d+)\](?: - (\d+)-(\d+)-(\d+))?/)
    if (heading) {
      const [, version, y, m, d] = heading
      const date = y ? new Date(+y, +m - 1, +d).getTime() : undefined // that day, local time
      releases.push((current = { version, date, body: [] }))
    }
    else if (line.startsWith('## ')) current = null
    else if (current && line.trim()) current.body.push(line)
  }
  return releases.filter((r) => newer(r.version, since) && !newer(r.version, __APP_VERSION__))
}

function ReleaseNotes({ release, showVersion }: { release: Release; showVersion: boolean }) {
  const blocks: ReactNode[] = []
  let items: string[] = []
  const flushList = () => {
    if (items.length)
      blocks.push(
        <ul key={blocks.length}>
          {items.map((item, i) => {
            const [text, tag] = pcOnly(item)
            return (
              <li key={i} className={SMALL_FIXES.test(item) ? 'whats-new-small' : undefined}>
                {richText(text)}
                {tag}
              </li>
            )
          })}
        </ul>
      )
    items = []
  }
  for (const line of release.body) {
    if (line.startsWith('- ')) items.push(line.slice(2))
    else {
      flushList()
      const [text, tag] = pcOnly(line)
      const heading = text.match(/^###\s+(.*)/) ?? text.match(AREA)
      const Icon = heading && AREA_ICONS[heading[1]]
      if (heading)
        blocks.push(
          <h4 key={blocks.length} className="whats-new-area">
            {Icon && <Icon size={14} />}
            {heading[1]}
            {tag}
          </h4>
        )
      else blocks.push(<p key={blocks.length}>{richText(line)}</p>)
    }
  }
  flushList()
  if (!blocks.length) blocks.push(<p key={0} className="whats-new-empty">{t('Only PC changes in this version.')}</p>)
  return (
    <section>
      {showVersion && (
        <h3 className="whats-new-version">
          {`v${release.version}`}
          {release.date && <span className="whats-new-date">{shortDate(release.date)}</span>}
        </h3>
      )}
      {blocks}
    </section>
  )
}

// For Settings → "What's new": the last few releases, newest first
export function recentReleases(count = 5) {
  return releasesSince('0.0.0').slice(0, count)
}

// An update's notes (update.body: its lines of both changelogs, added by build-desktop.yml), as a
// release, in the app's language. Older releases only have the English.
export function updateRelease(version: string, notes: string): Release {
  const [english, french] = notes.split(FRENCH_NOTES)
  const text = currentLanguage() === 'fr' && french ? frenchSpaces(french) : english.split(ENGLISH_END)[0]
  return { version, body: text.split(/\r?\n/).filter((line) => line.trim()) }
}

// The notes window. The title names this version (or the update's); with several releases each
// gets its own heading. With onUpdate (the update bar's "What's new"): an "Update now" button.
export function WhatsNewDialog(props: {
  releases: Release[]
  version?: string
  onUpdate?: () => void
  withPc?: boolean // on a phone: opens with the PC-only changes shown
  onClose: () => void
}) {
  const { onUpdate, onClose } = props
  // On a phone the PC-only changes are hidden, a link under the title shows them (not remembered)
  const [showPc, setShowPc] = useState(!!props.withPc)
  const phone = !isPcApp()
  const filtered = props.releases.map(phoneRelease)
  const hidden = phone ? filtered.reduce((sum, [, count]) => sum + count, 0) : 0
  const releases = hidden && !showPc ? filtered.map(([release]) => release) : props.releases

  return (
    <Window className="dialog whats-new" label={t('What’s new')} onClose={onClose}>
      <div className="dialog-head">
        <h2>{t('What’s new in v{version}', { version: props.version ?? __APP_VERSION__ })}</h2>
        <CloseButton onClick={onClose} />
      </div>
      {hidden > 0 && (
        <p className="whats-new-filter">
          {showPc ? t('Phone and PC changes') : t('Phone changes only')}
          {' · '}
          <button className="text-link" onClick={() => setShowPc(!showPc)}>
            {showPc ? t('hide PC ones') : t('show PC ones ({n})', { n: hidden })}
          </button>
        </p>
      )}
      <div className="whats-new-body">
        {releases.map((r) => (
          <ReleaseNotes key={r.version} release={r} showVersion={releases.length > 1} />
        ))}
      </div>
      {onUpdate && (
        <div className="dialog-buttons">
          <button className="primary" onClick={onUpdate}>
            {t('Update now')}
          </button>
        </div>
      )}
    </Window>
  )
}

// The version last used here, when it was older than this one. Read once, before this one is saved.
const updatedFrom = (() => {
  const seen = read<string | null>(SEEN_KEY, null)
  return seen && newer(__APP_VERSION__, seen) ? seen : null
})()

// Once SyncR can be seen: at once, or after the phone's fingerprint lock (AppLock.kt)
const onceSeen = () => (isAndroidApp() ? invoke<void>('phone_lock_open').catch(console.error) : Promise.resolve())

const LINE_MS = 5000 // like the "SyncR is up to date" line (UpdateBanner)

// On a phone, after an update with only PC changes: a line under the title bar for a few seconds,
// so it's clear the update worked. Its link opens those changes.
export function UpdatedLine() {
  const [shown, setShown] = useState(
    () => !isPcApp() && !!updatedFrom && releasesSince(updatedFrom).length > 0 && !hasPhoneChanges(releasesSince(updatedFrom)),
  )
  const [open, setOpen] = useState(false)

  useEffect(() => {
    if (!shown || open) return
    let timer = 0
    let left = false
    void onceSeen().then(() => {
      if (!left) timer = window.setTimeout(() => setShown(false), LINE_MS)
    })
    return () => {
      left = true
      window.clearTimeout(timer)
    }
  }, [shown, open])

  if (!shown || !updatedFrom) return null
  return (
    <div className="update-notice">
      <Check size={13} className="update-notice-ok" />
      <span>
        {t('Updated to v{version}', { version: __APP_VERSION__ })}
        {' · '}
        <button className="text-link" onClick={() => setOpen(true)}>
          {t('PC changes only')}
        </button>
      </span>
      {open && <WhatsNewDialog releases={releasesSince(updatedFrom)} withPc onClose={() => setShown(false)} />}
    </div>
  )
}

function WhatsNew() {
  // The version it shows changes since. Not the texts: those follow the language while it's open.
  const [since, setSince] = useState(updatedFrom)

  // This version is saved as soon as SyncR can be seen, so the window shows only once (even if the
  // app is closed with it open). Left without unlocking the phone's lock: it shows next time.
  useEffect(() => {
    void onceSeen().then(() => write(SEEN_KEY, __APP_VERSION__))
  }, [])

  const releases = since ? releasesSince(since) : []
  // On a phone, versions with only PC changes don't open it
  const forPhone = isPcApp() || hasPhoneChanges(releases)
  if (!releases.length || !forPhone) return null
  return <WhatsNewDialog releases={releases} onClose={() => setSince(null)} />
}

export default WhatsNew
