import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { ChevronDown, FolderOpen } from 'lucide-react'
import { ENDING } from './cutMiddle'
import { lineTime } from './dates'
import { ErrorLine } from './ErrorBox'
import { fileSize } from './fileSize'
import { t } from './i18n'
import Spinner from './Spinner'
import { useVirusTotal } from './virustotal'
import { outcome, problemText, rescanFirst, TONE_COLORS, uploadingText, type View } from './virustotalAnswer'
import {
  cancelVirusTotalUpload, closeVirusTotalCard, lookVirusTotalAgain, openVirusTotalPage, rescanVirusTotal, setVirusTotalListShown,
  showVirusTotalFolder, uploadToVirusTotal, useVirusTotalFiles, type VirusTotalCard,
} from './virustotalCards'
import { FoundBy, More, OldResult, UploadQuestion } from './VirusTotalDetails'
import VirusTotalShield from './VirusTotalShield'

// Settings → VirusTotal → Files (mockups virustotal-files.html 1B, virustotal-expand.html 1A 2A 3A): the
// uploads and checks going on, then the last results since SyncR started (Rust keeps them,
// virustotal_jobs.rs). A click opens a line in place, never its window; one open at a time.
export default function VirusTotalFiles() {
  const files = useVirusTotalFiles()
  const list = useRef<HTMLDivElement>(null)
  const [open, setOpen] = useState<number | null>(null)
  const checking = files.some(({ view }) => view.at === 'waiting')
  // "for 3 min" goes on
  const [, setTick] = useState(0)
  useEffect(() => {
    if (!checking) return
    const timer = window.setInterval(() => setTick((n) => n + 1), 15_000)
    return () => window.clearInterval(timer)
  }, [checking])

  useEffect(() => {
    setVirusTotalListShown(true)
    return () => setVirusTotalListShown(false)
  }, [])

  // Checked again, its line goes to the top of the list: it stays in view
  const follow = useRef(false)
  const place = files.findIndex(({ id }) => id === open)
  useLayoutEffect(() => {
    if (follow.current && place >= 0) list.current?.children[place]?.scrollIntoView({ block: 'nearest' })
    follow.current = false
  }, [open, place])

  function toggle(id: number) {
    follow.current = true
    setOpen(open === id ? null : id)
    if (open !== id) closeVirusTotalCard(id) // seen here
  }

  // The button clicked goes: the focus stays in Settings, so Escape still closes it
  function act(what: (id: number) => void, id: number) {
    list.current?.focus({ preventScroll: true })
    follow.current = true
    what(id)
  }

  return (
    <>
      <h4 className="settings-card-sub">{t('Files|VirusTotal')}</h4>
      <div ref={list} className="virustotal-files" tabIndex={-1}>
        {files.length === 0 && <p className="virustotal-files-none">{t('No file checked since SyncR started.')}</p>}
        {files.map((file) => (
          <FileLine key={file.id} file={file} open={file.id === open} onOpen={() => toggle(file.id)} act={(what) => act(what, file.id)} />
        ))}
      </div>
    </>
  )
}

type Act = (what: (id: number) => void) => void

// A name too long loses its middle, never its end: ".exe" says what the file is
function FileLine({ file, open, onOpen, act }: { file: VirusTotalCard; open: boolean; onOpen: () => void; act: Act }) {
  const { id, name, at, view } = file
  const [noFolder, setNoFolder] = useState(false)
  const result = outcome(view)
  const uploading = view.at === 'uploading' ? view : null
  const text = result ? [result.title, result.threat, lineTime(at)].filter(Boolean).join(' · ') : goingText(view, at)
  return (
    <div className="virustotal-file">
      <div className="settings-row">
        <button className="settings-row-label virustotal-file-open" aria-expanded={open} onClick={onOpen}>
          <ChevronDown size={14} className={`app-rule-chevron${open ? '' : ' closed'}`} />
          {result ? <VirusTotalShield tone={result.tone} size={18} /> : <Spinner size={18} label="" />}
          <span className="virustotal-file-who">
            <bdi className="virustotal-file-name" title={name}>
              <span>{name.slice(0, -ENDING)}</span>
              <span>{name.slice(-ENDING)}</span>
            </bdi>
            <span className="settings-row-desc" style={{ color: result ? TONE_COLORS[result.tone] : 'var(--link)' }}>{text}</span>
            {noFolder && <span className="settings-row-desc"><ErrorLine>{t('Couldn’t open it: moved or deleted?')}</ErrorLine></span>}
            {uploading && (
              <span className="phone-send-bar">
                <i style={{ width: `${uploading.part * 100}%` }} />
              </span>
            )}
          </span>
        </button>
        <span className="settings-row-control">
          {uploading && <button className="setting-button" onClick={() => act(cancelVirusTotalUpload)}>{t('Cancel')}</button>}
          <button className="icon-button" title={t('Show in folder')} onClick={() => showVirusTotalFolder(id).then(() => setNoFolder(false), () => setNoFolder(true))}>
            <FolderOpen size={16} />
          </button>
        </span>
      </div>
      {open && (
        <div className="virustotal-file-more">
          <Details file={file} act={act} />
        </div>
      )}
    </div>
  )
}

function goingText(view: View, since: number) {
  if (view.at === 'uploading') return uploadingText(view.part)
  if (view.at !== 'waiting') return t('Looking it up…')
  const minutes = Math.floor((Date.now() - since) / 60_000)
  return minutes < 1 ? t('VirusTotal is checking it') : t('VirusTotal is checking it · for {n} min', { n: minutes })
}

// The open line: what its window says, with its buttons
function Details({ file: { id, size, view }, act }: { file: VirusTotalCard; act: Act }) {
  const { upload } = useVirusTotal()
  const page = <button className="setting-button" onClick={() => openVirusTotalPage(id)}>{t('Open its page')}</button>
  switch (view.at) {
    case 'uploading':
    case 'waiting':
      return (
        <>
          <small>{t('This can take a few minutes. SyncR tells you when it’s ready.')}</small>
          {view.at === 'waiting' && <div className="virustotal-file-buttons">{page}</div>}
        </>
      )
    case 'problem': {
      const { detail } = problemText(view.problem)
      return (
        <>
          {/* A refused key: "Check it in Settings", and it's right above */}
          {detail && view.problem.why !== 'key' && <small title={view.problem.detail || undefined}>{detail}</small>}
          <div className="virustotal-file-buttons">
            <button className="setting-button" onClick={() => act(lookVirusTotalAgain)}>{t('Try again')}</button>
          </div>
        </>
      )
    }
    case 'answer': {
      const { answer } = view
      if (answer.kind === 'unknown')
        return (
          <>
            <small>{fileSize(size)}</small>
            <UploadQuestion tooBig={answer.tooBig} allowed={upload} />
            {upload && !answer.tooBig && (
              <div className="virustotal-file-buttons">
                <button className="setting-button primary" onClick={() => act(uploadToVirusTotal)}>{t('Upload')}</button>
              </div>
            )}
          </>
        )
      return (
        <>
          <small><More answer={answer} /></small>
          <FoundBy answer={answer} />
          <OldResult answer={answer} />
          <div className="virustotal-file-buttons">
            {page}
            <button className={`setting-button${rescanFirst(answer) ? ' primary' : ''}`} onClick={() => act(rescanVirusTotal)}>{t('Rescan')}</button>
          </div>
        </>
      )
    }
    default:
      return null
  }
}
