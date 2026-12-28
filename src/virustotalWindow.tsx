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
import { type Known, type View, checkedWhen, isOld, problemText, threatText, verdict, verdictDetail, verdictTitle } from './virustotalAnswer'
import VirusTotalLogo from './VirusTotalLogo'
import { whenDrawn } from './whenDrawn'

// VirusTotal's window (PC, "Analyze with VirusTotal" on a file in Explorer; mockup
// virustotal-module.html, 1A): a page of its own in a small window as big as what it shows. It only
// draws how far the file is and sends the clicks: Rust does the work (virustotal.rs), so an upload or
// a check goes on once the window is closed, and the pop-up tells the result (VirusTotalPopup.tsx).

declare global {
  interface Window {
    virusTotalChanged?: () => void // called by Rust (tell_window in virustotal.rs): another file, or a new step
  }
}

interface Picked {
  id: number
  name: string
  size: number
  upload: boolean // may be sent (Settings)
  view: View
}

const WIDTH = 380
const SLOW_TO_READ = 200 * 1024 * 1024 // bigger than this, reading it takes long enough to show how far it is

let showing: number | null = null // the file in the window: a click never acts on the next one
let asked = 0 // only the newest answer counts

const act = (command: 'close' | 'cancel' | 'look' | 'upload' | 'rescan' | 'page') => () =>
  void invoke(`virustotal_${command}`, { id: showing }).catch(console.error)
const close = act('close')

function VirusTotal() {
  useLanguage()
  const [file, setFile] = useState<Picked | null>(null)

  const take = useCallback(async () => {
    const ask = ++asked
    const picked = await invoke<Picked | null>('virustotal_file')
    if (!picked || ask !== asked) return
    if (picked.id !== showing) {
      // The look and language may have changed since the last file
      applyAppearance(loadAppearance())
      readLanguageAgain()
      showing = picked.id
    }
    setFile(picked)
  }, [])

  useEffect(() => {
    window.virusTotalChanged = () => void take().catch(console.error)
    window.virusTotalChanged()
    return () => {
      window.virusTotalChanged = undefined
    }
  }, [take])

  if (!file) return null
  return (
    <Frame>
      <Content file={file} />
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

function Content({ file }: { file: Picked }) {
  const { name, view } = file
  switch (view.at) {
    case 'new':
      return <Working text={t('Looking up {name}…', { name })} />
    case 'looking':
      if (file.size > SLOW_TO_READ && view.part < 1) return <Progress text={t('Reading {name}…', { name })} part={view.part} />
      return <Working text={t('Looking up {name}…', { name })} />
    case 'uploading':
      return (
        <>
          <Progress text={t('Uploading {name}…', { name })} part={view.part} />
          <div className="dialog-buttons">
            <button onClick={act('cancel')}>{t('Cancel')}</button>
          </div>
        </>
      )
    case 'waiting':
      return (
        <>
          <Working text={t('VirusTotal is checking {name}…', { name })} />
          <p>{t('This can take a few minutes. You can close this window: SyncR tells you when it’s ready.')}</p>
        </>
      )
    case 'problem': {
      const { title, detail, key } = problemText(view.problem)
      const settings = () => void invoke('virustotal_settings').catch(console.error)
      const action = key ? { label: t('Open settings'), onClick: settings } : { label: t('Try again'), onClick: act('look') }
      return (
        <>
          <div className="virustotal-name"><bdi>{name}</bdi></div>
          <ErrorBox title={title} detail={detail} tooltip={view.problem.detail} action={action} />
        </>
      )
    }
    case 'answer':
      return view.answer.kind === 'known' ? <Result file={file} answer={view.answer} /> : <Unknown file={file} tooBig={view.answer.tooBig} />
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
function Result({ file, answer }: { file: Picked; answer: Known }) {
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
        <button onClick={act('page')}>{t('Open its page')}</button>
        <button className={old || result === 'none' ? 'primary' : undefined} onClick={act('rescan')}>{t('Rescan')}</button>
      </div>
    </>
  )
}

function Unknown({ file, tooBig }: { file: Picked; tooBig: boolean }) {
  const ask = !tooBig && file.upload
  return (
    <>
      <Main icon={<ShieldQuestionMark size={26} color="var(--warn)" />} title={t('Not known yet')} name={file.name} more={fileSize(file.size)} />
      {ask && <p>{t('Upload it? VirusTotal shares uploaded files and their names with its partners, so don’t send anything private.')}</p>}
      {!ask && <p>{tooBig ? t('It’s too big to upload to VirusTotal.') : t('Uploading files is off in Settings.')}</p>}
      <div className="dialog-buttons">
        <button onClick={close}>{ask ? t('Cancel') : t('Close')}</button>
        {ask && <button className="primary" onClick={act('upload')}>{t('Upload')}</button>}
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
