import { useEffect, useState } from 'react'
import { t } from './i18n'
import SubmitButton from './SubmitButton'
import Window from './Window'
import Cover from './GameCover'
import Spinner from './Spinner'
import ErrorBox from './ErrorBox'
import { db } from './db'
import { addGame } from './games'
import { gamesBySteamIds, type FoundGame } from './igdb'
import { loadSkipped, loadSteamProfile, ownedGames, playedText, saveSkipped, updateSteamStats } from './steam'

// "Import from Steam" (Library tab): your Steam games that aren't in SyncR yet, most played
// first, each matched to its IGDB game by its Steam id. Played 1 h or more: ticked. Games IGDB
// doesn't know can't be added. The ticked ones go to the Library; the others are remembered as
// skipped (steam.ts) and hidden next time, unless "Show skipped" is on.

const TICKED_FROM = 60 // minutes played

interface Row {
  appId: number
  name: string // IGDB's, else Steam's
  minutes: number
  game?: FoundGame
}

export default function SteamImport({ onClose }: { onClose: () => void }) {
  const [rows, setRows] = useState<Row[] | null>(null) // null while loading
  const [error, setError] = useState<{ text: string; saving?: boolean } | null>(null)
  const [tries, setTries] = useState(0) // "Try again" loads once more
  const [skipped, setSkipped] = useState<Set<number>>(new Set())
  const [ticked, setTicked] = useState<Set<number>>(new Set())
  const [showSkipped, setShowSkipped] = useState(false)
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    let current = true
    const load = async () => {
      try {
        const profile = await loadSteamProfile()
        const owned = profile.steamId ? await ownedGames(profile.steamId) : null
        if (!owned) throw new Error(t('Steam doesn’t share your games: set Game details to Public (Steam → Profile → Privacy)'))
        const [matches, skippedIds, inList] = await Promise.all([
          gamesBySteamIds(owned.map((g) => g.appId)),
          loadSkipped(),
          db.games.filter((g) => !g.deleted).toArray().then((games) => new Set(games.map((g) => g.igdbId))),
        ])
        const found = owned
          .map((g) => ({ appId: g.appId, name: matches.get(g.appId)?.name ?? g.name, minutes: g.minutes, game: matches.get(g.appId) }))
          .filter((row) => !(row.game && inList.has(row.game.igdbId)))
          .sort((a, b) => b.minutes - a.minutes || a.name.localeCompare(b.name))
        if (!current) return
        setSkipped(new Set(skippedIds))
        setTicked(new Set(found.filter((r) => r.game && r.minutes >= TICKED_FROM && !skippedIds.includes(r.appId)).map((r) => r.appId)))
        setRows(found)
      } catch (e) {
        if (current) setError({ text: e instanceof Error ? e.message : String(e) })
      }
    }
    load()
    return () => {
      current = false
    }
  }, [tries])

  const shown = rows?.filter((r) => showSkipped || !skipped.has(r.appId)) ?? []
  const skippedCount = rows?.filter((r) => skipped.has(r.appId)).length ?? 0
  const chosen = shown.filter((r) => r.game && ticked.has(r.appId))

  const tick = (appId: number, on: boolean) => {
    const next = new Set(ticked)
    if (on) next.add(appId)
    else next.delete(appId)
    setTicked(next)
  }

  // Ticked → Library (once per IGDB game: two Steam ids can be one game); the shown unticked
  // ones are skipped from now on, a ticked skipped one isn't anymore
  async function confirm() {
    setBusy(true)
    const added = new Set<number>()
    try {
      for (const row of chosen) {
        if (added.has(row.game!.igdbId)) continue
        added.add(row.game!.igdbId)
        await addGame(row.game!, 'library')
      }
      const nextSkipped = new Set(skipped)
      for (const row of shown) {
        if (ticked.has(row.appId) && row.game) nextSkipped.delete(row.appId)
        else nextSkipped.add(row.appId)
      }
      await saveSkipped([...nextSkipped])
    } catch (e) {
      // Shown in place of the list; games already added stay (a new import skips them)
      setError({ text: e instanceof Error ? e.message : String(e), saving: true })
      setBusy(false)
      return
    }
    onClose()
    // Their hours and achievements, in the background
    const games = await db.games.filter((g) => added.has(g.igdbId) && !g.deleted).toArray()
    if (games.length > 0) updateSteamStats(games)
  }

  return (
    <Window className="dialog steam-import" label={t('Import from Steam')} onClose={onClose}>
      {/* A window that asks something: Cancel at the bottom, no ✕ (user, 2026-11-26) */}
      <h2>{t('Import from Steam')}</h2>
      {error ? (
        <ErrorBox
          title={error.saving ? t('Couldn’t add all the games') : t('Couldn’t load your Steam games')}
          detail={error.text}
          action={error.saving ? undefined : { label: t('Try again'), onClick: () => { setError(null); setTries(tries + 1) } }}
        />
      ) : !rows ? (
        <p className="loading-line">
          <Spinner /> {t('Loading your Steam games…')}
        </p>
      ) : (
        <>
          <div className="steam-import-head">
            <span>
              {shown.length > 0
                ? t('{n} not in SyncR yet', { n: shown.length })
                : skippedCount > 0 ? t('Nothing new: the rest is skipped') : t('All your Steam games are in SyncR')}
            </span>
            {shown.length > 0 && (
              <>
                <button onClick={() => setTicked(new Set(shown.filter((r) => r.game).map((r) => r.appId)))}>{t('All')}</button>
                <button onClick={() => setTicked(new Set())}>{t('None')}</button>
              </>
            )}
            {skippedCount > 0 && (
              <label className="dialog-check">
                <input type="checkbox" checked={showSkipped} onChange={(e) => setShowSkipped(e.target.checked)} />
                {t('Show skipped ({n})', { n: skippedCount })}
              </label>
            )}
          </div>
          <div className="steam-import-list">
            {shown.map((row) => (
              <label key={row.appId} className={row.game ? 'steam-import-row' : 'steam-import-row unknown'} title={row.name}>
                <input
                  type="checkbox"
                  checked={!!row.game && ticked.has(row.appId)}
                  disabled={!row.game}
                  onChange={(e) => tick(row.appId, e.target.checked)}
                />
                <Cover coverId={row.game?.coverId} />
                <span className="steam-import-text">
                  <span className="steam-import-name" title={row.name}>{row.name}</span>
                  <span className="steam-import-details">
                    {[
                      row.minutes > 0 ? playedText(row.minutes) : t('Never played'),
                      !row.game && t('Not found on IGDB'),
                      skipped.has(row.appId) && t('Skipped'),
                    ].filter(Boolean).join(' · ')}
                  </span>
                </span>
              </label>
            ))}
          </div>
        </>
      )}
      <div className="dialog-buttons">
        <button onClick={onClose}>{t('Cancel')}</button>
        {!error && rows && shown.length > 0 && (
          <SubmitButton
            busy={busy}
            label={chosen.length > 0 ? t('Add {n} to Library', { n: chosen.length }) : t('Skip all')}
            busyLabel={chosen.length > 0 ? t('Adding…') : undefined}
            onClick={() => void confirm()}
          />
        )}
      </div>
    </Window>
  )
}
