import { Fragment, useEffect, useRef, useState } from 'react'
import { AppWindow, Bell, ChevronLeft, ChevronRight, CircleUserRound, Cloud, Command, Cpu, Fan, Gamepad2, Gauge, Keyboard, Link, Mail, Monitor as MonitorIcon, MonitorOff, Mouse, NotebookPen, Palette, Play, Smartphone, Video } from 'lucide-react'
import { loadRuleGroups } from './colorRules'
import Window from './Window'
import { useBack } from './backStack'
import { aboutLabel, Column, Columns, RowStatus, RulerSlider, SettingRow, Synced } from './SettingsCard'
import { DrawnGroup, LinksDrawing, MailDragDrawing, type LinkRow, type MailRow } from './SettingsDrawings'
import { SettingsResults, SettingsSearchBox } from './SettingsSearch'
import InfoTip from './InfoTip'
import ColorRulesDialog from './ColorRulesDialog'
import { WhatsNewDialog, recentReleases } from './WhatsNew'
import { loadEditing, saveEditing, type Editing } from './editing'
import {
  CARD_STYLES,
  GROUP_STYLES,
  CARD_ORDERS,
  HOVER_SIZES,
  loadLinkPreviewSettings,
  saveLinkPreviewSettings,
  type CardStyle,
  type GroupStyle,
  type CardOrder,
  type HoverSize,
  type LinkPreviewSettings,
} from './linkPreviews'
import { playSound, SOUNDS, type SoundId } from './sounds'
import {
  connect as connectGoogle,
  connectedName as googleName,
  disconnect as disconnectGoogle,
  isConnected as isGoogleConnected,
} from './google'
import { igdb, isComplete, saveConnection, useConnection, type IgdbConnection } from './igdb'
import { useVideoEnabled } from './video'
import VideoSection from './VideoSettings'
import VideoRulesPage from './VideoRulesPage'
import GamesSection from './GamesSettings'
import HardwareSection from './HardwareSettings'
import PerformanceOverlaySection from './PerformanceOverlaySettings'
import AdminHelperButton, { HelperListMark } from './AdminHelperButton'
import { ScreenWindowsIcon, SpotifyIcon } from './settingsIcons'
import SpotifySection from './SpotifySettings'
import SyncSection from './SyncSettings'
import { useSync } from './useSync'
import AirPurifierSection from './AirPurifierSettings'
import MouseBatterySection from './MouseBatterySettings'
import BlackScreenSection from './BlackScreenSettings'
import MailSection from './MailSettings'
import { useModuleOn } from './modules'
import { useMouseBattery } from './mouseBattery'
import { useBlackScreen } from './blackScreen'
import { saveQuickCard, useQuickCard } from './quickCardSave'
import { useKeyboardLanguage } from './keyboardLanguage'
import KeyboardLanguageSection from './KeyboardLanguageSettings'
import BadgeSection from './BadgeSettings'
import WindowLayoutSection from './WindowLayoutSettings'
import ShortcutsSection from './ShortcutsSettings'
import { useWindowLayout } from './windowLayout'
import { useHardware } from './hardware'
import { usePerformanceOverlay } from './performanceOverlay'
import { useSpotify } from './spotify'
import { useAirPurifier } from './airPurifier'
import { useVesyncAccount } from './vesync'
import { folderOfStart, type SettingsStart } from './openSettings'
import { useGmailAccounts } from './gmail'
import { useInstantStatus } from './instantMail'
import { lastNote, signalsWork } from './updateSignal'
import { lineTime } from './dates'
import { colorMenuItems } from './cardColors'
import ContextMenu, { type MenuItem } from './ContextMenu'
import { SpecialIcon, type SpecialTab } from './tabIcons'
import { type ColorIcon, saveTabColors, useTabColors } from './tabColors'
import { useSteamProfile } from './steam'
import {
  loadBackground,
  onBackgroundChange,
  saveBackground,
  setStartWithWindows,
  showTray,
  startsWithWindows,
  type Background,
  type MailDrag,
} from './desktop'
import { PopupPlace } from './PopupPlaceSettings'
import {
  DEFAULTS,
  FONT_SIZE_MAX,
  FONT_SIZE_MIN,
  fontName,
  FONTS,
  loadAppearance,
  saveAppearance,
  SCALE_MAX,
  SCALE_MIN,
  type Appearance,
  type Background as AppBackground,
  type FontId,
  type SyncSign,
} from './appearance'
import Spinner from './Spinner'
import CloseButton from './CloseButton'
import { PhoneLockSettings } from './PhoneLockSettings'
import PinDialog, { type PinDialogMode } from './PinDialog'
import { usePinLock } from './appLock'
import { useShortcutText } from './shortcuts'
import { getKey } from './crypto'
import { ALL_DAY_ALERTS, allDayAlertText, saveAllDayAlert, useAllDayAlert } from './eventAlerts'
import PostponeSetting from './PostponeSetting'
import SitesSetting from './SitesSetting'
import { percentText, plural, secondsText, t, useLanguage, validChoice } from './i18n'
import SecretField from './SecretField'
import { isTouchScreen, useNarrow } from './useNarrow'
import { read, write } from './localState'
import { saveLanguageChoice, useLanguageChoice } from './language'
import { isAndroidApp, isPcApp } from './platform'
import { isTauri } from '@tauri-apps/api/core'
import { PcPairWindow, PcSection, PhoneSection } from './PhoneSettings'

// Settings: a sidebar of sections, one shown at a time on its right (on a phone the list fills
// the window and a section opens in its place). Each setting one row: name on the left, its
// control on the right. Each connection is set up in its section (Steam in Games, Google Calendar
// in Alerts, Gmail in Mail); Accounts holds the proxy they share and shows how each
// one is doing, a click opening its section. Changes are saved right away.
// Closed with Escape or a click outside it.
// start: opens on that section instead of the last one (a module's ⚙️, the taskbar battery, the
// Hardware widget's menu: openSettings.ts)
function SettingsDialog({ onClose, start }: { onClose: () => void; start?: SettingsStart }) {
  // Window focuses the box when it opens (so Escape works). On the PC the cursor goes in the
  // search box, to type right away (a phone, unfolded too, would pop up its keyboard).
  const dialogRef = useRef<HTMLDivElement>(null)
  const searchRef = useRef<HTMLInputElement>(null)
  const narrow = useNarrow()
  useEffect(() => {
    if (!narrow && !isTouchScreen()) searchRef.current?.focus({ preventScroll: true })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])
  // Search (SettingsSearch.tsx): while it has text, the results take the section's place (phone:
  // the list's place)
  const [query, setQuery] = useState('')
  const searching = query.trim() !== ''
  function search(text: string) {
    setQuery(text)
    pageRef.current?.scrollTo({ top: 0 })
  }
  // The section shown on the right of the sidebar: the last one looked at (savedSection).
  // On a phone the list shows first and a section opens in its place (phoneOpen).
  const startFolder = folderOfStart(start)
  const [section, setSection] = useState(() => {
    const id = startFolder ? 'video' : start
    if (id) saveSection(id)
    return id ?? savedSection()
  })
  // Video's page of folder rules, in its section's place (VideoRulesPage.tsx); folder: the one it opens on
  const [folderRules, setFolderRules] = useState<{ folder?: string } | null>(startFolder ? { folder: startFolder } : null)
  const [phoneOpen, setPhoneOpen] = useState(!!start)
  const pageRef = useRef<HTMLDivElement>(null)
  // part: a selector inside the section to scroll to (Accounts' rows: Steam, Google Calendar)
  const partToShow = useRef<string | null>(null)
  function openSection(id: string, part?: string) {
    setQuery('')
    setFolderRules(null)
    setSection(id)
    saveSection(id)
    setPhoneOpen(true)
    pageRef.current?.scrollTo({ top: 0 })
    partToShow.current = part ?? null
  }
  useEffect(() => {
    // The focus back in Settings when the button clicked went away (a result, Accounts' rows), so
    // Escape still closes it
    if (!dialogRef.current?.contains(document.activeElement)) dialogRef.current?.focus({ preventScroll: true })
    const page = pageRef.current
    const selector = partToShow.current
    partToShow.current = null
    if (!page || !selector) return
    const show = () => {
      const part = page.querySelector<HTMLElement>(selector)
      // A group's drawing stays on top while its rows scroll: the part goes under it, not behind
      const drawing = part?.closest('.drawn-group')?.querySelector<HTMLElement>('.settings-drawing')?.offsetHeight ?? 0
      if (part) page.scrollTop = part.offsetTop - 6 - (drawing && drawing + 12)
    }
    show()
    // Again a moment later: a check's line (Steam's) comes in after, making the page longer
    const timer = window.setTimeout(show, 400)
    return () => window.clearTimeout(timer)
  }, [section, phoneOpen, searching, folderRules])

  const [appearance, setAppearance] = useState(loadAppearance)
  function update(change: Partial<Appearance>) {
    // Start from the saved settings (always current), not from `appearance`, which may not
    // have caught up yet when two changes come quickly after each other
    const next = { ...loadAppearance(), ...change }
    setAppearance(next)
    saveAppearance(next)
  }

  const [links, setLinks] = useState(loadLinkPreviewSettings)
  const videoOn = useVideoEnabled() // the Worker allows Video here
  const mailOn = useModuleOn('mail')
  const videoModuleOn = useModuleOn('video')
  const gamesOn = useModuleOn('games')
  function updateLinks(change: Partial<LinkPreviewSettings>) {
    saveLinkPreviewSettings(change)
    setLinks(loadLinkPreviewSettings())
  }

  const [editing, setEditing] = useState(loadEditing)
  function updateEditing(change: Partial<Editing>) {
    const next = { ...loadEditing(), ...change }
    setEditing(next)
    saveEditing(next)
  }

  const [background, setBackground] = useState(loadBackground)
  // Saved elsewhere too (the phone pop-up's Done after Move by hand)
  useEffect(() => onBackgroundChange(() => setBackground(loadBackground())), [])
  function updateBackground(change: Partial<Background>) {
    const next = { ...loadBackground(), ...change }
    setBackground(next)
    saveBackground(next)
    if ('closeToTray' in change || 'startHidden' in change) showTray(next)
  }

  // Read from Windows (null = not known yet). If changing it fails, show the real state again.
  const [autostart, setAutostart] = useState<boolean | null>(null)
  useEffect(() => {
    startsWithWindows().then(setAutostart, () => setAutostart(false))
  }, [])
  function toggleAutostart(on: boolean) {
    setAutostart(on)
    setStartWithWindows(on)
      .catch((error) => {
        console.error(error)
        startsWithWindows().then(setAutostart)
      })
      .finally(() => showTray())
  }

  // The slider shows the new value while dragging; the app is scaled when it's released
  // (scaling while dragging would move the slider away under the finger).
  const [scale, setScale] = useState(appearance.scale)
  function applyScale() {
    if (scale !== appearance.scale) update({ scale })
  }

  // Color rules open in their own window (more room); back here when it closes
  const [showRules, setShowRules] = useState(false)
  const mouseBattery = useMouseBattery()
  const blackScreen = useBlackScreen()
  const quickCard = useQuickCard()
  const quickCardKeys = useShortcutText('quickCard')
  const keyboardLanguage = useKeyboardLanguage()
  const languageKeys = useShortcutText('switchLanguage')
  const windowLayout = useWindowLayout()
  const hardware = useHardware()
  const performanceOverlay = usePerformanceOverlay()
  const spotify = useSpotify()
  const airPurifier = useAirPurifier()
  const vesync = useVesyncAccount()
  const [rulesSummary, setRulesSummary] = useState('')
  const language = useLanguage()
  useEffect(() => {
    if (showRules) return
    loadRuleGroups().then((groups) => {
      const on = groups.filter((g) => g.enabled).flatMap((g) => g.rules.filter((r) => r.enabled && r.words.trim()))
      setRulesSummary(groups.length === 0 ? t('None yet') : plural(on.length, '{n} on|one', '{n} on'))
    })
  }, [showRules, language])

  // "What's new" also opens in place of Settings, like the color rules
  const [showWhatsNew, setShowWhatsNew] = useState(false)

  // PIN lock (PC, pinLock.ts): needs sync set up (its passphrase opens a forgotten PIN)
  const pinOn = usePinLock()
  const lockKeys = useShortcutText('lock')
  const [pinDialog, setPinDialog] = useState<PinDialogMode | null>(null)
  const [syncReady, setSyncReady] = useState<boolean | null>(null)
  // Phone (PhoneSettings.tsx): pairing with the PC opens in place of Settings
  const [pcPair, setPcPair] = useState(false)
  useEffect(() => {
    if (!isPcApp()) return
    const check = () => void getKey().then((key) => setSyncReady(key !== undefined))
    check()
    window.addEventListener('sync-key-change', check)
    return () => window.removeEventListener('sync-key-change', check)
  }, [])

  // Accounts: the proxy, and the state of the connections set up in other sections
  const mail = isPcApp() || import.meta.env.DEV // Gmail: PC only (and the browser while developing)
  const gmailAccounts = useGmailAccounts()
  const allDayAlert = useAllDayAlert()
  const languageChoice = useLanguageChoice()
  // The special tabs' icon colors: one button per tab this device has, a click opens the color list
  const tabColors = useTabColors()
  const [tabColorMenu, setTabColorMenu] = useState<{ kind: ColorIcon; x: number; y: number } | null>(null)
  const [syncColorMenu, setSyncColorMenu] = useState<{ x: number; y: number } | null>(null)
  const tabNames: Record<ColorIcon, string> = { games: t('Games'), reminders: t('Reminders'), mail: t('Mail'), video: t('Video'), phone: t('Phone') }
  const colorTabs: SpecialTab[] = [
    'games',
    'reminders',
    ...(isPcApp() || import.meta.env.DEV ? (['mail'] as const) : []),
    ...(videoOn ? (['video'] as const) : []),
  ]
  const instant = useInstantStatus()
  const dropbox = useSync()
  const proxyStatus = useProxyStatus(useConnection() ?? null)
  const steam = useSteamProfile()
  const [calendar, setCalendar] = useState(isGoogleConnected)
  useEffect(() => {
    const refresh = () => setCalendar(isGoogleConnected())
    window.addEventListener('google-change', refresh)
    return () => window.removeEventListener('google-change', refresh)
  }, [])
  // Back (phone gesture, mouse button: backStack.ts), like Escape: clears the search first, then
  // the page of folder rules, the phone's ‹ back to the list, then (Window) closes Settings: its place is inside the window
  // (bodyRef), so it goes first. Paused while a window takes Settings' place (color rules, PIN,
  // What's new).
  const bodyRef = useRef<HTMLDivElement>(null)
  const closeFolderRules = () => openSection('video', '.video-rules-row')
  const replaced = showRules || !!pinDialog || showWhatsNew || pcPair
  useBack(() => (searching ? search('') : folderRules ? closeFolderRules() : setPhoneOpen(false)), !replaced && (searching || !!folderRules || (narrow && phoneOpen)), bodyRef)

  if (showRules) return <ColorRulesDialog onClose={() => setShowRules(false)} />
  if (pinDialog) return <PinDialog mode={pinDialog} onClose={() => setPinDialog(null)} />
  if (showWhatsNew) return <WhatsNewDialog releases={recentReleases()} onClose={() => setShowWhatsNew(false)} />
  if (pcPair) return <PcPairWindow onClose={() => setPcPair(false)} />

  // The sections' contents (Window: PC only), listed in the sidebar at the end; the modules' own
  // in their files (VideoSettings, GamesSettings, HardwareSettings.tsx)
  const notesCard = (
    <>
      <SettingRow label={t('Font')}>
        {/* Each choice is shown in its own font */}
        <select
          value={appearance.font}
          style={{ fontFamily: FONTS[appearance.font].css }}
          onChange={(e) => update({ font: e.target.value as FontId })}
        >
          {(Object.keys(FONTS) as FontId[]).map((id) => (
            <option key={id} value={id} style={{ fontFamily: FONTS[id].css }}>
              {fontName(id)}
            </option>
          ))}
        </select>
      </SettingRow>
      {/* The note behind the dialog changes while dragging */}
      <SettingRow label={t('Text size')} value={`${appearance.fontSize} px`}>
        <RulerSlider
          min={FONT_SIZE_MIN}
          max={FONT_SIZE_MAX}
          step={1}
          mark={DEFAULTS.fontSize}
          value={appearance.fontSize}
          aria-label={t('Text size')}
          onChange={(e) => update({ fontSize: Number(e.target.value) })}
        />
      </SettingRow>
      <SettingRow
        label={t('Smart typography')}
        value="“ ” — → … ½ ©"
        desc={t('Proper signs as you type: “quotes”, —, →, …')}
        about={t('"quotes" becomes “quotes”, -- becomes —, -> becomes →, ... becomes …')}
      >
        <input
          type="checkbox"
          checked={editing.smartTypography}
          onChange={(e) => updateEditing({ smartTypography: e.target.checked })}
        />
      </SettingRow>
      <SettingRow label={t('Dates in the note list')} desc={t('When each note was last changed.')}>
        <input type="checkbox" checked={appearance.showDates} onChange={(e) => update({ showDates: e.target.checked })} />
      </SettingRow>
      <SettingRow
        label={t('Color rules')}
        synced
        desc={t('Words you choose get a color by themselves.')}
      >
        {/* The count is in the button: beside the name, the French doesn't fit on one line */}
        <button className="setting-button" onClick={() => setShowRules(true)}>
          {rulesSummary && `${rulesSummary} · `}{t('Edit…')}
        </button>
      </SettingRow>
    </>
  )
  const canHover = matchMedia('(hover: hover)').matches // a mouse (a phone can't hover)
  const linksCard = (
    <Columns>
      <Column />
      <h4 className="settings-card-sub">{t('Look')}</h4>
      <DrawnGroup<LinkRow> first="cards" draw={(row) => <LinksDrawing links={links} row={row} />}>
        <SettingRow
          label={t('Link cards')}
          draws="cards"
          desc={t('A web address shown with its page’s title and picture.')}
          about={t('Click it to open the page; put the cursor in it to edit the address. Links with their own text stay plain.')}
        >
          <select value={links.style} onChange={(e) => updateLinks({ style: e.target.value as CardStyle })}>
            {(Object.keys(CARD_STYLES) as CardStyle[]).map((id) => (
              <option key={id} value={id}>
                {t(CARD_STYLES[id])}
              </option>
            ))}
          </select>
        </SettingRow>
        <SettingRow
          label={t('Several in a row')}
          draws="cards"
          sub
          off={links.style === 'off'}
          desc={t('Lines that each hold only a card: list, side by side…')}
        >
          <select
            value={links.groups}
            disabled={links.style === 'off'}
            onChange={(e) => updateLinks({ groups: e.target.value as GroupStyle })}
          >
            {(Object.keys(GROUP_STYLES) as GroupStyle[]).map((id) => (
              <option key={id} value={id}>
                {t(GROUP_STYLES[id])}
              </option>
            ))}
          </select>
        </SettingRow>
        {canHover && (
          <SettingRow
            label={t('Card on hover')}
            draws="hover"
            desc={t('A bigger card while you point at a link.')}
          >
            <select value={links.hover} onChange={(e) => updateLinks({ hover: e.target.value as HoverSize })}>
              {(Object.keys(HOVER_SIZES) as HoverSize[]).map((id) => (
                <option key={id} value={id}>
                  {t(HOVER_SIZES[id])}
                </option>
              ))}
            </select>
          </SettingRow>
        )}
        <SettingRow
          label={t('Cards start with')}
          draws={canHover && links.style === 'off' && links.hover !== 'off' ? 'hover' : 'cards'}
          off={links.style === 'off' && links.hover === 'off'}
          desc={t('For posts (X, Reddit…): who wrote it, or the post.')}
          about={t('With The post, other links also show the page’s picture instead of the site’s icon.')}
        >
          <select
            value={links.order}
            disabled={links.style === 'off' && links.hover === 'off'}
            onChange={(e) => updateLinks({ order: e.target.value as CardOrder })}
          >
            {(Object.keys(CARD_ORDERS) as CardOrder[]).map((id) => (
              <option key={id} value={id}>
                {t(CARD_ORDERS[id])}
              </option>
            ))}
          </select>
        </SettingRow>
      </DrawnGroup>
      <Column />
      <h4 className="settings-card-sub">{t('Which links')}</h4>
      <SettingRow
        label={t('Cards for')}
        synced
        off={links.style === 'off' && links.hover === 'off'}
        desc={t('All links, or only the sites below.')}
      >
        <select
          value={links.allSites ? 'all' : 'sites'}
          disabled={links.style === 'off' && links.hover === 'off'}
          onChange={(e) => updateLinks({ allSites: e.target.value === 'all' })}
        >
          <option value="sites">{t('Only the sites below')}</option>
          <option value="all">{t('All links')}</option>
        </select>
      </SettingRow>
      <SitesSetting
        sites={links.sites}
        disabled={(links.style === 'off' && links.hover === 'off') || links.allSites}
        onChange={(sites) => updateLinks({ sites })}
      />
    </Columns>
  )
  const alertsCard = (
    <Columns>
      <Column />
      {isPcApp() && (
        <>
          <h4 className="settings-card-sub">{t('Pop-up')}</h4>
          <PopupPlace background={background} onChange={updateBackground} />
          <BadgeSection />
        </>
      )}
      <Column />
      <h4 className="settings-card-sub calendar-part">{t('Reminders')}</h4>
      <CalendarRow />
      <SettingRow label={t('Sound')}>
        <SoundChoice value={background.reminderSoundId} onChange={(id) => updateBackground({ reminderSoundId: id })} />
      </SettingRow>
      <SettingRow
        label={t('All-day events')}
        synced
        desc={t('Their alert, when they have none of their own.')}
        about={t('Google doesn’t tell apps the default you set there, so set it here too.')}
      >
        {allDayAlert !== undefined && (
          <select
            value={allDayAlert === null ? 'none' : String(allDayAlert)}
            onChange={(e) => saveAllDayAlert(e.target.value === 'none' ? null : Number(e.target.value))}
          >
            {ALL_DAY_ALERTS.map((minutes) => (
              <option key={String(minutes)} value={minutes === null ? 'none' : String(minutes)}>
                {minutes === null ? t('No alert') : allDayAlertText(minutes)}
              </option>
            ))}
          </select>
        )}
      </SettingRow>
      <PostponeSetting />
      {mail && gmailAccounts.length > 0 && (
        <>
          <h4 className="settings-card-sub">{t('Emails')}</h4>
          <DrawnGroup<MailRow>
            first="right"
            draw={(row) => <MailDragDrawing row={row} action={row === 'right' ? background.emailDragRight : background.emailDragLeft} />}
          >
            <SettingRow label={t('Sound')}>
              <SoundChoice value={background.emailSoundId} onChange={(id) => updateBackground({ emailSoundId: id })} />
            </SettingRow>
            <SettingRow
              label={t('Fade the pop-up')}
              desc={t('A faded email stays unread, shown as missed.')}
            >
              <select value={background.emailFade} onChange={(e) => updateBackground({ emailFade: Number(e.target.value) })}>
                {FADE_CHOICES.map(({ seconds, name }) => (
                  <option key={seconds} value={seconds}>
                    {seconds ? t('After {time}', { time: name }) : t('Never')}
                  </option>
                ))}
              </select>
            </SettingRow>
            <SettingRow
              label={t('Drag right')}
              draws="right"
              desc={t('What dragging an email to the right does.')}
              about={t('In the Mail tab and on email pop-ups: press an email, drag it sideways, let go when the action lights up.')}
            >
              <MailDragChoice value={background.emailDragRight} onChange={(emailDragRight) => updateBackground({ emailDragRight })} />
            </SettingRow>
            <SettingRow label={t('Drag left')} draws="left" desc={t('The same, to the left.')}>
              <MailDragChoice value={background.emailDragLeft} onChange={(emailDragLeft) => updateBackground({ emailDragLeft })} />
            </SettingRow>
          </DrawnGroup>
        </>
      )}
      {mail && gmailAccounts.length === 0 && (
        <SettingRow label={t('Emails')} desc={t('Add a Gmail account to get its emails here.')}>
          <button className="setting-button" onClick={() => openSection('mail')}>
            {t('Add account…')}
          </button>
        </SettingRow>
      )}
    </Columns>
  )
  const accountsCard = (
    <Columns>
      <Column />
      <ProxyRows status={proxyStatus} />
      <Column />
      <h4 className="settings-card-sub">{t('Other accounts')}</h4>
      <JumpRow
        label="Dropbox"
        ok={dropbox.connected && !dropbox.locked}
        text={!dropbox.connected ? t('Not connected') : dropbox.locked ? t('Passphrase needed') : connectedText(dropbox.account)}
        onClick={() => openSection('sync')}
      />
      <JumpRow
        label="Steam"
        ok={!!steam?.name}
        text={steam?.name ?? (steam?.link ? t('Not checked yet') : t('Not set up'))}
        onClick={() => openSection('games', '.steam-part')}
      />
      <JumpRow
        label={t('Google Calendar')}
        ok={calendar}
        text={calendar ? connectedText(googleName()) : t('Not connected')}
        onClick={() => openSection('alerts', '.calendar-part')}
      />
      {mail && (
        <JumpRow
          label="Gmail"
          ok={gmailAccounts.length > 0}
          text={gmailAccounts.length === 0 ? t('No account yet')
            : `${plural(gmailAccounts.length, '{n} account', '{n} accounts')}${instant.ok ? ` · ${t('instant mail on')}` : ''}`}
          onClick={() => openSection('mail')}
        />
      )}
      {(isTauri() || import.meta.env.DEV) && (
        <JumpRow
          label="VeSync"
          ok={!!vesync?.signedIn}
          text={vesync?.signedIn ? vesync.email : vesync ? t('Signed out') : t('Not set up')}
          onClick={() => openSection('air-purifier')}
        />
      )}
    </Columns>
  )
  const lookCard = (
    <Columns>
      <Column />
      <h4 className="settings-card-sub">{t('General')}</h4>
      <SettingRow label={t('Language')} synced>
        {languageChoice !== undefined && (
          <select value={languageChoice} onChange={(e) => saveLanguageChoice(validChoice(e.target.value))}>
            <option value="device">{t('System language')}</option>
            {/* Each in its own language, so it can be found from the other one */}
            <option value="fr">Français</option>
            <option value="en">English</option>
          </select>
        )}
      </SettingRow>
      <SettingRow label={t('App size')} value={percentText(scale)} desc={t('Everything bigger or smaller: text, buttons, windows.')}>
        <RulerSlider
          min={SCALE_MIN}
          max={SCALE_MAX}
          step={5}
          mark={DEFAULTS.scale}
          value={scale}
          aria-label={t('App size')}
          onChange={(e) => setScale(Number(e.target.value))}
          onPointerUp={applyScale}
          onKeyUp={applyScale}
          onBlur={applyScale}
        />
      </SettingRow>
      <SettingRow label={t('Animations')} desc={t('Windows and menus slide and fade.')}>
        <input type="checkbox" checked={appearance.animations} onChange={(e) => update({ animations: e.target.checked })} />
      </SettingRow>
      {/* A short sign that a sync worked (syncSign.ts); nothing without animations */}
      <SettingRow
        label={t('Sync flash')}
        sub
        off={!appearance.animations}
        desc={t('A short flash when a sync sends or gets changes.')}
        about={t('Also when you click the sync button.')}
      >
        <span className="sync-sign-controls">
          <button
            className="color-dot-button"
            title={t('Color')}
            aria-label={t('Color')}
            disabled={!appearance.animations || appearance.syncSign === 'off'}
            onClick={(e) => setSyncColorMenu({ x: e.clientX, y: e.clientY })}
          >
            <span className="menu-swatch" style={{ background: `var(--text-${appearance.syncSignColor})` }} />
          </button>
          <select
            value={appearance.syncSign}
            disabled={!appearance.animations}
            onChange={(e) => update({ syncSign: e.target.value as SyncSign })}
          >
            <option value="off">{t('Off')}</option>
            <option value="sweep">{t('Line under tabs')}</option>
            <option value="edge">{t('Glowing edge')}</option>
          </select>
        </span>
      </SettingRow>
      <Column />
      <h4 className="settings-card-sub">{t('Colors')}</h4>
      <SettingRow
        label={t('Background')}
        desc={t('OLED: pure black, so the screen’s pixels stay off.')}
        about={t('Black: a black page, menus and windows a touch lighter.')}
      >
        <select value={appearance.background} onChange={(e) => update({ background: e.target.value as AppBackground })}>
          <option value="gray">{t('Dark gray')}</option>
          <option value="black">{t('Black')}</option>
          <option value="all-black">{t('OLED')}</option>
        </select>
      </SettingRow>
      {tabColors && (
        <>
          <SettingRow
            label={t('Colored icons')}
            synced
            desc={t('Games, Reminders, Mail, Video and the phone.')}
          >
            <input type="checkbox" checked={tabColors.on} onChange={(e) => saveTabColors({ on: e.target.checked })} />
          </SettingRow>
          <SettingRow label={t('Icon colors')} sub off={!tabColors.on}>
            <span className="tab-color-buttons">
              {colorTabs.map((kind) => (
                <button
                  key={kind}
                  className="tab-color-button"
                  title={tabNames[kind]}
                  aria-label={tabNames[kind]}
                  disabled={!tabColors.on}
                  onClick={(e) => setTabColorMenu({ kind, x: e.clientX, y: e.clientY })}
                >
                  <SpecialIcon kind={kind} size={16} />
                </button>
              ))}
              {/* The phone (PC): not a tab, set apart by a thin line (mockup icon-colors-settings.html, D) */}
              {(isPcApp() || import.meta.env.DEV) && (
                <>
                  <span className="tab-color-sep" />
                  <button
                    className="tab-color-button"
                    title={tabNames.phone}
                    aria-label={tabNames.phone}
                    disabled={!tabColors.on}
                    onClick={(e) => setTabColorMenu({ kind: 'phone', x: e.clientX, y: e.clientY })}
                  >
                    <Smartphone size={16} className="icon-phone" />
                  </button>
                </>
              )}
            </span>
          </SettingRow>
        </>
      )}
      {syncColorMenu && (
        <ContextMenu
          x={syncColorMenu.x}
          y={syncColorMenu.y}
          onClose={() => setSyncColorMenu(null)}
          header={{ title: t('Sync flash') }}
          items={colorMenuItems(appearance.syncSignColor, (color) => color && update({ syncSignColor: color }), false)}
        />
      )}
      {tabColorMenu && tabColors && (
        <ContextMenu
          x={tabColorMenu.x}
          y={tabColorMenu.y}
          onClose={() => setTabColorMenu(null)}
          header={{ title: tabNames[tabColorMenu.kind] }}
          items={tabColorItems(tabColorMenu.kind, tabColors.colors[tabColorMenu.kind], (color) =>
            saveTabColors({ colors: { ...tabColors.colors, [tabColorMenu.kind]: color } }),
          )}
        />
      )}
    </Columns>
  )
  const windowCard = isPcApp() && (
    <Columns>
      <Column />
      <h4 className="settings-card-sub">{t('Start and close')}</h4>
      <SettingRow label={t('Start with Windows')} desc={t('SyncR opens when you sign in to Windows.')}>
        <input
          type="checkbox"
          checked={autostart ?? false}
          disabled={autostart === null}
          onChange={(e) => toggleAutostart(e.target.checked)}
        />
      </SettingRow>
      <SettingRow
        label={t('Start hidden')}
        sub
        off={!autostart}
        desc={t('It stays in the tray instead of opening its window.')}
      >
        <input
          type="checkbox"
          checked={background.startHidden}
          disabled={!autostart}
          onChange={(e) => updateBackground({ startHidden: e.target.checked })}
        />
      </SettingRow>
      <SettingRow
        label={t('Close to the tray')}
        desc={t('✕ hides SyncR, so reminders keep working.')}
        about={t('To quit: right-click the tray icon → Quit SyncR.')}
      >
        <input
          type="checkbox"
          checked={background.closeToTray}
          onChange={(e) => updateBackground({ closeToTray: e.target.checked })}
        />
      </SettingRow>
      <h4 className="settings-card-sub">{t('Board')}</h4>
      <SettingRow
        label={t('Quick card')}
        desc={quickCardKeys ? t('{keys} writes a Board card, or in a note, from any app.', { keys: quickCardKeys }) : t('Its shortcut is off: see the Shortcuts page.')}
        about={t('A small box opens over the app you’re in. Enter saves the text, Tab picks a note instead of the Board, Escape closes the box and keeps the text. Off: other apps can use these keys.')}
      >
        <input type="checkbox" checked={quickCard.on} onChange={(e) => saveQuickCard({ on: e.target.checked })} />
      </SettingRow>
      <h4 className="settings-card-sub">{t('Updates')}</h4>
      <SettingRow
        label={t('Check for updates')}
        desc={t('How often while it runs. Always when it starts.')}
        about={
          <>
            {t('To check now: the button next to Settings, at the bottom of the sidebar.')}
            {/* instant (useInstantStatus above) re-renders this when the signals start or stop */}
            {instant.ok && signalsWork() && ` ${t('Instant updates are on: new versions show within seconds, so this check runs every 6 hours at most, as a backup.')}`}
            {instant.ok && signalsWork() && ` ${lastNoteText()}`}
          </>
        }
      >
        <select value={background.updateCheck} onChange={(e) => updateBackground({ updateCheck: Number(e.target.value) })}>
          {updateChoices().map(({ minutes, name }) => (
            <option key={minutes} value={minutes}>
              {name}
            </option>
          ))}
        </select>
      </SettingRow>
      <Column />
      <h4 className="settings-card-sub">{t('Privacy')}</h4>
      <SettingRow
        label={t('Lock with a PIN')}
        desc={t('Asks for a PIN when SyncR starts.')}
        about={
          <>
            {!pinOn && syncReady === false && `${t('Set up sync first.')} `}
            {t('Until you type it, your notes, sign-ins and sync key stay locked.')}{' '}
            {lockKeys ? t('To lock SyncR while it runs: {keys}, or the tray icon’s menu.', { keys: lockKeys }) : t('To lock SyncR while it runs: the tray icon’s menu.')}
          </>
        }
      >
        {pinOn && (
          <button className="setting-button" onClick={() => setPinDialog('change')}>
            {t('Change PIN…')}
          </button>
        )}
        <input
          type="checkbox"
          checked={pinOn}
          disabled={!pinOn && !syncReady}
          onChange={(e) => setPinDialog(e.target.checked ? 'on' : 'off')}
        />
      </SettingRow>
      <SettingRow
        label={t('Lock when you’re away')}
        desc={t('Once the mouse and keyboard rest this long.')}
        about={t('A video playing in SyncR doesn’t count as away.')}
        sub
        off={!pinOn}
      >
        <select value={background.lockAway} disabled={!pinOn} onChange={(e) => updateBackground({ lockAway: Number(e.target.value) })}>
          {AWAY_CHOICES.map(({ minutes, name }) => (
            <option key={minutes} value={minutes}>
              {minutes ? t('After {time}', { time: name }) : t('Never')}
            </option>
          ))}
        </select>
      </SettingRow>
      <SettingRow label={t('Lock with Windows')} desc={t('Also when Windows locks (Win+L).')} sub off={!pinOn}>
        <input
          type="checkbox"
          checked={background.lockWithWindows}
          disabled={!pinOn}
          onChange={(e) => updateBackground({ lockWithWindows: e.target.checked })}
        />
      </SettingRow>
    </Columns>
  )
  // Also from the search's results
  function openFolderRules() {
    openSection('video')
    setFolderRules({})
  }
  // The sidebar's sections, in the user's order (Phone, Mail and Hardware: PC only; App: its own rows in each app; PC:
  // the Android app only; Video where the Worker allows it), the modules under their heading;
  // Sync, Phone (or PC) and Accounts at the bottom under "Connections". off: a module turned off, grayed.
  // Shortcuts last, alone under a line (apart: it's a list, not settings; user 2026-12-16).
  const sections = [
    { id: 'notes', icon: NotebookPen, name: t('Notes'), content: notesCard },
    { id: 'links', icon: Link, name: t('Links'), content: linksCard },
    { id: 'alerts', icon: Bell, name: t('Alerts'), content: alertsCard },
    { id: 'look', icon: Palette, name: t('Appearance'), content: lookCard },
    { id: 'window', icon: AppWindow, name: t('App'), content: windowCard || (isAndroidApp() && <PhoneLockSettings />) },
    { id: 'games', icon: Gamepad2, name: t('Games'), content: <GamesSection proxyReady={proxyStatus.ok} />, module: true, off: !gamesOn },
    { id: 'mail', icon: Mail, name: t('Mail'), content: (isPcApp() || import.meta.env.DEV) && <MailSection />, module: true, off: !mailOn },
    { id: 'video', icon: Video, name: t('Video'), content: videoOn && (folderRules && !searching ? <VideoRulesPage folderId={folderRules.folder} onFolder={(folder) => setFolderRules({ folder })} onBack={closeFolderRules} /> : <VideoSection onFolderRules={openFolderRules} />), module: true, off: !videoModuleOn },
    { id: 'hardware', icon: Cpu, name: t('Hardware monitor'), content: isPcApp() && <HardwareSection />, module: true, off: !hardware.on },
    { id: 'performance-overlay', icon: Gauge, name: t('Performance overlay'), content: isPcApp() && <PerformanceOverlaySection />, module: true, off: !performanceOverlay.on },
    { id: 'mouse-battery', icon: Mouse, name: t('Mouse battery|sidebar'), content: isPcApp() && <MouseBatterySection />, module: true, off: !mouseBattery.on },
    { id: 'spotify', icon: SpotifyIcon, name: t('Spotify'), content: isPcApp() && <SpotifySection />, module: true, off: !spotify.on },
    // PC and Android apps (VeSync's servers refuse the phone's web version)
    { id: 'air-purifier', icon: Fan, name: t('Air purifier'), content: (isTauri() || import.meta.env.DEV) && <AirPurifierSection />, module: true, off: !airPurifier.on },
    { id: 'black-screen', icon: MonitorOff, name: t('Black screen'), content: isPcApp() && <BlackScreenSection />, module: true, off: !blackScreen.on },
    { id: 'keyboard-language', icon: Keyboard, name: t('Keyboard language'), content: isPcApp() && <KeyboardLanguageSection />, module: true, off: !keyboardLanguage.on && !keyboardLanguage.appsOn && !languageKeys },
    { id: 'window-layout', icon: ScreenWindowsIcon, name: t('Window Layout'), content: (isPcApp() || import.meta.env.DEV) && <WindowLayoutSection />, module: true, off: !windowLayout.on },
    { id: 'sync', icon: Cloud, name: t('Sync'), content: <SyncSection />, connection: true },
    // The other device of the link (phoneLink.ts): both apps only, not the phone's web version
    { id: 'phone', icon: Smartphone, name: t('Phone'), content: isPcApp() && <PhoneSection background={background} onBackground={updateBackground} />, connection: true },
    { id: 'pc', icon: MonitorIcon, name: t('PC'), content: isAndroidApp() && <PcSection onPair={() => setPcPair(true)} />, connection: true },
    { id: 'accounts', icon: CircleUserRound, name: t('Accounts'), content: accountsCard, connection: true },
    { id: 'shortcuts', icon: Command, name: t('Shortcuts'), content: <ShortcutsSection />, apart: true },
  ].filter((s) => s.content)
  const firstModule = sections.find((s) => s.module)?.id
  const firstConnection = sections.find((s) => s.connection)?.id
  const current = sections.find((s) => s.id === section) ?? sections[0]
  // Phone: the list fills the window; a section opens in its place, with ‹ back to the list
  // While searching, the results take the section's place (phone: the list's, under the box) and
  // no section is lit in the sidebar
  const showList = !narrow || !phoneOpen
  const showNav = showList && !(narrow && searching)
  const showPage = !narrow || phoneOpen || searching
  const lit = !narrow && !searching
  const back = narrow && phoneOpen ? () => setPhoneOpen(false) : null
  const searchBox = <SettingsSearchBox query={query} onQuery={search} inputRef={searchRef} />

  // Check for updates: the icon next to Settings in the sidebar
  const about = (
    <p className="settings-about">
      SyncR{' '}
      {/* Click the version: what's new in it */}
      <button className="version-link" title={t('What’s new')} onClick={() => setShowWhatsNew(true)}>
        {`v${__APP_VERSION__}`}
      </button>
      {' '}· {t('by Logiinx')}
    </p>
  )


  return (
    <>
      <Window className="dialog settings sidebar-settings" label={t('Settings')} onClose={onClose} ref={dialogRef}>
        <div className="dialog-head">
          {back ? (
            <button className="settings-back" onClick={back}>
              <ChevronLeft size={18} /> {current.name}
            </button>
          ) : (
            <h2>{t('Settings')}</h2>
          )}
          <AdminHelperButton />
          {!narrow && searchBox}
          <CloseButton onClick={onClose} />
        </div>
        <div className="settings-body" ref={bodyRef}>
          {narrow && showList && searchBox}
          {showNav && (
            <nav className="settings-nav" aria-label={t('Settings sections')}>
              {sections.map(({ id, icon: Icon, name, off, apart }) => (
                <Fragment key={id}>
                  {apart && <div className="settings-nav-line" />}
                  {id === firstModule && <h3 className="settings-nav-heading">{t('Modules')}</h3>}
                  {id === firstConnection && (
                    <>
                      <div className="settings-nav-spacer" />
                      <h3 className="settings-nav-heading">{t('Connections')}</h3>
                    </>
                  )}
                  <button
                    className={`settings-nav-item${id === current.id && lit ? ' on' : ''}${off ? ' off' : ''}`}
                    aria-current={id === current.id && lit ? 'page' : undefined}
                    onClick={() => openSection(id)}
                  >
                    <Icon size={15} /> {name}
                    <HelperListMark section={id} />
                  </button>
                </Fragment>
              ))}
              {about}
            </nav>
          )}
          {showPage && (
            <div className="settings-page" ref={pageRef}>
              {searching ? <SettingsResults query={query} sections={sections} /> : current.content}
            </div>
          )}
        </div>
      </Window>
    </>
  )
}

// An icon's color list (Settings → Appearance → Icon colors), without Default; the phone's starts with
// White, its default (not a note color: only here)
function tabColorItems(kind: ColorIcon, current: string, pick: (color: string) => void): MenuItem[] {
  const colors = colorMenuItems(current, (color) => color && pick(color), false)
  if (kind !== 'phone') return colors
  const white = { label: t('White'), swatch: 'var(--text)', checked: current === 'white', onClick: () => pick('white') }
  return [white, ...colors.map((item, index) => (index === 0 ? { ...item, divider: true } : item))]
}

// The section Settings opens on: the last one looked at. PC: only until the app closes, then
// the first one again (user 2026-12-16); phone: kept on the device.
const SECTION_KEY = 'syncr.settingsSection'
let pcSection: string | null = null
function savedSection(): string {
  return isPcApp() ? (pcSection ?? 'notes') : read(SECTION_KEY, 'notes')
}
function saveSection(id: string) {
  if (isPcApp()) pcSection = id
  else write(SECTION_KEY, id)
}

// A connection that works, with whose it is when known (Dropbox, Google Calendar)
const connectedText = (name: string | null | undefined) => (name ? t('Connected as {name}', { name }) : t('Connected'))

// A connection's state in the Accounts card: green when it works, cut with … if long
function Status({ ok, text }: { ok: boolean; text: string }) {
  return (
    <span className={`settings-status${ok ? ' ok' : ''}`} title={text}>
      {text === t('Checking…') && <Spinner size={12} />}
      {text}
    </span>
  )
}

// Game search: the address and password of SyncR's IGDB proxy (igdb.ts), synced to all devices.
// The connection is checked by itself (when Settings opens, and shortly after typing stops):
// a green "Connected", or what went wrong.
const CHECK_DELAY = 800 // ms after the last key

// Address + password of the last check that worked, until the app closes (see useProxyStatus)
let lastGoodConnection: string | null = null

// Whether the proxy answers with this address + password: "Connected", or what went wrong.
// Shown from the start, so the dialog doesn't grow when the first result comes in. The saved
// connection loads a moment later: if one worked before, start on "Connected" (corrected below
// if the saved one is different now)
function useProxyStatus(connection: IgdbConnection | null) {
  const [status, setStatus] = useState(() =>
    lastGoodConnection ? { ok: true, text: t('Connected') } : { ok: false, text: t('Waiting for connection…') },
  )
  const language = useLanguage()
  const openedAt = useRef(Date.now())

  useEffect(() => {
    if (!connection) return
    // Not set up: "Waiting for connection…" stays until Settings has been open for a second
    // (a brief flash of it looked jumpy), then "Not set up"
    if (!isComplete(connection)) {
      const wait = Math.max(0, 1000 - (Date.now() - openedAt.current))
      const timer = window.setTimeout(() => setStatus({ ok: false, text: t('Not set up') }), wait)
      return () => window.clearTimeout(timer)
    }
    // Same address and password as the last check that worked: "Connected" right away, and
    // the check below runs quietly (the status only changes if it fails now)
    const key = `${connection.url}\n${connection.password}`
    const knownGood = key === lastGoodConnection
    if (knownGood) setStatus({ ok: true, text: t('Connected') })
    let current = true
    const timer = window.setTimeout(async () => {
      if (!knownGood) setStatus({ ok: false, text: t('Checking…') })
      try {
        await igdb('games', 'fields name; limit 1;', connection)
        lastGoodConnection = key
        if (current) setStatus({ ok: true, text: t('Connected') })
      } catch (error) {
        if (lastGoodConnection === key) lastGoodConnection = null
        if (current) setStatus({ ok: false, text: error instanceof Error ? error.message : String(error) })
      }
    }, CHECK_DELAY)
    return () => {
      current = false
      window.clearTimeout(timer)
    }
  }, [connection, language])
  return status
}

// Accounts: the proxy's address and password (synced), its check under them (status:
// useProxyStatus, in the dialog, so Games' Steam part follows the same check). Video, Steam and the
// Google sign-ins go through it too.
function ProxyRows({ status }: { status: { ok: boolean; text: string } }) {
  const saved = useConnection()
  const [connection, setConnection] = useState<IgdbConnection | null>(null) // null until loaded
  const [showPassword, setShowPassword] = useState(false)

  // The saved one, once loaded (not later: an older save arriving while typing would undo keys)
  useEffect(() => {
    if (saved) setConnection((current) => current ?? saved)
  }, [saved])

  function change(update: Partial<IgdbConnection>) {
    const next = { ...connection!, ...update }
    setConnection(next)
    saveConnection(next)
  }

  return (
    <>
      <h4 className="settings-card-sub">
        {t('Proxy')} <Synced />
        <InfoTip label={aboutLabel(t('Proxy'))}>
          {t('Your own Cloudflare Worker. Game search, Steam, Video and the Google sign-ins (Calendar, Gmail) go through it.')}
        </InfoTip>
      </h4>
      <SettingRow label={t('Address')} className="settings-row-field">
        <input
          type="url"
          placeholder="https://….workers.dev"
          aria-label={t('Address')}
          value={connection?.url ?? ''}
          onChange={(e) => change({ url: e.target.value.trim() })}
          disabled={!connection}
          spellCheck={false}
        />
      </SettingRow>
      <SettingRow label={t('Password')} className="settings-row-field">
        <SecretField
          value={connection?.password ?? ''}
          onChange={(password) => change({ password })}
          disabled={!connection}
          autoComplete="off"
          what={t('password')}
          visible={showPassword}
          onToggle={() => setShowPassword(!showPassword)}
        />
      </SettingRow>
      <RowStatus ok={status.ok} text={status.text} busy={status.text === t('Checking…')} />
    </>
  )
}

// Accounts: a connection set up in another section, its state; a click opens that section
function JumpRow({ label, ok, text, onClick }: { label: string; ok: boolean; text: string; onClick: () => void }) {
  return (
    <button className="settings-row settings-jump" onClick={onClick}>
      <span className="settings-row-label">{label}</span>
      <span className="settings-row-control">
        <Status ok={ok} text={text} />
        <ChevronRight size={15} className="settings-jump-arrow" />
      </span>
    </button>
  )
}

// Alerts → Reminders: Google Calendar sign-in (google.ts), per device. Phone/browser: Connect
// leaves the app for Google's page; the result shows under the cloud button on return. PC app:
// Google's page opens in the browser; the result shows here. Needs the proxy.
function CalendarRow() {
  const [connected, setConnected] = useState(isGoogleConnected)
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState<string | null>(null) // PC app: waiting, or what went wrong
  const latest = useRef(0) // Connect… clicked again while waiting: only the newest sign-in's result shows
  const proxy = useConnection()

  useEffect(() => {
    const refresh = () => setConnected(isGoogleConnected())
    window.addEventListener('google-change', refresh)
    return () => window.removeEventListener('google-change', refresh)
  }, [])

  const status = connected
    ? connectedText(googleName())
    : (message ?? (!isComplete(proxy) ? t('Needs the proxy (Accounts)') : t('Not connected')))

  async function toggle() {
    const run = ++latest.current
    setBusy(true)
    setMessage(null)
    try {
      if (connected) disconnectGoogle()
      else {
        // Phone/browser: leaves the app. PC app: waits here for the sign-in in the browser
        if (isPcApp()) setMessage(t('Finish the sign-in in your browser…'))
        const result = await connectGoogle()
        if (run === latest.current) setMessage(result && !result.ok ? result.text : null)
      }
    } catch (error) {
      if (run === latest.current) setMessage(error instanceof Error ? error.message : String(error))
    }
    if (run === latest.current) setBusy(false)
  }

  return (
    <SettingRow
      label={t('Google Calendar')}
      status={{ ok: connected, text: status, busy: busy && !connected && isPcApp() }}
    >
      {/* PC: still there while waiting, to start over (the browser tab was closed) */}
      <button className="setting-button" disabled={(busy && (connected || !isPcApp())) || (!connected && !isComplete(proxy))} onClick={toggle}>
        {connected ? t('Disconnect') : t('Connect…')}
      </button>
    </SettingRow>
  )
}

// What dragging an email to one side does (MailDrag.tsx); Read / unread: Mark as read, or as
// unread when it's read already
function MailDragChoice({ value, onChange }: { value: MailDrag; onChange: (value: MailDrag) => void }) {
  const names: Record<MailDrag, string> = {
    read: t('Mark read / unread'),
    archive: t('Archive'),
    trash: t('Delete'),
    none: t('Do nothing'),
  }
  return (
    <select value={value} onChange={(e) => onChange(e.target.value as MailDrag)}>
      {(Object.keys(names) as MailDrag[]).map((choice) => (
        <option key={choice} value={choice}>
          {names[choice]}
        </option>
      ))}
    </select>
  )
}

// The last release announced to this PC: when, and how long finding it took (tells a slow note from
// a slow check, if an update ever shows late)
function lastNoteText() {
  const note = lastNote()
  if (!note) return ''
  const values = { version: note.version, time: lineTime(note.cameAt) }
  if (!note.foundAt) return t('Last one announced: {version} ({time}), not found yet.', values)
  const ms = note.foundAt - note.cameAt
  if (ms < 1500) return t('Last one announced: {version} ({time}), found right away.', values)
  const duration = ms < 120_000 ? secondsText(Math.round(ms / 1000) * 1000) : t('{n} min', { n: Math.round(ms / 60_000) })
  return t('Last one announced: {version} ({time}), found after {duration}.', { ...values, duration })
}

// How often the PC looks for a new version while it runs (UpdateButton.tsx; 0: only at start-up)
const updateChoices = () => [
  { minutes: 1, name: t('Every minute') },
  { minutes: 15, name: t('Every 15 minutes') },
  { minutes: 60, name: t('Every hour') },
  { minutes: 360, name: t('Every 6 hours') },
  { minutes: 0, name: t('Only at start-up') },
]

// Email pop-ups fade by themselves after… (0: they stay until closed)
const FADE_CHOICES = [
  { seconds: 0, name: '' },
  { seconds: 10, name: '10 s' },
  { seconds: 30, name: '30 s' },
  { seconds: 60, name: '1 min' },
]

// SyncR locks once the PC wasn't touched for… (0: never)
const AWAY_CHOICES = [
  { minutes: 0, name: '' },
  { minutes: 5, name: '5 min' },
  { minutes: 15, name: '15 min' },
  { minutes: 30, name: '30 min' },
  { minutes: 60, name: '1 h' },
]

// A choice of sounds (sounds.ts): a dropdown, and ▶ to hear it again (picking one plays it)
function SoundChoice({ value, onChange }: { value: SoundId; onChange: (id: SoundId) => void }) {
  return (
    <>
      <select
        value={value}
        onChange={(e) => {
          onChange(e.target.value as SoundId)
          playSound(e.target.value as SoundId)
        }}
      >
        {SOUNDS.map(({ id, name }) => (
          <option key={id} value={id}>
            {t(name)}
          </option>
        ))}
      </select>
      <button className="settings-play" title={t('Play')} aria-label={t('Play')} disabled={value === 'none'} onClick={() => playSound(value)}>
        <Play size={13} />
      </button>
    </>
  )
}

export default SettingsDialog
