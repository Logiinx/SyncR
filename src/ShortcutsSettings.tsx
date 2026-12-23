import { Fragment, useState } from 'react'
import Dialog from './Dialog'
import ShortcutRow from './ShortcutRow'
import { SettingRow } from './SettingsCard'
import { t } from './i18n'
import { hasVideo, isPcApp } from './platform'
import { useModuleOn } from './modules'
import { useVideoEnabled } from './video'
import { useWindowLayout } from './windowLayout'
import { useBlackScreen } from './blackScreen'
import { useQuickCard } from './quickCardSave'
import { useHardware } from './hardware'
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

// keys: each box, e.g. ['Space', 'K']; corners: the 2 × 2 grid of Window Layout's page (its keys in corner order)
type Line = { name: string; desc?: string; keys: string[]; corners?: boolean } | { id: ShortcutId; desc?: string }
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
  const paired = usePairing() !== null // Ctrl+Alt+C exists only then (phoneClipboard.ts)
  const pinLock = usePinLock() // Ctrl+Alt+L too (appLock.ts)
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
        { name: t('Chat or subtitles'), desc: t('Twitch: the chat. Other videos: subtitles.'), keys: ['C'] }, // i18n-ok
        { name: t('Sound|player'), keys: ['A'] }, // i18n-ok
        { name: t('On the bar: −{seconds} s or +{seconds} s', { seconds: 10 }), keys: [t('Wheel|mouse')] },
      ],
    },
    {
      title: t('Anywhere in Windows'),
      lines: [
        pc && quickCard.on && { name: t('Quick card'), desc: t('Enter saves it. Shift+Enter: new line. Tab: into a note.'), keys: [keys('Ctrl', 'Alt', 'N')] }, // i18n-ok
        pc && pinLock && { name: t('Lock SyncR'), desc: t('Asks for the PIN. Reminders and sync go on.'), keys: [keys('Ctrl', 'Alt', 'L')] }, // i18n-ok
        pc && windowLayout.on && { name: t('Save the window in front'), keys: [keys('Ctrl', 'Alt', 'S')] }, // i18n-ok
        pc && windowLayout.on && { name: t('Put it back'), keys: [keys('Ctrl', 'Alt', 'R')] }, // i18n-ok
        pc && windowLayout.on && { name: t('Put back every saved window'), keys: [keys('Ctrl', 'Alt', shift, 'R')] }, // i18n-ok
        pc && windowLayout.on && {
          name: t('Move it to a corner'),
          desc: t('Ctrl+Alt and the key at that corner. Again: the next screen.'),
          keys: [t('Home|key'), t('PgUp|key'), t('End|key'), t('PgDn|key')], // as on Window Layout's page
          corners: true,
        },
        pc && blackScreen.on && { name: t('Black screen'), keys: [keys('Ctrl', 'Alt', shift, 'B')] }, // i18n-ok
        pc && video && { name: t('Add a copied video link'), keys: [keys('Ctrl', 'Alt', shift, 'V')] }, // i18n-ok
        pc && paired && { name: t('Send the copied text to the phone'), keys: [keys('Ctrl', 'Alt', 'C')] }, // i18n-ok
        widgets && { name: t('Widget size'), desc: t('Over the Hardware or Spotify widget.'), keys: [keys('Ctrl', t('Wheel|mouse'))] }, // i18n-ok
      ],
    },
  ]

  return (
    <>
      {groups.map(({ title, lines }) => {
        const shown = (lines || []).filter((line): line is Line => !!line)
        if (!shown.length) return null
        return (
          <Fragment key={title}>
            <h4 className="settings-card-sub">{title}</h4>
            {shown.map((line) =>
              'id' in line ? (
                <ShortcutRow key={line.id} id={line.id} desc={line.desc} />
              ) : (
                <SettingRow key={line.name} label={line.name} desc={line.desc}>
                  <span className={line.corners ? 'settings-keys-corners' : 'settings-keys'}>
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
      })}
      {pc && <BackToDefault />}
    </>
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
