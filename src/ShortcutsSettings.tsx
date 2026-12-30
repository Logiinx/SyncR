import { Fragment, useState } from 'react'
import Dialog from './Dialog'
import ShortcutRow, { CornersRow } from './ShortcutRow'
import { Column, Columns, SettingRow } from './SettingsCard'
import { t } from './i18n'
import { hasVideo, isPcApp } from './platform'
import { useModuleOn } from './modules'
import { useVideoEnabled } from './video'
import { useWindowLayout } from './windowLayout'
import { useBlackScreen } from './blackScreen'
import { useQuickCard } from './quickCardSave'
import { useHardware } from './hardware'
import { useCoach } from './coach'
import { usePerformanceOverlay } from './performanceOverlay'
import { useSpotify } from './spotify'
import { usePairing } from './phoneLink'
import { usePinLock } from './appLock'
import { resetShortcuts, useChangedShortcuts, type ShortcutId } from './shortcuts'

// Settings → Shortcuts (user, 2026-12-16; mockup shortcuts-page.html 1A): every SyncR shortcut,
// in groups by where it works. The ones with an id can be changed (ShortcutRow.tsx, on the PC; user,
// 2026-12-23, mockup rebind-shortcuts.html), the others are plain dim text, without a box. Only what works here: a module turned off, or one this
// device doesn't have (the phone, the Android app), hides its lines, and a group left empty goes.
// Rows are Settings' own (SettingRow + the key box Window Layout uses), so Settings' search finds
// them by name or group. Ctrl+/ opens Settings here (App.tsx).

// keys: one text for each, e.g. ['Space', 'K']; corners: Window Layout's four, 2 × 2
type Line = { name: string; desc?: string; keys: string[] } | { id: ShortcutId | 'corners'; desc?: string }
type Group = { title: string; lines: (Line | false)[] | false } // false: the whole group isn't here

export default function ShortcutsSection() {
  const pc = isPcApp() || import.meta.env.DEV
  const videoAllowed = useVideoEnabled()
  const videoModule = useModuleOn('video')
  const windowLayout = useWindowLayout()
  const blackScreen = useBlackScreen()
  const quickCard = useQuickCard()
  const hardware = useHardware()
  const spotify = useSpotify()
  const overlay = usePerformanceOverlay()
  const coach = useCoach()
  const paired = usePairing() !== null // its shortcut exists only then (phoneClipboard.ts)
  const pinLock = usePinLock() // Lock SyncR too (appLock.ts)
  const video = hasVideo() && videoAllowed && videoModule
  const widgets = pc && (hardware.on || spotify.on)

  // Key names in the page's language (French: Maj, Espace, Entrée, Échap…), joined by "+"
  const shift = t('Shift|key')
  const keys = (...parts: string[]) => parts.join('+')
  const groups: Group[] = [
    {
      title: t('Anywhere in SyncR'),
      lines: [
        pc && { id: 'settings' },
        pc && { id: 'shortcuts', desc: t('This page.') },
        pc ? { id: 'search' } : { name: t('Search notes'), keys: [keys('Ctrl', shift, 'F')] }, // i18n-ok
        { name: t('Close a window or menu'), keys: [t('Esc|key')] },
      ],
    },
    {
      title: t('Notes'),
      lines: [
        { name: t('Find in the note'), desc: t('Enter: next match. Shift+Enter: previous.'), keys: [keys('Ctrl', 'F')] }, // i18n-ok
        { name: t('Undo'), keys: [keys('Ctrl', 'Z')] }, // i18n-ok
        { name: t('Redo'), keys: [keys('Ctrl', 'Y')] }, // i18n-ok
        { name: t('Bold'), keys: [keys('Ctrl', 'B')] }, // i18n-ok
        { name: t('Italic'), keys: [keys('Ctrl', 'I')] }, // i18n-ok
        { name: t('Underline'), keys: [keys('Ctrl', 'U')] }, // i18n-ok
        { name: t('Strikethrough'), keys: [keys('Ctrl', shift, 'S')] }, // i18n-ok
        { name: t('Insert menu'), desc: t('Sections, lists, tables, headings…'), keys: ['/'] }, // i18n-ok
        { name: t('New line'), desc: t('Like Enter. In a list: no new bullet.'), keys: [keys(shift, t('Enter|key'))] },
        { name: t('Line break'), desc: t('A new line inside the same paragraph.'), keys: [keys('Ctrl', t('Enter|key'))] }, // i18n-ok
        { name: t('Paste keeping the dashes'), desc: t('Lines starting with "-" stay text.'), keys: [keys('Ctrl', shift, 'V')] }, // i18n-ok
        { name: t('Align under ">"'), desc: t('At the start of a line, under a path.'), keys: ['Tab', keys(shift, 'Tab')] }, // i18n-ok
      ],
    },
    {
      title: t('Board'),
      lines: [{ name: t('Bring back a deleted card'), desc: t('After a click on the Board.'), keys: [keys('Ctrl', 'Z')] }], // i18n-ok
    },
    {
      title: t('Video tab'),
      lines: video && [
        { name: t('Find'), keys: [keys('Ctrl', 'F')] }, // i18n-ok
        { name: t('Add a copied video link'), keys: [keys('Ctrl', 'V')] }, // i18n-ok
        { name: t('Select all'), keys: [keys('Ctrl', 'A')] }, // i18n-ok
        { name: t('Select several'), keys: [keys('Ctrl', t('Click|mouse')), keys(shift, t('Click|mouse'))] }, // i18n-ok
        { name: t('Move to its suggested folder'), desc: t('A video in To sort.'), keys: [t('Enter|key')] },
        { name: t('Deselect all'), keys: [t('Esc|key')] },
      ],
    },
    {
      // The same as the player's own ⚙️ → Keyboard shortcuts (controls.js drawShortcuts)
      title: t('Video player'),
      lines: video && [
        { name: t('Play or pause'), keys: [t('Space|key'), 'K'] }, // i18n-ok
        { name: t('Back {seconds} s', { seconds: 5 }), keys: ['←', 'J'] }, // i18n-ok
        { name: t('Forward {seconds} s', { seconds: 5 }), keys: ['→', 'L'] }, // i18n-ok
        { name: t('Volume'), keys: ['↑', '↓', t('Wheel|mouse')] }, // i18n-ok
        { name: t('Mute or unmute'), keys: ['M'] }, // i18n-ok
        { name: t('Full screen'), keys: ['F', t('Double-click')] }, // i18n-ok
        { name: t('Next video'), keys: [keys(shift, 'N')] }, // i18n-ok
        { name: t('Jump to 0%–90% of the video'), keys: ['0–9'] }, // i18n-ok
        { name: t('Back to where you were'), desc: t('After a big jump in the video.'), keys: [t('Backspace|key')] },
        { name: t('Chat or subtitles'), desc: t('Twitch: the chat. Other videos: subtitles.'), keys: ['C'] }, // i18n-ok
        { name: t('Sound|player'), keys: ['A'] }, // i18n-ok
        { name: t('On the bar: −{seconds} s or +{seconds} s', { seconds: 10 }), keys: [t('Wheel|mouse')] },
      ],
    },
    {
      title: t('Anywhere in Windows'),
      lines: [
        pc && quickCard.on && { id: 'quickCard', desc: t('Enter saves it. Shift+Enter: new line. Tab: into a note.') },
        pc && pinLock && { id: 'lock', desc: t('Asks for the PIN. Reminders and sync go on.') },
        pc && windowLayout.on && { id: 'saveWindow' },
        pc && windowLayout.on && { id: 'restoreWindow' },
        pc && windowLayout.on && { id: 'restoreAll' },
        pc && windowLayout.on && { id: 'corners' },
        pc && blackScreen.on && { id: 'blackScreen' },
        pc && video && { id: 'videoLink' },
        pc && paired && { id: 'sendToPhone' },
        pc && overlay.on && { id: 'unfoldOverlay', desc: t('Or Ctrl + click on it. For its menu, Ctrl + right-click.') },
        pc && overlay.on && { id: 'hideOverlay', desc: t('Until you press again, or the next game.') },
        pc && overlay.on && coach.on && { id: 'gameCoach', desc: t('In a game: what to change in its settings.') },
        pc && overlay.on && overlay.record && { id: 'markMoment', desc: t('In its recording, when the coach seems wrong or it stutters.') },
        pc && { id: 'switchLanguage', desc: t('The next one in Windows’ list.') },
        widgets && { name: t('Widget size'), desc: t('Over the Hardware monitor or Spotify widget.'), keys: [keys('Ctrl', t('Wheel|mouse'))] }, // i18n-ok
        pc && hardware.on && { name: t('Move the frozen moment'), desc: t('In the Hardware monitor’s graph, after a click on it.'), keys: ['←', '→'] },
      ],
    },
  ]

  const show = ({ title, lines }: Group) => {
    const shown = (lines || []).filter((line): line is Line => !!line)
    if (!shown.length) return null
    return (
      <Fragment key={title}>
        <h4 className="settings-card-sub">{title}</h4>
        {shown.map((line) =>
          'id' in line ? (
            line.id === 'corners' ? <CornersRow key="corners" /> : <ShortcutRow key={line.id} id={line.id} desc={line.desc} />
          ) : (
            <SettingRow key={line.name} label={line.name} desc={line.desc}>
              <span className="settings-keys">
                {line.keys.map((key) => (
                  <kbd key={key} className="settings-key fixed">
                    {key}
                  </kbd>
                ))}
              </span>
            </SettingRow>
          ),
        )}
      </Fragment>
    )
  }

  return (
    <Columns>
      <Column />
      {groups.slice(0, 4).map(show)}
      <Column />
      {groups.slice(4).map(show)}
      {pc && <BackToDefault />}
    </Columns>
  )
}

// Every changed shortcut at once. Gray with nothing to put back: aria-disabled, as `disabled` would
// drop the cursor right after the click, and Escape would no longer close Settings
function BackToDefault() {
  const nothing = !Object.keys(useChangedShortcuts()).length
  const [asking, setAsking] = useState(false)
  return (
    <>
      <SettingRow label={t('All shortcuts')} desc={t('Puts back the ones you changed or turned off.')}>
        <button className="setting-button" aria-disabled={nothing} onClick={() => !nothing && setAsking(true)}>
          {t('Back to default')}
        </button>
      </SettingRow>
      {asking && (
        <Dialog
          request={{
            title: t('All shortcuts back to default?'),
            message: t('The ones you changed or turned off get their first keys again.'),
            confirmLabel: t('Back to default'),
            onConfirm: resetShortcuts,
          }}
          onClose={() => setAsking(false)}
        />
      )}
    </>
  )
}
