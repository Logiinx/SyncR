import { useEffect, useRef, useState } from 'react'
import { lineTime } from './dates'
import { percentText, t } from './i18n'
import Spinner from './Spinner'
import { outcome, type Tone } from './virustotalAnswer'
import { cancelVirusTotalUpload, openVirusTotalCard, useVirusTotalFiles, type VirusTotalCard } from './virustotalCards'
import VirusTotalShield from './VirusTotalShield'

// Settings → VirusTotal → Files (mockup virustotal-files.html, 1B): the uploads and checks going on, then
// the last results since SyncR started (Rust keeps them, virustotal_jobs.rs). A click opens its window.
export default function VirusTotalFiles() {
  const files = useVirusTotalFiles()
  const list = useRef<HTMLDivElement>(null)
  const checking = files.some(({ view }) => view.at === 'waiting')
  // "for 3 min" goes on
  const [, setTick] = useState(0)
  useEffect(() => {
    if (!checking) return
    const timer = window.setInterval(() => setTick((n) => n + 1), 15_000)
    return () => window.clearInterval(timer)
  }, [checking])

  // Its line goes: the focus stays in Settings, so Escape still closes it
  function cancel(id: number) {
    list.current?.focus({ preventScroll: true })
    cancelVirusTotalUpload(id)
  }

  return (
    <>
      <h4 className="settings-card-sub">{t('Files|VirusTotal')}</h4>
      <div ref={list} className="virustotal-files" tabIndex={-1}>
        {files.length === 0 && <p className="virustotal-files-none">{t('No file checked since SyncR started.')}</p>}
        {files.map((file) => (
          <FileLine key={file.id} file={file} onCancel={() => cancel(file.id)} />
        ))}
      </div>
    </>
  )
}

const COLORS: Record<Tone, string> = { bad: 'var(--text-red)', clean: 'var(--text-green)', none: 'var(--warn)' }

// Never cut: ".exe" says what the file is. A name too long loses its middle.
const ENDING = 12

function FileLine({ file: { id, name, at, view }, onCancel }: { file: VirusTotalCard; onCancel: () => void }) {
  const result = outcome(view)
  const uploading = view.at === 'uploading' ? view : null
  const text = result ? [result.title, result.threat, lineTime(at)].filter(Boolean).join(' · ') : uploading ? uploadingText(uploading.part) : checkingText(at)
  return (
    <div className="settings-row virustotal-file">
      <button className="settings-row-label virustotal-file-open" title={result ? t('Show the result') : t('Show its window')} onClick={() => openVirusTotalCard(id)}>
        {result ? <VirusTotalShield tone={result.tone} size={18} /> : <Spinner size={18} label="" />}
        <span className="virustotal-file-who">
          <bdi className="virustotal-file-name" title={name}>
            <span>{name.slice(0, -ENDING)}</span>
            <span>{name.slice(-ENDING)}</span>
          </bdi>
          <span className="settings-row-desc" style={{ color: result ? COLORS[result.tone] : 'var(--link)' }}>{text}</span>
          {uploading && (
            <span className="phone-send-bar">
              <i style={{ width: `${uploading.part * 100}%` }} />
            </span>
          )}
        </span>
      </button>
      {uploading && (
        <span className="settings-row-control">
          <button className="setting-button" onClick={onCancel}>{t('Cancel')}</button>
        </span>
      )}
    </div>
  )
}

const uploadingText = (part: number) => t('Uploading · {percent}', { percent: percentText(Math.floor(part * 100)) })

function checkingText(since: number) {
  const minutes = Math.floor((Date.now() - since) / 60_000)
  return minutes < 1 ? t('VirusTotal is checking it') : t('VirusTotal is checking it · for {n} min', { n: minutes })
}
