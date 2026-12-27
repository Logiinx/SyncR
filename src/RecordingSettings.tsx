import { useEffect, useState } from 'react'
import Dialog from './Dialog'
import { ErrorLine } from './ErrorBox'
import { plural, t } from './i18n'
import { fileSize } from './mailFiles'
import { savePerformanceOverlay, usePerformanceOverlay } from './performanceOverlay'
import { deleteRecordings, openRecordings, readRecordings, type Recordings } from './recordings'
import { SettingRow } from './SettingsCard'

const READ_EVERY = 10_000 // ms: a game may be playing on the other screen

// Settings → Performance overlay → Recordings (PC, recordings.ts): on or off, then what is saved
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
          <button className="setting-button" disabled={!saved?.sessions} onClick={() => run(openRecordings(), t('The folder didn’t open.'))}>
            {t('Open folder')}
          </button>
          <button className="setting-button" disabled={!saved?.sessions} onClick={() => setDeleting(true)}>
            {t('Delete all')}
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
