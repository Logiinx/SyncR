import { useEffect, useState } from 'react'
import { createPortal } from 'react-dom'
import { Plus, X } from 'lucide-react'
import AddAppWindow from './AddAppWindow'
import { ICON_SIZES } from './appIcons'
import { AppIcon, appColor } from './AppRuleLine'
import Dialog from './Dialog'
import { ErrorLine } from './ErrorBox'
import { plural, t } from './i18n'
import { fileSize } from './fileSize'
import { leaveOut, leaveOutFile, playedToLeaveOut, readAppsToLeaveOut, recordAgain, savePerformanceOverlay, usePerformanceOverlay } from './performanceOverlay'
import { deleteRecordings, openRecordings, readRecordings, type Recordings } from './recordings'
import { SettingRow } from './SettingsCard'
import ShortcutRow from './ShortcutRow'

const READ_EVERY = 10_000 // ms: a game may be playing on the other screen

// Settings → Performance overlay → Recordings (PC, recordings.ts): on or off, the
// shortcut that marks a moment in the game, the games left out, then what is saved
export default function RecordingSettings() {
  const { record } = usePerformanceOverlay()
  const [saved, setSaved] = useState<Recordings | null>(null)
  const [deleting, setDeleting] = useState(false)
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
        <ShortcutRow id="markMoment" label={t('Mark a moment')} desc={t('In the game, when the coach seems wrong or it stutters.')} />
        <NeverRecorded />
      </fieldset>
      {(record || !!saved?.sessions) && (
        <SettingRow
          label={t('Saved')}
          value={saved?.sessions ? fileSize(saved.bytes) : undefined}
          desc={
            problem ? <ErrorLine>{problem}</ErrorLine>
            : saved?.sessions ? `${plural(saved.sessions, '{n} session', '{n} sessions')} · ${plural(saved.games, '{n} game', '{n} games')}`
            : t('Nothing yet.')
          }
          about={t('Past 500 MB, the oldest go first.')}
        >
          <button className="setting-button" title={t('Open folder')} disabled={!saved?.sessions} onClick={() => run(openRecordings(), t('The folder didn’t open.'))}>
            {t('Open')}
          </button>
          <button className="setting-button" title={t('Delete all')} disabled={!saved?.sessions} onClick={() => setDeleting(true)}>
            {t('Delete')}
          </button>
        </SettingRow>
      )}
      {deleting && (
        <Dialog
          request={{
            title: t('Delete all recordings?'),
            message: t('What the coach already found in your games stays.'),
            confirmLabel: t('Delete'),
            danger: true,
            onConfirm: () => run(deleteRecordings(), t('Some recordings couldn’t be deleted.')),
          }}
          onClose={() => setDeleting(false)}
        />
      )}
    </>
  )
}

// The games left out, as tags, and "+ Add a game" (mockup recording-exclude.html, round 2: 1A, 2A)
function NeverRecorded() {
  const { record, neverRecord } = usePerformanceOverlay()
  const [adding, setAdding] = useState(false)
  return (
    <SettingRow
      className="tags-row"
      label={t('Never recorded')}
      desc={t('The overlay and the coach still work there.')}
      about={t('What was saved of a game before you add it here stays.')}
    >
      <span className={record ? 'tags-setting' : 'tags-setting off'}>
        <span className="pick-tags">
          {neverRecord.map((game, index) => (
            <span key={game.exe} className="pick-tag pick-tag-app" title={`${game.name}\n${game.exe}`} style={{ '--app-color': appColor(index) } as React.CSSProperties}>
              <AppIcon app={game} size={ICON_SIZES.list} letter />
              <span>{game.name}</span>
              <button type="button" title={t('Remove')} aria-label={t('Remove {name}', { name: game.name })} onClick={() => recordAgain(game.exe)}>
                <X size={12} />
              </button>
            </span>
          ))}
          <button type="button" className="pick-tag pick-tag-add" onClick={() => setAdding(true)}>
            <Plus size={13} />
            {t('Add a game')}
          </button>
        </span>
      </span>
      {/* Out of Settings' page, as in AddAppRow.tsx */}
      {adding && createPortal(
        <AddAppWindow
          title={t('Add a game')}
          played={playedToLeaveOut()}
          read={readAppsToLeaveOut}
          onPick={leaveOut}
          onFile={() => void leaveOutFile().catch(console.error)}
          onClose={() => setAdding(false)}
        />,
        document.body,
      )}
    </SettingRow>
  )
}
