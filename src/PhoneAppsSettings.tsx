import { useEffect, useMemo, useState } from 'react'
import { Search, Smartphone, X } from 'lucide-react'
import InfoTip from './InfoTip'
import { withIcon } from './richText'
import PopupBell from './PopupBell'
import { SettingRow } from './SettingsCard'
import { plural, t } from './i18n'
import { lineTime } from './MailCards'
import { useLink } from './phoneLink'
import { appSent, askPhoneApps, savePhoneAppPicks, usePhoneAppPicks, usePhoneNotices, type PhoneAppPicks } from './phoneNotices'

// Settings → Phone → Notifications (PC, once paired; mockup phone-notifications.html 3C): on or
// off, "Only the apps I pick" / "All except the ones I pick", then the phone's apps with a
// checkbox each and a pop-up bell on the ones sent. The list is asked from the phone when this
// shows (and again when the link comes back); while not connected, only the ticked apps show
// (remembered with their name and icon).

type Row = { app: string; name: string; icon: string | null; last: number | null }

const png = (base64: string) => `data:image/png;base64,${base64}`

// Lower case, without accents ("Météo" → "meteo")
const fold = (text: string) => text.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase()

export function PhoneAppsSettings() {
  const picks = usePhoneAppPicks()
  const { appList } = usePhoneNotices()
  const link = useLink()
  const [query, setQuery] = useState('')

  // The list: asked when this shows and each time the link comes back
  useEffect(() => {
    if (link.connected) void askPhoneApps()
  }, [link.connected])

  // The ticked apps' names and icons follow the phone's (kept for when it's not connected)
  useEffect(() => {
    if (!appList) return
    let changed = false
    const picked = { ...picks.picked }
    for (const row of appList.apps) {
      const kept = picked[row.app]
      if (!kept) continue
      const icon = row.icon ?? kept.icon
      if (kept.name === row.name && kept.icon === icon) continue
      picked[row.app] = { name: row.name, icon }
      changed = true
    }
    if (changed) savePhoneAppPicks({ ...picks, picked })
  }, [appList]) // eslint-disable-line react-hooks/exhaustive-deps

  const connected = link.connected && appList !== null
  // Apps that notified lately first (newest first), then A to Z; ticking doesn't move a row.
  // Ticked apps the phone no longer lists (removed) stay, so they can be unticked.
  const rows = useMemo(() => {
    const byName = (a: Row, b: Row) => a.name.localeCompare(b.name)
    const kept = Object.entries(picks.picked).map(([app, { name, icon }]): Row => ({ app, name, icon, last: null }))
    if (!connected) return kept.sort(byName)
    const listed: Row[] = appList.apps.map((row) => ({ app: row.app, name: row.name, icon: row.icon ?? null, last: row.last }))
    const gone = kept.filter((row) => !listed.some((listedRow) => listedRow.app === row.app))
    return [...listed, ...gone].sort((a, b) => (a.last ?? Infinity) - (b.last ?? Infinity) || byName(a, b))
  }, [connected, appList, picks.picked])

  const wanted = fold(query.trim())
  const shown = wanted ? rows.filter((row) => fold(row.name).includes(wanted)) : rows
  const ticked = Object.keys(picks.picked).length

  const change = (next: Partial<PhoneAppPicks>) => savePhoneAppPicks({ ...picks, ...next })

  function tick(row: Row, on: boolean) {
    const picked = { ...picks.picked }
    if (on) picked[row.app] = { name: row.name, icon: row.icon }
    else delete picked[row.app]
    // An app that starts being sent starts with its bell on
    const quiet = picks.quiet.filter((app) => app !== row.app)
    change({ picked, quiet })
  }

  function bell(app: string, on: boolean) {
    change({ quiet: on ? picks.quiet.filter((quietApp) => quietApp !== app) : [...picks.quiet, app] })
  }

  const access = !link.connected ? null : appList ? appList.access : null
  const status = access === null ? null : access
    ? { ok: true, text: t('Notification access is on') }
    : { ok: false, text: t('Notification access is off on the phone') }
  const counted = connected
    ? plural(ticked, '{n} of {total}', '{n} of {total}', { total: appList.apps.length })
    : plural(ticked, '{n} app', '{n} apps')
  return (
    <>
      <SettingRow
        label={
          <>
            {t('Phone notifications')}
            <InfoTip label={t('About phone notifications')}>
              {withIcon(t('Shows the phone’s notifications on this PC: in the {phone} list of the title bar and, for apps with the bell, in the pop-up. Only the apps chosen below leave the phone. It needs notification access on the phone: SyncR → Settings → PC.'), 'phone', <Smartphone size={13} className="icon-phone" />)}
            </InfoTip>
          </>
        }
        status={status}
      >
        <input type="checkbox" checked={picks.on} onChange={(e) => change({ on: e.target.checked })} />
      </SettingRow>
      <fieldset className="settings-part" disabled={!picks.on}>
        <SettingRow label={t('Which apps')}>
          <select value={picks.except ? 'except' : 'only'} onChange={(e) => change({ except: e.target.value === 'except' })}>
            <option value="only">{t('Only the apps I pick')}</option>
            <option value="except">{t('All except the ones I pick')}</option>
          </select>
        </SettingRow>
        <div className="phone-apps">
          <div className="phone-apps-head">
            <span className="phone-apps-count">
              {picks.except ? t('Ticked apps aren’t sent') : t('Ticked apps are sent')} · {counted}
            </span>
            <div className="game-search-bar phone-apps-search">
              <Search size={14} />
              <input
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key !== 'Escape' || !query) return
                  e.stopPropagation()
                  setQuery('')
                }}
                placeholder={t('Find an app')}
                aria-label={t('Find an app')}
                spellCheck={false}
              />
              {query && (
                <button className="game-search-clear" title={t('Clear')} aria-label={t('Clear')} onClick={() => setQuery('')}>
                  <X size={14} />
                </button>
              )}
            </div>
          </div>
          {!picks.except && ticked === 0 && <p className="phone-apps-note">{t('Nothing is sent until you tick apps.')}</p>}
          {shown.map((row) => {
            const sent = appSent(picks, row.app)
            const on = !picks.quiet.includes(row.app)
            return (
              <label key={row.app} className="phone-app-row">
                <input type="checkbox" checked={row.app in picks.picked} onChange={(e) => tick(row, e.target.checked)} />
                <AppIcon row={row} />
                <span className="phone-app-name">
                  <span className="phone-app-label" title={row.name}>{row.name}</span>
                  {sent && (
                    <PopupBell
                      on={on}
                      onChange={(next) => bell(row.app, next)}
                      title={on ? t('Its notifications in the pop-up: on') : t('Its notifications in the pop-up: off')}
                    />
                  )}
                </span>
                {row.last !== null && <span className="phone-app-last">{lineTime(Date.now() - row.last)}</span>}
              </label>
            )
          })}
          {wanted && shown.length === 0 && <p className="phone-apps-note">{t('No app matches')}</p>}
          {!connected && (
            <p className="phone-apps-note">
              {link.connected ? t('Asking the phone for its apps…') : t('Phone not connected: only the ticked apps show.')}
            </p>
          )}
        </div>
      </fieldset>
    </>
  )
}

// The app's icon, else its name's first letter
function AppIcon({ row }: { row: Row }) {
  if (row.icon) return <img className="phone-app-row-icon" src={png(row.icon)} alt="" />
  const letter = [...row.name].find((c) => /[\p{L}\p{N}]/u.test(c))?.toUpperCase() ?? '?'
  return <span className="phone-app-row-icon letter">{letter}</span>
}
