import { useEffect, useRef, useState, type ReactNode } from 'react'
import { TriangleAlert } from 'lucide-react'
import { usePage } from './animations'
import CrashBoundary, { type Crash } from './CrashBoundary'
import { savePendingEdits, savesDone } from './db'
import { t, useLanguage } from './i18n'
import { restartIfInTray } from './trayRestart'
import UpdateButton from './UpdateButton'
import { useCopy } from './useCopy'
import Window from './Window'
import WindowControls from './WindowControls'

// What shows in place of something that crashed (mockup crash-message.html, A): plain, in the
// middle, the same for the whole window, a tab's page or a side panel. Nothing is sent anywhere:
// "Copy details" puts the error's text in the clipboard.

export type CrashPart = 'games' | 'reminders' | 'mail' | 'video' | 'purifier' | 'note' | 'page' | 'notes-list' | 'board' | 'settings' | 'window' | 'popup'

function partTitle(part: CrashPart) {
  switch (part) {
    case 'games': return t('Games ran into a problem')
    case 'reminders': return t('Reminders ran into a problem')
    case 'mail': return t('Mail ran into a problem')
    case 'video': return t('Video ran into a problem')
    case 'purifier': return t('Air purifier ran into a problem')
    case 'note': return t('This note ran into a problem')
    case 'page': return t('This page ran into a problem')
    case 'notes-list': return t('The notes list ran into a problem')
    case 'board': return t('The Board ran into a problem')
    case 'settings': return t('Settings ran into a problem')
    case 'window': return t('This window ran into a problem')
    case 'popup': return t('This pop-up ran into a problem')
  }
}

function Message(props: { crash: Crash; title: string; text: string; small?: boolean; children: ReactNode }) {
  const { state, copy } = useCopy(props.crash.details)
  return (
    <div className={props.small ? 'crash-message small' : 'crash-message'} role="alert">
      <TriangleAlert className="crash-icon" size={props.small ? 20 : 24} strokeWidth={1.6} />
      <h2>{props.title}</h2>
      <p>{props.text}</p>
      <div className="crash-buttons">
        {props.children}
        {/* Both texts in one place, so the button keeps its width when it says "Copied" */}
        <button className="setting-button crash-copy" onClick={copy}>
          <span className={state ? 'away' : undefined}>{t('Copy details')}</span>
          {state && <span>{state === 'copied' ? t('Copied') : t('Not copied')}</span>}
        </button>
      </div>
    </div>
  )
}

const TryAgain = ({ crash }: { crash: Crash }) => (
  <button className="setting-button primary" onClick={crash.retry}>
    {t('Try again')}
  </button>
)

// ---------- The whole window ----------

// Set by our Restart (sessionStorage: gone once SyncR is closed)
const RESTARTED_KEY = 'syncr.restartedAfterCrash'
const AGAIN_MS = 60_000 // a crash this soon after our Restart: offers to close the tabs
const SAVE_MS = 3000 // a save that hangs doesn't hold the restart longer

async function restart(closeTabs: boolean) {
  const saved = savePendingEdits().catch(console.error).then(savesDone)
  await Promise.race([saved, new Promise((done) => setTimeout(done, SAVE_MS))])
  try {
    sessionStorage.setItem(RESTARTED_KEY, '1')
    if (closeTabs) for (const key of ['syncr.tabs', 'syncr.activeTab', 'syncr.pinnedTabs']) localStorage.removeItem(key)
  } catch (error) {
    console.error(error) // storage blocked: restarts anyway
  }
  location.reload()
}

function restartedBefore() {
  try {
    return sessionStorage.getItem(RESTARTED_KEY) !== null
  } catch {
    return false
  }
}

// Everything crashed. The window's buttons and the update button stay: an update may be the fix.
export function CrashScreen({ crash }: { crash: Crash }) {
  useLanguage()
  const [again] = useState(() => crash.ranFor < AGAIN_MS && restartedBefore())
  const [restarting, setRestarting] = useState(false)
  useEffect(() => restartIfInTray(() => void restart(false)), [])
  const go = (closeTabs: boolean) => {
    setRestarting(true)
    void restart(closeTabs)
  }
  return (
    <div className="lock-screen">
      <header className="lock-screen-bar" data-tauri-drag-region>
        <CrashBoundary fallback={() => null}>
          <UpdateButton />
        </CrashBoundary>
        <WindowControls />
      </header>
      <div className="lock-screen-body" data-tauri-drag-region>
        <Message
          crash={crash}
          title={again ? t('SyncR ran into a problem again') : t('SyncR ran into a problem')}
          text={again ? t('Closing the open tabs may help. Nothing is deleted.') : t('Your notes are safe. Restarting usually fixes it.')}
        >
          {again && (
            <button className="setting-button primary" disabled={restarting} onClick={() => go(true)}>
              {t('Close tabs and restart')}
            </button>
          )}
          <button className={again ? 'setting-button' : 'setting-button primary'} disabled={restarting} onClick={() => go(false)}>
            {t('Restart')}
          </button>
        </Message>
      </div>
    </div>
  )
}

// ---------- One part, the rest keeps working ----------

// A tab's page
export function CrashPage({ crash, part }: { crash: Crash; part: CrashPart }) {
  const ref = useRef<HTMLElement>(null)
  usePage(ref)
  return (
    <main className="page crash-page" ref={ref}>
      <Message crash={crash} title={partTitle(part)} text={t('The rest of SyncR still works.')}>
        <TryAgain crash={crash} />
      </Message>
    </main>
  )
}

// A side panel (the Board, the notes list). className: the panel's own. children: its button to close it.
export function CrashPanel(props: {
  crash: Crash
  part: CrashPart
  className: string
  width?: number
  onHover?: (over: boolean) => void
  onClose: () => void
  children?: ReactNode
}) {
  return (
    <>
      <div className="backdrop" onClick={props.onClose} />
      <aside
        className={`${props.className} crash-panel`}
        style={props.width ? ({ '--board-width': `${props.width}px` } as React.CSSProperties) : undefined}
        onPointerEnter={(e) => e.pointerType === 'mouse' && props.onHover?.(true)}
        onPointerLeave={() => props.onHover?.(false)}
      >
        {props.children}
        <Message crash={props.crash} title={partTitle(props.part)} text={t('The rest still works.')} small>
          <TryAgain crash={props.crash} />
        </Message>
      </aside>
    </>
  )
}

const AT_ONCE_MS = 2000

// Something that opens over the app (Settings, a picture, What's new…). Without onClose, closing
// draws the part anew, ready for its next use; if that crashes at once, the whole window's message
// shows instead of this one coming back without end.
export function CrashWindow({ crash, part, onClose }: { crash: Crash; part: CrashPart; onClose?: () => void }) {
  if (!onClose && crash.tries > 0 && crash.ranFor < AT_ONCE_MS) throw crash.error
  const close = onClose ?? crash.retry
  return (
    <Window className="dialog" label={partTitle(part)} onClose={close}>
      <Message crash={crash} title={partTitle(part)} text={t('The rest of SyncR still works.')}>
        <button className="setting-button primary" onClick={close}>
          {t('Close')}
        </button>
      </Message>
    </Window>
  )
}

// Inside a pop-up window (ReminderPopup.tsx sizes the window to it)
export function CrashCard({ crash }: { crash: Crash }) {
  return (
    <Message crash={crash} title={partTitle('popup')} text={t('The rest of SyncR still works.')}>
      <TryAgain crash={crash} />
    </Message>
  )
}
