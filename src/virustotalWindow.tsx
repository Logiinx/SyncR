import { StrictMode, useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { createRoot } from 'react-dom/client'
import { invoke } from './invoke'
import './index.css'
import { applyAppearance, currentZoom, loadAppearance } from './appearance'
import { blockBrowserMenu } from './browserMenu'
import CloseButton from './CloseButton'
import CrashBoundary, { type Crash } from './CrashBoundary'
import CrashText from './CrashText'
import ErrorBox from './ErrorBox'
import { fileSize } from './fileSize'
import FileTitle from './FileTitle'
import { percentText, readLanguageAgain, t, useLanguage } from './i18n'
import { startProblemLog } from './problemLog'
import { setUpScrollbars } from './scrollbars'
import Spinner from './Spinner'
import { type Known, type View, outcome, problemText, rescanFirst, TONE_COLORS, uploadingText } from './virustotalAnswer'
import { FoundBy, More, OldResult, UploadQuestion } from './VirusTotalDetails'
import VirusTotalLogo from './VirusTotalLogo'
import VirusTotalShield from './VirusTotalShield'
import { whenDrawn } from './whenDrawn'

// VirusTotal's window (PC, "Analyze with VirusTotal" on a file in Explorer; mockup
// virustotal-module.html, 1A, then virustotal-files.html, 3A): a page of its own in a small window as
// big as what it shows. It only draws how far the file is and sends the clicks: Rust does the work
// (virustotal.rs), so an upload or a check goes on once the window is closed, and the pop-up tells the
// result (VirusTotalPopup.tsx).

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
      return <Working name={name} text={t('Looking it up…')} />
    case 'looking':
      if (file.size > SLOW_TO_READ && view.part < 1) return <Working name={name} text={t('Reading it · {percent}', { percent: percentText(Math.floor(view.part * 100)) })} part={view.part} />
      return <Working name={name} text={t('Looking it up…')} />
    case 'uploading':
      return (
        <>
          <Working name={name} text={uploadingText(view.part)} part={view.part} />
          <div className="dialog-buttons">
            <button onClick={act('cancel')}>{t('Cancel')}</button>
          </div>
        </>
      )
    case 'waiting':
      return (
        <>
          <Working name={name} text={t('VirusTotal is checking it')} />
          <p className="virustotal-wait">{t('This can take a few minutes. You can close this window: SyncR tells you when it’s ready.')}</p>
        </>
      )
    case 'problem': {
      const { title, detail, key } = problemText(view.problem)
      const settings = () => void invoke('virustotal_settings').catch(console.error)
      const action = key ? { label: t('Open settings'), onClick: settings } : { label: t('Try again'), onClick: act('look') }
      return (
        <>
          <h2 className="virustotal-name"><FileTitle name={name} /></h2>
          <ErrorBox title={title} detail={detail} tooltip={view.problem.detail} action={action} />
        </>
      )
    }
    case 'answer':
      return view.answer.kind === 'known' ? <Result file={file} answer={view.answer} /> : <Unknown file={file} tooBig={view.answer.tooBig} />
  }
}

// The file is the title, like its card (user: 3A): an icon beside it, what's going on or the answer under it
const Main = ({ icon, name, children }: { icon: ReactNode; name: string; children: ReactNode }) => (
  <div className="virustotal-main">
    {icon}
    <div>
      <h2><FileTitle name={name} /></h2>
      {children}
    </div>
  </div>
)

const Working = ({ name, text, part }: { name: string; text: string; part?: number }) => (
  <Main icon={<Spinner size={26} label="" />} name={name}>
    <small>{text}</small>
    {part !== undefined && (
      <div className="phone-send-bar">
        <i style={{ width: `${part * 100}%` }} />
      </div>
    )}
  </Main>
)

// The answer in its color, what was found, then more about it
function Answered({ file: { name, view }, more }: { file: Picked; more: ReactNode }) {
  const result = outcome(view)
  if (!result) return null
  return (
    <Main icon={<VirusTotalShield tone={result.tone} size={26} />} name={name}>
      <div className="virustotal-answer" style={{ color: TONE_COLORS[result.tone] }}>{result.title}</div>
      {result.threat && <div className="virustotal-threat">{result.threat}</div>}
      {more && <small>{more}</small>}
    </Main>
  )
}

// Rescan stays on the right, blue when it's what to do (user: the buttons never change places)
function Result({ file, answer }: { file: Picked; answer: Known }) {
  return (
    <>
      <Answered file={file} more={<More answer={answer} />} />
      <FoundBy answer={answer} />
      <OldResult answer={answer} />
      <div className="dialog-buttons">
        <button onClick={act('page')}>{t('Open its page')}</button>
        <button className={rescanFirst(answer) ? 'primary' : undefined} onClick={act('rescan')}>{t('Rescan')}</button>
      </div>
    </>
  )
}

function Unknown({ file, tooBig }: { file: Picked; tooBig: boolean }) {
  const ask = !tooBig && file.upload
  return (
    <>
      <Answered file={file} more={fileSize(file.size)} />
      <UploadQuestion tooBig={tooBig} allowed={file.upload} />
      <div className="dialog-buttons">
        <button onClick={close}>{ask ? t('Cancel') : t('Close')}</button>
        {ask && <button className="primary" onClick={act('upload')}>{t('Upload')}</button>}
      </div>
    </>
  )
}

const Crashed = ({ crash }: { crash: Crash }) => (
  <Frame>
    <CrashText crash={crash} title={t('This window ran into a problem')} text={t('The rest of SyncR still works.')}>
      <button className="setting-button primary" onClick={close}>
        {t('Close')}
      </button>
    </CrashText>
  </Frame>
)

startProblemLog()
applyAppearance(loadAppearance())
setUpScrollbars()
blockBrowserMenu()
createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <CrashBoundary fallback={(crash) => <Crashed crash={crash} />}>
      <VirusTotal />
    </CrashBoundary>
  </StrictMode>,
)
