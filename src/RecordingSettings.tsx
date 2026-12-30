import { useEffect, useState } from 'react'
import { ChevronDown, Trash2 } from 'lucide-react'
import AddAppRow from './AddAppRow'
import { ICON_SIZES } from './appIcons'
import AppRuleLine, { AppIcon, appColor } from './AppRuleLine'
import { useCoachGames } from './coach'
import Dialog from './Dialog'
import { ErrorLine } from './ErrorBox'
import { plural, t } from './i18n'
import { fileSize } from './fileSize'
import type { LeftOutGame } from './overlaySettings'
import { leaveOut, leaveOutFile, playedToLeaveOut, readAppsToLeaveOut, recordAgain, savePerformanceOverlay, usePerformanceOverlay } from './performanceOverlay'
import { deleteRecordings, openRecordings, readRecordings, recordedGames, type RecordedGame, type Recordings } from './recordings'
import { SettingRow } from './SettingsCard'
import ShortcutRow from './ShortcutRow'

const READ_EVERY = 10_000 // ms: a game may be playing on the other screen

// Settings → Performance overlay → Recordings (PC, recordings.ts): on or off, the
// shortcut that marks a moment in the game, then what is saved, which opens the list of games
export default function RecordingSettings() {
  const { record } = usePerformanceOverlay()
  const [saved, setSaved] = useState<Recordings | null>(null)
  const [open, setOpen] = useState(false) // the list of games
  const [deleting, setDeleting] = useState<RecordedGame | 'all' | null>(null)
  const [problem, setProblem] = useState('')
  const read = () => readRecordings().then(setSaved, (error) => console.error('Recordings:', error))
  useEffect(() => {
    void read()
    const timer = window.setInterval(read, READ_EVERY)
    return () => window.clearInterval(timer)
  }, [])

  function run(action: Promise<unknown>, otherwise: string) {
    setProblem('')
    void action
      .catch((error) => {
        console.error('Recordings:', error)
        setProblem(otherwise)
      })
      .then(read)
  }

  const listed = record || !!saved?.sessions
  const game = deleting === 'all' ? null : deleting

  return (
    <>
      <h4 className="settings-card-sub">{t('Recordings')}</h4>
      <SettingRow
        label={t('Record performance')}
        desc={t('Numbers only: no video, no sound. They stay on this PC.')}
        about={t('How each game runs and what the coach says, to make the coach better. A game is saved once you have played it for a minute.')}
      >
        <input type="checkbox" checked={record} onChange={(e) => savePerformanceOverlay({ record: e.target.checked })} />
      </SettingRow>
      <fieldset className="settings-part" disabled={!record}>
        <ShortcutRow sub id="markMoment" label={t('Mark a moment')} desc={t('In the game, when the coach seems wrong or it stutters.')} />
      </fieldset>
      {listed && (
        <SettingRow
          label={t('Saved')}
          value={saved?.sessions ? fileSize(saved.bytes) : undefined}
          desc={
            <>
              <button type="button" className="recorded-open" aria-expanded={open} onClick={() => setOpen(!open)}>
                {saved?.sessions ? `${plural(saved.sessions, '{n} session', '{n} sessions')} · ${plural(saved.games.length, '{n} game', '{n} games')}` : t('Nothing yet')}
                <ChevronDown size={14} className={`app-rule-chevron${open ? '' : ' closed'}`} />
              </button>
              {problem && <ErrorLine>{problem}</ErrorLine>}
            </>
          }
          about={t('Past 500 MB, the oldest go first. A game you switch off in the list is never recorded: the overlay and the coach still work there, and what it has saved stays.')}
        >
          <button className="setting-button" title={t('Open folder')} disabled={!saved?.sessions} onClick={() => run(openRecordings(), t('Couldn’t open the folder'))}>
            {t('Open')}
          </button>
          <button className="setting-button" title={t('Delete all')} disabled={!saved?.sessions} onClick={() => setDeleting('all')}>
            {t('Delete')}
          </button>
        </SettingRow>
      )}
      {listed && open && <RecordedGames saved={saved} onDelete={setDeleting} />}
      {deleting && (
        <Dialog
          request={{
            title: game ? t('Delete the recordings of {name}?', { name: game.name }) : t('Delete all recordings?'),
            message: game ? t('What the coach already found in this game stays.') : t('What the coach already found in your games stays.'),
            confirmLabel: t('Delete'),
            danger: true,
            onConfirm: () => run(deleteRecordings(game?.saved?.name), t('Some recordings couldn’t be deleted')),
          }}
          onClose={() => setDeleting(null)}
        />
      )}
    </>
  )
}

// Every recorded game, the most recorded first, then the ones never recorded, each with its switch and
// a bin for what it has saved (mockup recording-games-list.html, 1A 2B)
function RecordedGames({ saved, onDelete }: { saved: Recordings | null; onDelete: (game: RecordedGame) => void }) {
  const { record, neverRecord } = usePerformanceOverlay()
  const [kept, setKept] = useState<LeftOutGame[]>([]) // recorded again with nothing saved: stays until the list closes
  const games = recordedGames(saved?.games ?? [], neverRecord, useCoachGames(), kept)

  function change(game: RecordedGame, on: boolean) {
    const { exe, name, icons } = game
    if (!on) return leaveOut({ exe, name, icons })
    if (!game.saved) setKept([...kept, { exe, name, icons }])
    recordAgain(exe)
  }

  return (
    <div className={record ? 'recorded-games' : 'recorded-games off'}>
      {games.map((game, index) => {
        const { exe, name, never } = game
        const size = game.saved && `${plural(game.saved.sessions, '{n} session', '{n} sessions')} · ${fileSize(game.saved.bytes)}`
        return (
          <AppRuleLine
            key={exe.toLowerCase()}
            icon={<AppIcon app={game} size={ICON_SIZES.list} letter />}
            name={name}
            detail={never ? [t('Never recorded'), size].filter(Boolean).join(' · ') : size ?? t('Nothing yet')}
            on={!never}
            onChange={record ? (on) => change(game, on) : undefined}
            side={
              <>
                <input type="checkbox" aria-label={t('Record {name}', { name })} disabled={!record} checked={!never} onChange={(e) => change(game, e.target.checked)} />
                {game.saved && (
                  <button
                    type="button"
                    className="icon-button"
                    title={t('Delete its recordings')}
                    onClick={(e) => {
                      e.stopPropagation() // the line flips the switch
                      onDelete(game)
                    }}
                  >
                    <Trash2 size={15} />
                  </button>
                )}
              </>
            }
            onMenu={(e) => e.preventDefault()}
            color={appColor(index)}
          />
        )
      })}
      <AddAppRow
        label={t('Add a game')}
        button={t('Add game…')}
        title={t('Add a game')}
        desc={t('To never record it, even before you play it.')}
        disabled={!record}
        played={playedToLeaveOut}
        read={readAppsToLeaveOut}
        onPick={leaveOut}
        onFile={() => void leaveOutFile().catch(console.error)}
      />
    </div>
  )
}
