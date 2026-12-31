import { StrictMode, type ReactNode } from 'react'
import { createRoot } from 'react-dom/client'
import './fonts.css'
import './index.css'
import App from './App.tsx'
import { applyAppearance, applyBackground, loadAppearance } from './appearance'
import { endLeftoverMoving, popupPageOf } from './popupWindow'
import ReminderPopup, { PhonePopup, PopupCrash } from './ReminderPopup'
import { setUpScrollbars } from './scrollbars'
import { setUpBoardTab } from './boardTab'
import { startClosingAnimations } from './animations'
import { startMenuPresses } from './menuPress'
import { loadSecrets } from './secrets'
import { prepareLocalDb, receiveLocalKey } from './localDb'
import KeyMissing from './KeyMissing'
import BackToApp from './BackToApp'
import CrashBoundary from './CrashBoundary'
import { CrashScreen } from './CrashMessage'
import { appSignInLink } from './signIn'
import LockScreen from './LockScreen'
import LockCover from './LockCover'
import { startAppLock, unlocked } from './appLock'
import { followLanguageChoice, startTrayTexts } from './language'
import { followTabColors } from './tabColors'
import { followSectionColors, followSectionOrder } from './videoSections'
import { followLinkSites } from './linkPreviews'
import { startMouseBattery } from './mouseBattery'
import { startBlackScreen } from './blackScreen'
import { startShortcuts } from './shortcuts'
import { startBadge } from './badge'
import { lockQuickCard, startQuickCard } from './quickCardSave'
import { startSharedCards } from './sharedCards'
import { followLanguageApps, startKeyboardLanguage } from './keyboardLanguage'
import { followWindowLayout } from './windowLayout'
import { startHardware } from './hardware'
import { keepHardwareApps, startHardwareApps } from './hardwareApps'
import { startPerformanceOverlay } from './performanceOverlay'
import { startSpotify } from './spotify'
import { startAirPurifier } from './purifierLive'
import { startPurifierQueue } from './purifierQueueRun'
import { startPurifierStrip } from './purifierStrip'
import { startVirusTotal } from './virustotal'
import { showTray } from './desktop'
import { blockBrowserMenu } from './browserMenu'
import { blockHiddenUndo } from './hiddenUndo'
import { isPcApp } from './platform'
import { startProblemLog } from './problemLog'
import { startPhoneLink } from './phoneLink'
import { startPhoneQueues } from './phoneQueues'
import { startPhoneClipboard } from './phoneClipboard'
import { startPhoneFiles } from './phoneFiles'
import { startPhoneReceived } from './phoneReceived'
import { renewTokenEarly, warmConnections } from './dropbox'

// The desktop pop-up windows (reminders etc., the phone's own) load this same page (popupWindow.ts)
const popupPage = popupPageOf() // the reminder pop-up, or the phone's own one
const isPopup = popupPage !== null

startProblemLog() // first: what fails from here on is kept

// Before the first paint, so the app never shows at the wrong size.
// Not in the pop-up: it measures itself in plain pixels to size its window (only the background).
if (!isPopup) applyAppearance(loadAppearance())
else {
  document.documentElement.classList.add('popup-page')
  applyBackground(loadAppearance())
}
startMenuPresses()
setUpScrollbars()
blockBrowserMenu()
if (!isPopup) blockHiddenUndo()
setUpBoardTab()
// Not in the pop-up: it sizes its window from its cards, a closing one would still count
if (!isPopup) startClosingAnimations()
if (!isPopup) startTrayTexts()
if (!isPopup) showTray()
if (!isPopup) startMouseBattery()
if (!isPopup) startShortcuts()
if (!isPopup) startBlackScreen()
if (!isPopup) startBadge()
if (!isPopup) startKeyboardLanguage()
if (!isPopup) startHardware()
if (!isPopup) startHardwareApps()
if (!isPopup) startSpotify()
if (!isPopup) endLeftoverMoving() // the phone pop-up's Move by hand frame, left from a crash
// The sign-ins are decrypted first, both windows read them. On the PC that can take a moment
// at start (Windows), so the side panels' second without animation counts from the first draw.
// Then the PC's local database gets its key, or is moved into the encrypted one (localDb.ts).
// PIN lock on: the lock screen first, the app in its place once unlocked (LockScreen.tsx).
// The pop-up gets the key from the main window instead (PIN lock on, receiveLocalKey).
// A sign-in started by the Android app came back to this web page: it only hands it to the app.
const backToApp = appSignInLink()
// A page crashed while drawing: a message with Restart, not an empty window (CrashMessage.tsx)
const page = (name: string, content: ReactNode) => (
  <StrictMode>
    <CrashBoundary key={name} fallback={(crash) => <CrashScreen crash={crash} />}>{content}</CrashBoundary>
  </StrictMode>
)
if (backToApp) createRoot(document.getElementById('root')!).render(page('back-to-app', <BackToApp link={backToApp} />))
else void loadSecrets().then(() => prepareLocalDb(isPopup)).then(async (state) => {
  if (state === 'moved') return location.reload() // opens the new database
  if (state === 'key-missing' && isPopup) return
  if (state === 'locked' && isPopup) {
    await receiveLocalKey()
    state = 'ready'
  }
  const root = createRoot(document.getElementById('root')!)
  // Side panels slide in only when opened, not when the app starts with them open (useSlideIn)
  const ready = () => setTimeout(() => document.documentElement.classList.add('ready'), 1000)
  const showApp = () => {
    // The first sync's Dropbox pass and connections, while the app draws (dropbox.ts)
    renewTokenEarly()
    warmConnections()
    followLanguageChoice()
    followTabColors()
    followSectionColors()
    followSectionOrder()
    followLinkSites()
    followWindowLayout()
    followLanguageApps()
    startPerformanceOverlay()
    keepHardwareApps().catch(console.error)
    void startPhoneLink()
    void startPhoneClipboard() // follows the pairing once startPhoneLink has read it
    void startPhoneFiles()
    void startPhoneReceived()
    startAirPurifier() // needs the VeSync sign-in, decrypted above
    startPurifierQueue()
    startPhoneQueues()
    startPurifierStrip()
    startQuickCard().catch(console.error)
    startSharedCards().catch(console.error)
    startVirusTotal() // needs its key, decrypted above
    root.render(page('app', <App />))
    if (isPcApp()) {
      const cover = document.createElement('div')
      cover.className = 'lock-cover'
      document.body.append(cover)
      createRoot(cover).render(page('cover', <LockCover />))
    }
    ready()
  }
  if (!isPopup) startAppLock(state === 'locked')
  if (state === 'locked') {
    lockQuickCard()
    root.render(page('locked', <LockScreen onUnlocked={() => { unlocked(); showApp() }} />))
  }
  else if (state === 'key-missing') root.render(page('key-missing', <KeyMissing />))
  else if (isPopup) {
    followLanguageChoice()
    followTabColors() // the ✉ / 📱 icons above the cards
    root.render(
      <StrictMode>
        <CrashBoundary fallback={(crash) => <PopupCrash crash={crash} of={popupPage} />}>
          {popupPage === 'phone' ? <PhonePopup /> : <ReminderPopup />}
        </CrashBoundary>
      </StrictMode>,
    )
  }
  if (state === 'ready' && !isPopup) showApp()
  else if (state !== 'locked') ready()
})
