import { StrictMode, useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { createRoot } from 'react-dom/client'
import { invoke } from '@tauri-apps/api/core'
import { ShieldAlert, ShieldCheck, ShieldQuestionMark } from 'lucide-react'
import './index.css'
import { applyAppearance, currentZoom, loadAppearance } from './appearance'
import { blockBrowserMenu } from './browserMenu'
import CloseButton from './CloseButton'
import CrashBoundary from './CrashBoundary'
import ErrorBox from './ErrorBox'
import { fileSize } from './fileSize'
import { percentText, readLanguageAgain, t, useLanguage } from './i18n'
import { startProblemLog } from './problemLog'
import { fillIn } from './richText'
import { setUpScrollbars } from './scrollbars'
import Spinner from './Spinner'
import { type Answer, type Known, type Problem, checkedWhen, isOld, problemText, threatText, verdict, verdictDetail, verdictTitle } from './virustotalAnswer'
import VirusTotalLogo from './VirusTotalLogo'
import { whenDrawn } from './whenDrawn'

// VirusTotal's window (PC, "Analyze with VirusTotal" on a file in Explorer; mockup
// virustotal-module.html, 1A): a page of its own in a small window as big as what it shows
// (virustotal.rs). It asks for the file Explorer gave, looks it up, and sends it only after a click
// on Upload. Closing it stops whatever runs.

declare global {
  interface Window {
    virusTotalFile?: () => void // called by Rust (tell_page in virustotal.rs): another file
    virusTotalReady?: () => void // unlocked, or the key or a setting changed
    virusTotalProgress?: (id: number, stage: 'reading' | 'uploading' | 'waiting', part: number) => void
  }
}

interface Picked {
  id: number
  name: string
  size: number
  upload: boolean // may be sent (Settings)
}

type View =
  | { at: 'looking' | 'uploading'; part: number } // part: 0 to 1
  | { at: 'waiting' }
  | { at: 'answer'; answer: Answer }
  | { at: 'problem'; problem: Problem }

const WIDTH = 380
const SLOW_TO_READ = 200 * 1024 * 1024 // bigger than this, reading it takes long enough to show how far it is

let showing: number | null = null // the file in the window: an answer about an older one is left out

const close = () => void invoke('virustotal_close', { id: showing }).catch(console.error)

function VirusTotal() {
  useLanguage()
  const [file, setFile] = useState<Picked | null>(null)
  const [view, setView] = useState<View>({ at: 'looking', part: 0 })
  const problem = useRef<Problem['why'] | null>(null) // the one shown, for virusTotalReady

  const run = useCallback((id: number, command: 'virustotal_look' | 'virustotal_upload' | 'virustotal_rescan') => {
    problem.current = null
    setView(command === 'virustotal_rescan' ? { at: 'waiting' } : { at: command === 'virustotal_look' ? 'looking' : 'uploading', part: 0 })
    invoke<Answer>(command, { id }).then(
      (answer) => id === showing && setView({ at: 'answer', answer }),
      (error: Problem | string) => {
        const failed: Problem = typeof error === 'string' ? { why: 'other', detail: error } : error
        if (id !== showing || failed.why === 'stopped') return
        if (failed.why === 'other' || failed.why === 'slow') console.error(`VirusTotal: ${failed.why}`) // i18n-ok: only logged
        problem.current = failed.why
        setView({ at: 'problem', problem: failed })
      },
    )
  }, [])

  // The look and language are read again each time: they may have changed since the last file
  const take = useCallback(async (again: boolean) => {
    applyAppearance(loadAppearance())
    readLanguageAgain()
    const picked = await invoke<Picked | null>('virustotal_file')
    if (!picked) return
    setFile(picked)
    if (picked.id === showing && !again) return
    showing = picked.id
    run(picked.id, 'virustotal_look')
  }, [run])

  useEffect(() => {
    const start = (again: boolean) => void take(again).catch(console.error)
    window.virusTotalFile = () => start(false)
    window.virusTotalReady = () => start(['locked', 'no-key', 'key'].includes(problem.current ?? ''))
    window.virusTotalProgress = (id, stage, part) => {
      if (id !== showing) return
      if (stage === 'waiting') setView({ at: 'waiting' })
      // One that comes after the end of its step changes nothing
      else setView((now) => (now.at === (stage === 'reading' ? 'looking' : 'uploading') ? { at: now.at, part } : now))
    }
    start(false)
    return () => {
      window.virusTotalFile = undefined
      window.virusTotalReady = undefined
      window.virusTotalProgress = undefined
    }
  }, [take])

  if (!file) return null
  return (
    <Frame>
      <Content
        file={file}
        view={view}
        look={() => run(file.id, 'virustotal_look')}
        upload={() => run(file.id, 'virustotal_upload')}
        rescan={() => run(file.id, 'virustotal_rescan')}
      />
    </Frame>
  )
}

// The window's top, and its size: as tall as what's in it
function Frame({ children }: { children: ReactNode }) {
  const box = useRef<HTMLDivElement>(null)
  const sent = useRef<string | null>(null) // the last size; null: not drawn yet, the window still hidden
  const fit = useCallback(() => {
    if (!box.current) return
    const size = { width: WIDTH * currentZoom(), height: Math.ceil(box.current.getBoundingClientRect().height) }
    const color = getComputedStyle(document.documentElement).getPropertyValue('--bg-overlay').trim()
    const now = `${size.width} ${size.height} ${color}`
    if (now === sent.current) return
    sent.current = now
    invoke('virustotal_size', { ...size, color }).catch(console.error)
  }, [])
  // At each change shown, not from a ResizeObserver: it says nothing while the window isn't drawn
  useLayoutEffect(() => {
    if (sent.current !== null) fit()
  })
  useEffect(() => {
    whenDrawn(fit)
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && close()
    addEventListener('keydown', onKey)
    return () => removeEventListener('keydown', onKey)
  }, [fit])
  return (
    <div ref={box} className="virustotal">
      <header className="virustotal-head" data-tauri-drag-region>
        <VirusTotalLogo />
        {/* i18n-ok: its name */}
        <span data-tauri-drag-region>VirusTotal</span>
        <CloseButton onClick={close} />
      </header>
      {children}
    </div>
  )
}

function Content({ file, view, look, upload, rescan }: { file: Picked; view: View; look: () => void; upload: () => void; rescan: () => void }) {
  const name = file.name
  switch (view.at) {
    case 'looking':
      if (file.size > SLOW_TO_READ && view.part < 1) return <Progress text={t('Reading {name}…', { name })} part={view.part} />
      return <Working text={t('Looking up {name}…', { name })} />
    case 'uploading':
      return (
        <>
          <Progress text={t('Uploading {name}…', { name })} part={view.part} />
          <div className="dialog-buttons">
            <button onClick={close}>{t('Cancel')}</button>
          </div>
        </>
      )
    case 'waiting':
      return (
        <>
          <Working text={t('VirusTotal is checking {name}…', { name })} />
          <p>{t('This can take a few minutes. If you close this window, analyze the file again later to see the result.')}</p>
        </>
      )
    case 'problem': {
      const { title, detail, key } = problemText(view.problem)
      const settings = () => void invoke('virustotal_settings').catch(console.error)
      const action = key ? { label: t('Open settings'), onClick: settings } : { label: t('Try again'), onClick: look }
      return (
        <>
          <div className="virustotal-name"><bdi>{name}</bdi></div>
          <ErrorBox title={title} detail={detail} tooltip={view.problem.detail} action={action} />
        </>
      )
    }
    case 'answer':
      return view.answer.kind === 'known' ? <Result file={file} answer={view.answer} rescan={rescan} /> : <Unknown file={file} tooBig={view.answer.tooBig} upload={upload} />
  }
}

const Working = ({ text }: { text: string }) => (
  <div className="virustotal-working">
    <Spinner label="" />
    <span>{text}</span>
  </div>
)

const Progress = ({ text, part }: { text: string; part: number }) => (
  <div>
    <div className="virustotal-progress">
      <span>{text}</span>
      <span>{percentText(Math.floor(part * 100))}</span>
    </div>
    <div className="phone-send-bar">
      <i style={{ width: `${part * 100}%` }} />
    </div>
  </div>
)

// The shield, what it means, what was found, and the file's name with more about it
const Main = ({ icon, title, threat, name, more }: { icon: ReactNode; title: string; threat?: string | null; name: string; more: ReactNode }) => (
  <div className="virustotal-main">
    {icon}
    <div>
      <h2>{title}</h2>
      {threat && <div className="virustotal-threat">{threat}</div>}
      <small><bdi>{name}</bdi>{more && <> · {more}</>}</small>
    </div>
  </div>
)

// Rescan stays on the right, blue when it's what to do (user: the buttons never change places)
function Result({ file, answer, rescan }: { file: Picked; answer: Known; rescan: () => void }) {
  const result = verdict(answer)
  const old = isOld(answer)
  const detail = verdictDetail(answer)
  const when = checkedWhen(answer)
  const icon = {
    bad: <ShieldAlert size={26} color="var(--error)" />,
    clean: <ShieldCheck size={26} color="var(--text-green)" />,
    none: <ShieldQuestionMark size={26} color="var(--warn)" />,
  }[result]
  return (
    <>
      <Main icon={icon} title={verdictTitle(answer)} threat={threatText(answer)} name={file.name} more={old && detail && when ? fillIn(detail, when, <span className="virustotal-old">{when}</span>) : detail} />
      {answer.names.length > 0 && (
        <ul className="virustotal-found">
          {answer.names.map(({ by, what }) => (
            <li key={by}>
              <span>{by}</span>
              <span>{what || t('Suspicious|file')}</span>
            </li>
          ))}
        </ul>
      )}
      {old && <p className="virustotal-old">{t('This result is old: antivirus programs may know more now.')}</p>}
      <div className="dialog-buttons">
        <button onClick={() => void invoke('virustotal_page', { id: file.id }).catch(console.error)}>{t('Open its page')}</button>
        <button className={old || result === 'none' ? 'primary' : undefined} onClick={rescan}>{t('Rescan')}</button>
      </div>
    </>
  )
}

function Unknown({ file, tooBig, upload }: { file: Picked; tooBig: boolean; upload: () => void }) {
  const ask = !tooBig && file.upload
  return (
    <>
      <Main icon={<ShieldQuestionMark size={26} color="var(--warn)" />} title={t('Not known yet')} name={file.name} more={fileSize(file.size)} />
      {ask && <p>{t('Upload it? VirusTotal shares uploaded files and their names with its partners, so don’t send anything private.')}</p>}
      {!ask && <p>{tooBig ? t('It’s too big to upload to VirusTotal.') : t('Uploading files is off in Settings.')}</p>}
      <div className="dialog-buttons">
        <button onClick={close}>{ask ? t('Cancel') : t('Close')}</button>
        {ask && <button className="primary" onClick={upload}>{t('Upload')}</button>}
      </div>
    </>
  )
}

const Crashed = () => (
  <Frame>
    <ErrorBox title={t('This window ran into a problem')} detail={t('The rest of SyncR still works.')} action={{ label: t('Close'), onClick: close }} />
  </Frame>
)

startProblemLog()
applyAppearance(loadAppearance())
setUpScrollbars()
blockBrowserMenu()
createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <CrashBoundary fallback={() => <Crashed />}>
      <VirusTotal />
    </CrashBoundary>
  </StrictMode>,
)
